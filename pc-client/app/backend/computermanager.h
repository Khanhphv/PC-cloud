#pragma once

#include "nvcomputer.h"
#include "pccloudclient.h"
#include "settings/streamingpreferences.h"
#include "settings/compatfetcher.h"

#include <qmdnsengine/server.h>
#include <qmdnsengine/cache.h>
#include <qmdnsengine/browser.h>
#include <qmdnsengine/service.h>
#include <qmdnsengine/resolver.h>

#include <QThread>
#include <QReadWriteLock>
#include <QTimer>
#include <QMutex>
#include <QWaitCondition>
#include <QMap>
#include <QHash>
#include <QSharedPointer>
#include <QWeakPointer>
#include <QVector>

class ComputerManager;

class DelayedFlushThread : public QThread
{
    Q_OBJECT

public:
    DelayedFlushThread(ComputerManager* cm)
        : m_ComputerManager(cm)
    {
        setObjectName("CM Delayed Flush Thread");
    }

    void run();

private:
    ComputerManager* m_ComputerManager;
};

class MdnsPendingComputer : public QObject
{
    Q_OBJECT

public:
    explicit MdnsPendingComputer(const QSharedPointer<QMdnsEngine::Server> server,
                                 const QMdnsEngine::Service& service)
        : m_Hostname(service.hostname()),
          m_Port(service.port()),
          m_ServerWeak(server),
          m_Resolver(nullptr)
    {
        // Start resolving
        resolve();
    }

    virtual ~MdnsPendingComputer()
    {
        delete m_Resolver;
    }

    QString hostname()
    {
        return m_Hostname;
    }

    uint16_t port()
    {
        return m_Port;
    }

private slots:
    void handleResolvedTimeout()
    {
        if (m_Addresses.isEmpty()) {
            if (m_Retries-- > 0) {
                // Try again
                qInfo() << "Resolving" << hostname() << "timed out. Retrying...";
                resolve();
            }
            else {
                qWarning() << "Giving up on resolving" << hostname() << "after repeated failures";
                cleanup();
            }
        }
        else {
            Q_ASSERT(!m_Addresses.isEmpty());
            emit resolvedHost(this, m_Addresses);
        }
    }

    void handleResolvedAddress(const QHostAddress& address)
    {
        m_Addresses.push_back(address);
    }

signals:
    void resolvedHost(MdnsPendingComputer*,QVector<QHostAddress>&);

private:
    void cleanup()
    {
        // Delete our resolver, so we're guaranteed that nothing is referencing m_Server.
        delete m_Resolver;
        m_Resolver = nullptr;

        // Now delete our strong reference that we held on behalf of m_Resolver.
        // The server may be destroyed after we make this call.
        m_Server.reset();
    }

    void resolve()
    {
        // Clean up any existing resolver object and server references
        cleanup();

        // Re-acquire a strong reference if the server still exists.
        m_Server = m_ServerWeak.toStrongRef();
        if (!m_Server) {
            return;
        }

        m_Resolver = new QMdnsEngine::Resolver(m_Server.data(), m_Hostname);
        connect(m_Resolver, &QMdnsEngine::Resolver::resolved,
                this, &MdnsPendingComputer::handleResolvedAddress);
        QTimer::singleShot(2000, this, &MdnsPendingComputer::handleResolvedTimeout);
    }

    QByteArray m_Hostname;
    uint16_t m_Port;
    QWeakPointer<QMdnsEngine::Server> m_ServerWeak;
    QSharedPointer<QMdnsEngine::Server> m_Server;
    QMdnsEngine::Resolver* m_Resolver;
    QVector<QHostAddress> m_Addresses;
    int m_Retries = 10;
};

class ComputerPollingEntry
{
public:
    ComputerPollingEntry()
        : m_ActiveThread(nullptr)
    {

    }

    virtual ~ComputerPollingEntry()
    {
        interrupt();

        // interrupt() should have taken care of this
        Q_ASSERT(m_ActiveThread == nullptr);

        for (QThread* thread : std::as_const(m_InactiveList)) {
            thread->wait();
            delete thread;
        }
    }

    bool isActive()
    {
        cleanInactiveList();

        return m_ActiveThread != nullptr;
    }

    void setActiveThread(QThread* thread)
    {
        cleanInactiveList();

        Q_ASSERT(!isActive());
        m_ActiveThread = thread;
    }

    void interrupt()
    {
        cleanInactiveList();

        if (m_ActiveThread != nullptr) {
            // Interrupt the active thread
            m_ActiveThread->requestInterruption();

            // Place it on the inactive list awaiting death
            m_InactiveList.append(m_ActiveThread);

            m_ActiveThread = nullptr;
        }
    }

private:
    void cleanInactiveList()
    {
        QMutableListIterator<QThread*> i(m_InactiveList);

        // Reap any threads that have finished
        while (i.hasNext()) {
            i.next();

            QThread* thread = i.value();
            if (thread->isFinished()) {
                delete thread;
                i.remove();
            }
        }
    }

    QThread* m_ActiveThread;
    QList<QThread*> m_InactiveList;
};

class ComputerManager : public QObject
{
    Q_OBJECT

    Q_PROPERTY(QStringList cloudLog READ cloudLog NOTIFY cloudLogChanged)
    Q_PROPERTY(QVariantList cloudCatalog READ cloudCatalog NOTIFY cloudCatalogChanged)
    Q_PROPERTY(bool cloudCatalogLoaded READ cloudCatalogLoaded NOTIFY cloudCatalogChanged)
    Q_PROPERTY(bool cloudTailscaleSetupAvailable READ cloudTailscaleSetupAvailable CONSTANT)
    friend class DeferredHostDeletionTask;
    friend class PendingAddTask;
    friend class PendingPairingTask;
    friend class DelayedFlushThread;

public:
    explicit ComputerManager(StreamingPreferences* prefs);

    virtual ~ComputerManager();

    Q_INVOKABLE void startPolling();

    Q_INVOKABLE void stopPollingAsync();

    Q_INVOKABLE void resolvePcCloudHost(QString address);
    Q_INVOKABLE void cancelPcCloudResolve() { m_PcCloudClient->cancelResolve(); }
    Q_INVOKABLE void addNewHostManually(QString address);

    void addNewHost(NvAddress address, bool mdns, QString name = QString(), NvAddress mdnsIpv6Address = NvAddress(), bool silent = false, const QString& agentId = {}, const QString& expectedUuid = {});

    QStringList cloudLog() const;
    QVariantList cloudCatalog() const { return m_CloudCatalog; }
    bool cloudCatalogLoaded() const { return m_CatalogLoaded; }
    bool cloudTailscaleSetupAvailable() const { return m_PcCloudClient->tailscaleSetupAvailable(); }
    Q_INVOKABLE void setupPilotTailscale(const QString& agent, const QString& token, const QString& attempt, bool allowSwitch = false)
    { m_PcCloudClient->setupTailscale(agent, token, attempt, allowSwitch); }
    Q_INVOKABLE void installPilotTailscale(const QString& agent) { m_PcCloudClient->installTailscale(agent); }
    Q_INVOKABLE bool cloudTailscaleInstalled() const { return m_PcCloudClient->tailscaleInstalled(); }
    Q_INVOKABLE void setupCloudTailscale(const QString& agentId) { m_PcCloudClient->setupTailscale(agentId); }
    Q_INVOKABLE bool crashPending() const;
    Q_INVOKABLE void answerCrash(bool send);
    Q_INVOKABLE void cancelCloudPair(const QString& agent);
    Q_INVOKABLE void loadPilotHost(QVariantMap details);
    Q_INVOKABLE void setPilotPair(QString token,QString attempt);
    void disableLanDiscovery() { m_LanDiscoveryAllowed = false; }
    bool startCloudPair(NvComputer* computer, QString pin);
    QString generatePinString();

    void pairHost(NvComputer* computer, QString pin);

    // Relay PIN đã dùng để pair xuống pc-server (host pc-cloud, xác định qua agentId).
    // Chỉ để log/debug phía server — không ảnh hưởng kết quả pairHost() ở trên.
    void relayPinToPcCloud(QString agentId, QString uuid, QString pin, const QString& attempt);

    void quitRunningApp(NvComputer* computer);

    QVector<NvComputer*> getComputers();

    // computer is deleted inside this call
    void deleteHost(NvComputer* computer);

    void renameHost(NvComputer* computer, QString name);

    void clientSideAttributeUpdated(NvComputer* computer);

signals:
    void computerStateChanged(NvComputer* computer);

    void pairingCompleted(NvComputer* computer, QString error);

    void computerAddCompleted(QVariant success, QVariant detectedPortBlocking);

    void cloudRelayFailed(QString agent, QString error);
    void cloudHostSelected(QString agent);
    void cloudCatalogChanged();
    void cloudLogChanged();
    void cloudTailscaleSetupFinished(QString agentId, QString error);
    void cloudTailscaleSwitchNeeded(QString agentId);
    void cloudResolveEnded(QString error);

    void quitAppCompleted(QVariant error);

private slots:
    void handleAboutToQuit();

    void handleComputerStateChanged(NvComputer* computer);

    void handleMdnsServiceResolved(MdnsPendingComputer* computer, QVector<QHostAddress>& addresses);

    void handlePcCloudHostsReady(QVector<PcCloudHost> hosts);

private:
    void saveHosts();

    void saveHost(NvComputer* computer);

    QHostAddress getBestGlobalAddressV6(QVector<QHostAddress>& addresses);

    void startPollingComputer(NvComputer* computer);

    StreamingPreferences* m_Prefs;
    int m_PollingRef;
    QReadWriteLock m_Lock;
    QMap<QString, NvComputer*> m_KnownHosts;
    QMap<QString, ComputerPollingEntry*> m_PollEntries;
    QHash<QString, NvComputer> m_LastSerializedHosts; // Protected by m_DelayedFlushMutex
    QSharedPointer<QMdnsEngine::Server> m_MdnsServer;
    QMdnsEngine::Browser* m_MdnsBrowser;
    QVector<MdnsPendingComputer*> m_PendingResolution;
    CompatFetcher m_CompatFetcher;
    DelayedFlushThread* m_DelayedFlushThread;
    QMutex m_DelayedFlushMutex; // Lock ordering: Must never be acquired while holding NvComputer lock
    QWaitCondition m_DelayedFlushCondition;
    bool m_NeedsDelayedFlush;
    QVariantList m_CloudCatalog;
    bool m_CatalogLoaded = false;
    bool m_LanDiscoveryAllowed = true;
    PcCloudClient* m_PcCloudClient;
    QTimer* m_PcCloudPollTimer;
    QHash<QString, std::shared_ptr<std::atomic_bool>> m_ActivePairs;
    QHash<QString, qint64> m_PcCloudAddCooldown; // "address:port" -> lần addNewHost() gần nhất (epoch ms)
};

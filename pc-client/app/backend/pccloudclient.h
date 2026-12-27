#pragma once

#include <QObject>
#include <QNetworkAccessManager>
#include <QStringList>
#include <QVector>
#include <QMutex>
#include <functional>

struct PcCloudHost
{
    QString agentId;
    QString hostname;
    QString address;
    quint16 port = 0;
    QString uuid;
};

// Networking tới pc-server (MVP giai đoạn 1 — xem memory-bank/decisions-log.md 2026-12-04/05).
// Chỉ thay nguồn host (mDNS -> pc-server) và relay PIN pairing, không đụng tới giao thức
// Moonlight/NvHTTP/NvPairingManager hiện có.
class PcCloudClient : public QObject
{
    Q_OBJECT
    Q_PROPERTY(QStringList activityLog READ activityLog NOTIFY activityLogChanged)

public:
    explicit PcCloudClient(QObject* parent = nullptr, QNetworkAccessManager* network = nullptr);

    QStringList activityLog() const { return m_ActivityLog; }
    static QString serverUrl();
    static QString streamBlockReason(const QString& agentId);

    bool ready(const QString& agent, const QString& uuid, const QString& address, quint16 port) const;
    void reportPairResult(const QString& agent, bool paired);
    void refreshHosts();
    void resolveHost(QString ip, int port);
    void cancelResolve();
    bool tailscaleSetupAvailable() const;
    // allowSwitch: người thuê đã đồng ý chuyển Tailscale từ mạng khác sang mạng PC Cloud.
    // Chỉ tải và cài, chưa vào mạng: khóa mạng chỉ cấp khi đã giữ máy.
    void installTailscale(const QString& agentId);
    void setupTailscale(const QString& agentId, const QString& token = {}, const QString& attempt = {}, bool allowSwitch = false);
    bool tailscaleInstalled() const;

    PcCloudHost pilotHost;
    void setPilotPair(const QString& token,const QString& attempt) { m_PilotToken=token; m_PilotAttempt=attempt; }
    void pairHost(const QString& agentId, const QString& uuid, const QString& pin, const QString& name, const QString& attempt);

    // Log tập trung (giai đoạn dev, xem CLAUDE.md): mọi dòng log Qt/SDL/ffmpeg của app đi qua
    // logToLoggerStream() (main.cpp) được queueLogLine() giữ lại, shipLogs() gửi lên pc-server
    // theo lô mỗi khi poll timer chạy — không đụng gì tới việc ghi PCCloud-*.log cục bộ như cũ.
    static void queueLogLine(const QString& line);
    void shipLogs();
    // Gửi 1 báo cáo crash người thuê đã đồng ý gửi (pccloudcrash.cpp).
    void shipCrash(const QString& dir);

signals:
    void activityLogChanged();
    void tailscaleSetupFinished(QString agentId, QString error);
    // Tailscale đang ở mạng khác: chờ người thuê đồng ý (gọi lại setupTailscale với allowSwitch).
    void tailscaleSwitchNeeded(QString agentId);
    void resolveFailed(QString message);
    void hostResolved(PcCloudHost host);
    void catalogReady(QVariantList hosts);
    void hostsReady(QVector<PcCloudHost> hosts);

    // Chỉ để log/debug — nguồn sự thật về pairing thành công vẫn là
    // ComputerManager::pairingCompleted (đi qua NvPairingManager như cũ).
    void pairRelayed(QString agentId, bool ok, QString error);

private:
    friend class TestPcCloudEndpoint;
    friend class TestNetwork; // tests/network
    // Tải bộ cài đã ghim và kiểm SHA-256 rồi mới gọi install; lỗi thì kết thúc lượt thiết lập.
    void downloadTailscaleInstaller(const QString& agentId, const std::function<void(const QByteArray&)>& install);
    void resumeOrJoinHeadscale(const QString& agentId, const QString& executable);
    void requestHeadscaleKey(const QString& agentId, const QString& executable);
    void runHeadscaleLogin(const QString& agentId, const QString& executable, const QByteArray& key);
    void confirmHeadscaleOnline(const QString& agentId, const QString& executable, int attempts);
    void finishTailscaleSetup(const QString& agentId, const QString& error);
    bool m_TailscaleSetupRunning = false;
    bool m_TailscaleAllowSwitch = false;
    QString m_TailscalePilotToken, m_TailscalePilotAttempt;
    bool m_TailscaleInstallOnly = false;
    void logActivity(const QString& message);
    QStringList m_ActivityLog;
    QString m_LastHostSummary; // tránh log lặp dòng tóm tắt host giống nhau mỗi lần poll fallback
    QNetworkRequest deviceRequest(const QString& path);
    void publishHosts(const QByteArray& data);
    void subscribe();
    QNetworkReply* m_EventReply = nullptr;
    bool m_EventsHealthy = false;
    QNetworkAccessManager* m_Nam;

    // Tránh poll chồng nhau nếu pc-server trả lời chậm hơn chu kỳ timer (10s).
    QHash<QString, QString> m_Attempts;
    QVector<PcCloudHost> m_ReadyHosts;
    QString m_PendingIP;
    int m_PendingPort = -1;
    quint64 m_ResolveGeneration = 0;
    bool m_ResolveInFlight = false;
    void checkPendingHost();
    QString m_PilotToken, m_PilotAttempt;
    bool m_Enrolled = false;
    bool m_RefreshInFlight = false;

    static QMutex s_LogQueueMutex;
    static QStringList s_LogQueue; // chờ gửi; đầy thì bỏ dòng cũ nhất (mất mạng lâu)
    bool m_LogShipInFlight = false;
    bool m_CrashInFlight = false;
};

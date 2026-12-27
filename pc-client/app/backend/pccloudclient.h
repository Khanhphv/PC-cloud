#pragma once

#include <QObject>
#include <QNetworkAccessManager>
#include <QStringList>
#include <QHash>
#include <QMutex>
#include <functional>
#include "pccloudtailscale.h"

struct PcCloudHost
{
    QString agentId;
    QString hostname;
    QString address;
    quint16 port = 0;
    QString uuid;
};

// Networking tới pc-server: đăng ký thiết bị (để gửi log, crash), vào mạng Tailscale, relay PIN pairing. PC được thuê
// do PilotStreamView đưa vào (pilotHost). Không đụng tới giao thức Moonlight/NvHTTP/NvPairingManager hiện có.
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
    void enroll();
    bool tailscaleSetupAvailable() const;
    // allowSwitch: người thuê đã đồng ý chuyển Tailscale từ mạng khác sang mạng PC Cloud.
    // Chỉ tải và cài, chưa vào mạng: khóa mạng chỉ cấp khi đã giữ máy.
    void installTailscale(const QString& agentId);
    // Máy chưa có Tailscale thì tải sẵn bộ cài ở nền khi mở app, để lúc thuê không phải chờ tải.
    void prefetchTailscale();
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

    // Chỉ để log/debug — nguồn sự thật về pairing thành công vẫn là
    // ComputerManager::pairingCompleted (đi qua NvPairingManager như cũ).
    void pairRelayed(QString agentId, bool ok, QString error);

private:
    friend class TestPcCloudEndpoint;
    friend class TestNetwork; // tests/network
    friend class TestInstall; // tests/install
    // Lấy bộ cài đã ghim (file đã tải sẵn, lượt đang tải dở, hoặc tải mới), đã kiểm SHA-256, rồi gọi ready(đường dẫn, lỗi).
    void fetchTailscaleInstaller(const std::function<void(const QString&, const QString&)>& ready);
    void tailscaleInstallerReady(const QString& package, const QString& error);
    void runTailscaleInstaller(const QString& agentId, const QString& executable, const QString& package);
    void resumeOrJoinHeadscale(const QString& agentId, const QString& executable);
    void requestHeadscaleKey(const QString& agentId, const QString& executable);
    void runHeadscaleLogin(const QString& agentId, const QString& executable, const QByteArray& key);
    void confirmHeadscaleOnline(const QString& agentId, const QString& executable, int attempts);
    void finishTailscaleSetup(const QString& agentId, const QString& error);
    QString m_TailscaleFolder;
    QByteArray m_TailscaleSha256 = PC_CLOUD_TAILSCALE_SHA256; // test đổi được
    QList<std::function<void(const QString&, const QString&)>> m_TailscaleWaiting;
    bool m_TailscaleDownloading = false;
    bool m_TailscaleSetupRunning = false;
    bool m_TailscaleAllowSwitch = false;
    QString m_TailscalePilotToken, m_TailscalePilotAttempt;
    bool m_TailscaleInstallOnly = false;
    void logActivity(const QString& message);
    QStringList m_ActivityLog;
    QNetworkRequest deviceRequest(const QString& path);
    QNetworkAccessManager* m_Nam;

    QHash<QString, QString> m_Attempts;
    QString m_PilotToken, m_PilotAttempt;
    bool m_Enrolled = false;
    bool m_EnrollInFlight = false; // tránh gửi chồng nếu server trả lời chậm hơn chu kỳ timer (10s)

    static QMutex s_LogQueueMutex;
    static QStringList s_LogQueue; // chờ gửi; đầy thì bỏ dòng cũ nhất (mất mạng lâu)
    bool m_LogShipInFlight = false;
    bool m_CrashInFlight = false;
};

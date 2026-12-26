#include "pccloudclient.h"
#include <QDebug>
#include <QTime>
#include "pccloudidentity.h"
#include <QSysInfo>
#include <QTimer>
#include <QUrlQuery>
#include <QHostAddress>
#include "autoupdatechecker.h"
#include "pccloudendpoint.h"
#include "pccloudtailscale.h"
#include <QCryptographicHash>
#include <QDir>
#include <QFileInfo>
#include <QProcess>
#include <QTemporaryFile>
#include <utility>

#include <QEventLoop>

#include <QNetworkReply>
#include <QJsonDocument>
#include <QJsonArray>
#include <QJsonObject>
#include <QUrl>
#include <QSettings>

QString PcCloudClient::serverUrl()
{
    return QStringLiteral(PC_CLOUD_SERVER_URL);
}

static QNetworkRequest cloudRequest(const QString& path)
{
    QNetworkRequest request{QUrl(path)};
    request.setRawHeader("X-PC-Cloud-Version", AutoUpdateChecker::version().toLatin1());
    request.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::ManualRedirectPolicy);
    request.setTransferTimeout(5000);
    return request;
}

// pc-server sinh agent_id, nhưng vẫn percent-encode trước khi ghép vào URL cho chắc.
static QString encodedAgentPath(const QString& agentId, const QString& suffix)
{
    return PcCloudClient::serverUrl() + "/api/public/hosts/" + QString::fromUtf8(QUrl::toPercentEncoding(agentId)) + suffix;
}

QString PcCloudClient::streamBlockReason(const QString& agentId)
{
    if (agentId.isEmpty()) {
        return {};
    }
    QNetworkAccessManager network;
    QEventLoop eventLoop;
    auto reply = network.get(cloudRequest(encodedAgentPath(agentId, "/connect")));
    QObject::connect(reply, &QNetworkReply::finished, &eventLoop, &QEventLoop::quit);
    if (!reply->isFinished()) {
        eventLoop.exec();
    }
    const int status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
    qInfo() << "PcCloud: streamBlockReason" << agentId << "-> HTTP" << status << "networkError=" << reply->error();
    if (status == 426) {
        return tr("Cần cập nhật PC Cloud. Mở Cài đặt để tải bản mới.");
    }
    if (status == 503) {
        const auto error = QJsonDocument::fromJson(reply->readAll()).object().value("error");
        if (error == "agent_update_required") {
            return tr("Máy host cần cập nhật PC Agent trước khi mở phiên.");
        }
        if (error == "agent_updating") {
            return tr("Máy host đang cập nhật PC Agent. Hãy thử lại sau khi cập nhật xong.");
        }
    }
    if (status != 200 || reply->error() != QNetworkReply::NoError) {
        qWarning() << "PcCloud: streamBlockReason" << agentId << "chặn stream vì không kiểm tra được trạng thái (status="
                   << status << ", error=" << reply->errorString() << ")";
        return tr("Không kiểm tra được trạng thái kết nối PC Cloud. Hãy thử lại.");
    }
    return {};
}

PcCloudClient::PcCloudClient(QObject* parent, QNetworkAccessManager* network)
    : QObject(parent)
{
    m_Nam = network ? network : new QNetworkAccessManager(this);
}

// queueLogLine()/shipLogs() (log tập trung, giai đoạn dev — xem CLAUDE.md) định nghĩa ở
// pccloudlogship.cpp, cùng s_LogQueueMutex/s_LogQueue — tách riêng theo concern, vẫn là hàm
// thành viên của PcCloudClient nên có quyền truy cập private như định nghĩa ngay đây.

void PcCloudClient::logActivity(const QString& message)
{
    if (m_ActivityLog.size() >= 100) m_ActivityLog.removeLast();
    m_ActivityLog.prepend(QTime::currentTime().toString("HH:mm:ss") + "  " + message);
    emit activityLogChanged();
    // Danh sách trên chỉ sống trong RAM để hiển thị UI, mất khi app tắt/crash.
    // Ghi thêm qInfo để lưu vào PCCloud-*.log (qInstallMessageHandler ở main.cpp) — cần để
    // debug sau khi tái hiện lỗi connect/pair/timeout với host pc-cloud.
    qInfo() << "PcCloud:" << message;
}

bool PcCloudClient::tailscaleSetupAvailable() const
{
#if defined(Q_OS_WIN) && defined(PC_CLOUD_HEADSCALE_URL)
    return pcCloudTailscaleOriginValid(QUrl(QStringLiteral(PC_CLOUD_HEADSCALE_URL))) &&
           QUrl(serverUrl()).scheme() == QStringLiteral("https");
#else
    return false;
#endif
}

static QString tailscaleExecutable()
{
    const QString programFiles = qEnvironmentVariable("ProgramFiles");
    return programFiles.isEmpty() ? QString() : QDir(programFiles).filePath("Tailscale/tailscale.exe");
}

bool PcCloudClient::tailscaleInstalled() const
{
    const auto executable = tailscaleExecutable();
    return !executable.isEmpty() && QFileInfo(executable).isFile();
}

void PcCloudClient::installTailscale(const QString& agentId)
{
    // Lượt khác đang chạy thì setupTailscale báo bận, không được đổi cách kết thúc của lượt đó.
    if (!m_TailscaleSetupRunning) m_TailscaleInstallOnly = true;
    setupTailscale(agentId);
}

void PcCloudClient::setupTailscale(const QString& agentId, const QString& token, const QString& attempt, bool allowSwitch)
{
#ifdef PC_CLOUD_HEADSCALE_URL
    if (m_TailscaleSetupRunning) {
        emit tailscaleSetupFinished(agentId, tr("Đang thiết lập mạng PC Cloud. Hãy thử lại sau."));
        return;
    }
    if (!tailscaleSetupAvailable()) {
        finishTailscaleSetup(agentId, tr("Bản PC Cloud này chưa hỗ trợ tự kết nối Headscale."));
        return;
    }

    const QString programFiles = qEnvironmentVariable("ProgramFiles");
    const QString windows = qEnvironmentVariable("SystemRoot");
    if (programFiles.isEmpty() || windows.isEmpty()) {
        finishTailscaleSetup(agentId, tr("Không tìm được thư mục cài đặt Windows."));
        return;
    }
    const QString executable = QDir(programFiles).filePath("Tailscale/tailscale.exe");
    m_TailscalePilotToken = token;
    m_TailscalePilotAttempt = attempt;
    m_TailscaleAllowSwitch = allowSwitch;
    m_TailscaleSetupRunning = true;
    if (QFileInfo(executable).isFile()) {
        if (m_TailscaleInstallOnly) finishTailscaleSetup(agentId, {});
        else resumeOrJoinHeadscale(agentId, executable);
        return;
    }

    if (QSysInfo::currentCpuArchitecture() != "x86_64") {
        finishTailscaleSetup(agentId, tr("Vui lòng cài Tailscale cho kiến trúc Windows này rồi thử lại."));
        return;
    }
    downloadTailscaleInstaller(agentId, [this, windows, executable, agentId](const QByteArray& data) {
        auto installer = new QProcess(this);
        auto file = new QTemporaryFile(QDir::temp().filePath("pc-cloud-tailscale-XXXXXX.msi"), installer);
        if (!file->open() || file->write(data) != data.size() || !file->flush()) {
            installer->deleteLater();
            finishTailscaleSetup(agentId, tr("Không lưu được bộ cài Tailscale."));
            return;
        }
        file->close();
        connect(installer, &QProcess::errorOccurred, this, [this, installer, agentId](QProcess::ProcessError error) {
            if (error != QProcess::FailedToStart) return;
            installer->deleteLater();
            finishTailscaleSetup(agentId, tr("Không khởi động được Windows Installer."));
        });
        connect(installer, &QProcess::finished, this, [this, installer, executable, agentId](int code, QProcess::ExitStatus status) {
            installer->deleteLater();
            if (status == QProcess::NormalExit && code == 0 && QFileInfo(executable).isFile()) {
                if (m_TailscaleInstallOnly) finishTailscaleSetup(agentId, {});
                else resumeOrJoinHeadscale(agentId, executable);
                return;
            }
            finishTailscaleSetup(agentId, code == 3010 ? tr("Hãy khởi động lại Windows rồi thiết lập Tailscale.")
                                     : tr("Cài Tailscale chưa hoàn tất (mã %1).").arg(code));
        });
        // /passive: chỉ thanh tiến trình, không trình hướng dẫn; Windows vẫn hỏi quyền (UAC) vì
        // MSI cài cho cả máy (app đã báo trước bằng hộp thoại tiếng Việt).
        logActivity(tr("Đang cài Tailscale. Hãy bấm Yes khi Windows hỏi quyền."));
        installer->start(QDir(windows).filePath("System32/msiexec.exe"),
                         {"/i", QDir::toNativeSeparators(file->fileName()), "/passive", "/norestart"});
    });
#else
    finishTailscaleSetup(agentId, tr("Bản PC Cloud này chưa hỗ trợ tự kết nối Headscale."));
#endif
}

void PcCloudClient::downloadTailscaleInstaller(const QString& agentId, const std::function<void(const QByteArray&)>& install)
{
    logActivity(tr("Đang tải bộ cài Tailscale."));
    auto request = cloudRequest("https://pkgs.tailscale.com/stable/tailscale-setup-1.106.3-amd64.msi");
    request.setTransferTimeout(30000);
    auto reply = m_Nam->get(request);
    connect(reply, &QNetworkReply::downloadProgress, reply, [reply](qint64 bytes, qint64 total) {
        // Chỉ chặn phản hồi lớn bất thường, nội dung đã có SHA-256 kiểm. Bản 1.106.3 nặng 165 MiB: nâng phiên bản ghim
        // thì xem lại trần này.
        constexpr qint64 limit = 400 * 1024 * 1024;
        if (bytes > limit || total > limit) reply->abort();
    });
    connect(reply, &QNetworkReply::finished, this, [this, reply, agentId, install]() {
        reply->deleteLater();
        if (reply->error() != QNetworkReply::NoError ||
            reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt() != 200) {
            qWarning() << "PcCloud: tải bộ cài Tailscale lỗi:" << reply->error()
                       << "HTTP" << reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt()
                       << "dung lượng" << reply->header(QNetworkRequest::ContentLengthHeader).toLongLong();
            finishTailscaleSetup(agentId, tr("Không tải được bộ cài Tailscale."));
            return;
        }
        const QByteArray data = reply->readAll();
        const auto digest = QCryptographicHash::hash(data, QCryptographicHash::Sha256).toHex();
        if (digest != "e395695f0dda1d6cbf50331f497c64de67afa2033d5f23bcb80c17e5d84e8f2f") {
            finishTailscaleSetup(agentId, tr("SHA-256 của bộ cài Tailscale không khớp."));
            return;
        }
        install(data);
    });
}

void PcCloudClient::resumeOrJoinHeadscale(const QString& agentId, const QString& executable)
{
#ifdef PC_CLOUD_HEADSCALE_URL
    const QUrl server(QStringLiteral(PC_CLOUD_HEADSCALE_URL));
    auto prefs = new QProcess(this);
    prefs->setStandardErrorFile(QProcess::nullDevice());
    connect(prefs, &QProcess::errorOccurred, this, [this, prefs, agentId](QProcess::ProcessError error) {
        if (error != QProcess::FailedToStart) return;
        prefs->deleteLater();
        finishTailscaleSetup(agentId, tr("Không khởi động được Tailscale."));
    });
    connect(prefs, &QProcess::finished, this, [this, prefs, agentId, executable, server](int code, QProcess::ExitStatus status) {
        prefs->deleteLater();
        const auto output = status == QProcess::NormalExit && code == 0 ? prefs->readAllStandardOutput() : QByteArray();
        if (pcCloudTailscaleProfileMatches(output, server)) {
            if (pcCloudTailscaleSwitchedOn(output)) {
                logActivity(tr("Đang kết nối mạng PC Cloud."));
                confirmHeadscaleOnline(agentId, executable, 16);
            } else {
                runHeadscaleLogin(agentId, executable, {});
            }
        } else if (!m_TailscaleAllowSwitch && pcCloudTailscaleOtherNetwork(output, server)) {
            m_TailscaleSetupRunning = false;
            m_TailscalePilotToken.clear();
            m_TailscalePilotAttempt.clear();
            logActivity(tr("Tailscale đang dùng mạng khác, chờ người dùng đồng ý chuyển."));
            emit tailscaleSwitchNeeded(agentId);
        } else {
            requestHeadscaleKey(agentId, executable);
        }
    });
    QTimer::singleShot(5000, prefs, [prefs]() { prefs->kill(); });
    prefs->start(executable, {"debug", "prefs"});
#else
    Q_UNUSED(agentId);
    Q_UNUSED(executable);
#endif
}

void PcCloudClient::requestHeadscaleKey(const QString& agentId, const QString& executable)
{
#ifdef PC_CLOUD_HEADSCALE_URL
    const QString suffix = "/hosts/" + QString::fromLatin1(QUrl::toPercentEncoding(agentId)) + "/headscale-key";
    QNetworkRequest request;
    if (m_TailscalePilotToken.isEmpty()) {
        request = deviceRequest("/api/v1" + suffix);
    } else {
        request = cloudRequest(serverUrl() + "/api/v1/pilot" + suffix);
        auto url = request.url();
        if (url.scheme() != "https") {
            finishTailscaleSetup(agentId, tr("Kết nối pilot yêu cầu HTTPS."));
            return;
        }
        QUrlQuery query;
        query.addQueryItem("attempt", m_TailscalePilotAttempt);
        url.setQuery(query);
        request.setUrl(url);
        request.setRawHeader("Authorization", "Bearer " + m_TailscalePilotToken.toLatin1());
    }
    logActivity(tr("Đang yêu cầu khóa kết nối Headscale."));
    auto reply = m_Nam->post(request, QByteArray());
    connect(reply, &QNetworkReply::finished, this, [this, reply, agentId, executable]() {
        reply->deleteLater();
        const int status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
        if (reply->error() != QNetworkReply::NoError || status != 200) {
            const auto error = status == 401 || status == 403
                ? tr("Thiết bị chưa được cấp quyền kết nối host này.")
                : status == 426 ? tr("Cần cập nhật PC Cloud trước khi kết nối.")
                                : tr("Không lấy được khóa kết nối Headscale. Hãy thử lại.");
            finishTailscaleSetup(agentId, error);
            return;
        }
        const auto payload = QJsonDocument::fromJson(reply->readAll()).object();
        const QUrl server(QStringLiteral(PC_CLOUD_HEADSCALE_URL));
        const QUrl loginServer(payload.value("login_server").toString(), QUrl::StrictMode);
        const auto key = payload.value("auth_key").toString().toUtf8();
        if (!pcCloudTailscaleSameOrigin(server, loginServer) || key.isEmpty() || key.size() > 1024) {
            finishTailscaleSetup(agentId, tr("PC Cloud trả về khóa kết nối Headscale không hợp lệ."));
            return;
        }
        runHeadscaleLogin(agentId, executable, key);
    });
#else
    Q_UNUSED(agentId);
    Q_UNUSED(executable);
#endif
}

void PcCloudClient::runHeadscaleLogin(const QString& agentId, const QString& executable, const QByteArray& key)
{
#ifdef PC_CLOUD_HEADSCALE_URL
    auto process = new QProcess(this);
    const bool resuming = key.isEmpty();
    const QUrl server(QStringLiteral(PC_CLOUD_HEADSCALE_URL));
    auto command = pcCloudTailscaleResumeArguments();
    if (!resuming) {
        auto file = new QTemporaryFile(QDir::temp().filePath("pc-cloud-headscale-XXXXXX"), process);
        if (!file->open() || file->write(key) != key.size() || !file->flush()) {
            process->deleteLater();
            finishTailscaleSetup(agentId, tr("Không lưu được khóa kết nối Headscale tạm thời."));
            return;
        }
        file->close();
        command = pcCloudTailscaleLoginArguments(server, server, QDir::toNativeSeparators(file->fileName()));
    }

    process->setStandardOutputFile(QProcess::nullDevice());
    process->setStandardErrorFile(QProcess::nullDevice());
    connect(process, &QProcess::errorOccurred, this, [this, process, agentId](QProcess::ProcessError error) {
        if (error != QProcess::FailedToStart) return;
        process->deleteLater();
        finishTailscaleSetup(agentId, tr("Không khởi động được Tailscale."));
    });
    connect(process, &QProcess::finished, this, [this, process, agentId, executable, resuming](int code, QProcess::ExitStatus status) {
        process->deleteLater();
        if (status == QProcess::NormalExit && code == 0) {
            if (resuming) confirmHeadscaleOnline(agentId, executable, 16);
            else finishTailscaleSetup(agentId, {});
        } else if (resuming) {
            requestHeadscaleKey(agentId, executable);
        } else {
            finishTailscaleSetup(agentId, tr("Tailscale chưa kết nối được Headscale (mã %1).").arg(code));
        }
    });
    QTimer::singleShot(resuming ? 15000 : 50000, process, [process]() { process->kill(); });
    logActivity(tr("Đang kết nối mạng PC Cloud."));
    process->start(executable, command);
#else
    Q_UNUSED(agentId);
    Q_UNUSED(executable);
    Q_UNUSED(key);
#endif
}

// Nối lại xong thì chờ Headscale nhận máy, thường dưới 1 giây. Hết số lần hỏi (mỗi lần cách 500 ms) thì vào lại bằng khóa mới.
void PcCloudClient::confirmHeadscaleOnline(const QString& agentId, const QString& executable, int attempts)
{
    auto process = new QProcess(this);
    process->setStandardErrorFile(QProcess::nullDevice());
    connect(process, &QProcess::errorOccurred, this, [this, process, agentId](QProcess::ProcessError error) {
        if (error != QProcess::FailedToStart) return;
        process->deleteLater();
        finishTailscaleSetup(agentId, tr("Không khởi động được Tailscale."));
    });
    connect(process, &QProcess::finished, this, [this, process, agentId, executable, attempts]() {
        process->deleteLater();
        if (pcCloudTailscaleOnline(process->readAllStandardOutput())) {
            finishTailscaleSetup(agentId, {});
        } else if (attempts > 1) {
            QTimer::singleShot(500, this, [this, agentId, executable, attempts]() {
                confirmHeadscaleOnline(agentId, executable, attempts - 1);
            });
        } else {
            requestHeadscaleKey(agentId, executable);
        }
    });
    QTimer::singleShot(5000, process, [process]() { process->kill(); });
    process->start(executable, {"status", "--json", "--peers=false"});
}

void PcCloudClient::finishTailscaleSetup(const QString& agentId, const QString& error)
{
    const bool installed = std::exchange(m_TailscaleInstallOnly, false);
    m_TailscaleSetupRunning = false;
    m_TailscalePilotToken.clear();
    m_TailscalePilotAttempt.clear();
    logActivity(!error.isEmpty() ? error : installed ? tr("Đã cài Tailscale.") : tr("Đã kết nối mạng PC Cloud."));
    emit tailscaleSetupFinished(agentId, error);
    if (error.isEmpty() && !installed) {
        emit hostsReady(m_ReadyHosts);
        refreshHosts();
    }
}

static QString replyStatus(QNetworkReply* reply)
{
    const auto status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute);
    return status.isValid() ? QStringLiteral("HTTP %1").arg(status.toInt())
                            : QObject::tr("Lỗi mạng (%1)").arg(int(reply->error()));
}

void PcCloudClient::refreshHosts()
{
    // Tránh poll chồng nhau nếu pc-server trả lời chậm hơn chu kỳ timer.
    if (m_RefreshInFlight) {
        return;
    }
    m_RefreshInFlight = true;

    if (!m_Enrolled) {
        QSettings settings;
        const auto identity = pcCloudIdentity(settings);
        if (QUrl(serverUrl()).scheme() != QStringLiteral("https") ||
            identity.value("token").toString().size() != 64) {
            logActivity(tr("Không thể đăng ký. Kiểm tra cấu hình HTTPS và danh tính thiết bị."));
            m_RefreshInFlight = false;
            return;
        }
        auto request = cloudRequest(serverUrl() + "/api/v1/clients/enroll");
        request.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");
        request.setRawHeader("Authorization", "Bearer " + identity.value("token").toString().toLatin1());
        QJsonObject body{{"client_id", identity.value("client_id")}, {"name", QSysInfo::machineHostName()}};
        logActivity(tr("POST /api/v1/clients/enroll · Đang đăng ký"));
        auto reply = m_Nam->post(request, QJsonDocument(body).toJson());
        connect(reply, &QNetworkReply::finished, this, [this, reply]() {
            logActivity("POST /api/v1/clients/enroll · " + replyStatus(reply));
            m_Enrolled = reply->error() == QNetworkReply::NoError &&
                         reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt() == 204;
            m_RefreshInFlight = false;
            reply->deleteLater();
            if (m_Enrolled) {
                refreshHosts();
            }
        });
        return;
    }

    if (m_EventReply && m_EventsHealthy) {
        checkPendingHost();
        m_RefreshInFlight = false;
        return;
    }
    auto reply = m_Nam->get(deviceRequest("/api/v1/hosts"));
    connect(reply, &QNetworkReply::finished, this, [this, reply]() {
        reply->deleteLater();
        m_RefreshInFlight = false;
        // Chỉ log khi lỗi — vòng fallback poll này chạy mỗi 10s khi SSE không hoạt động, log mỗi
        // lần thành công sẽ phình to PCCloud-*.log vô ích (publishHosts() đã tự log khi đổi dữ liệu).
        if (reply->error() != QNetworkReply::NoError) {
            logActivity("GET /api/v1/hosts · " + replyStatus(reply));
        }
        if (reply->error() == QNetworkReply::NoError) {
            if (!m_EventsHealthy) {
                publishHosts(reply->readAll());
            }
            if (!m_EventReply) {
                subscribe();
            }
        }
    });
}

QNetworkRequest PcCloudClient::deviceRequest(const QString& path)
{
    QSettings settings;
    auto request = cloudRequest(serverUrl() + path);
    const auto identity = pcCloudIdentity(settings);
    request.setRawHeader("Authorization", "Bearer " + identity.value("token").toString().toLatin1());
    return request;
}

void PcCloudClient::publishHosts(const QByteArray& data)
{
    const auto doc = QJsonDocument::fromJson(data);
    if (!doc.isArray()) {
        logActivity(tr("Danh sách host không hợp lệ."));
        return;
    }
    QVector<PcCloudHost> hosts;
    QVariantList catalog;
    int onlineCount = 0;
    for (const auto& entry : doc.array()) {
        const auto obj = entry.toObject();
        auto entryMap = obj.toVariantMap();
        const bool ready = obj.value("ready").toBool();
        const bool online = obj.value("online").toBool(ready);
        QString availability = QStringLiteral("offline");
        if (online) {
            ++onlineCount;
            availability = ready ? QStringLiteral("ready") : QStringLiteral("pending");
        }
        entryMap.insert(QStringLiteral("availability"), availability);
        catalog.append(entryMap);
        if (online && ready) {
            hosts.append(PcCloudHost{obj.value("agent_id").toString(), obj.value("hostname").toString(),
                                     obj.value("address").toString(), parsePcCloudPort(obj.value("port")), obj.value("uuid").toString()});
        }
    }
    const QString summary = tr("%1 online · %2 offline · %3 sẵn sàng").arg(onlineCount).arg(catalog.size() - onlineCount).arg(hosts.size());
    // Khi fallback poll 10s (SSE không hoạt động) gọi liên tục với kết quả không đổi, tránh log lặp
    // lại dòng giống nhau mỗi lần — chỉ log khi nội dung thực sự thay đổi.
    if (summary != m_LastHostSummary) {
        m_LastHostSummary = summary;
        logActivity(summary);
    }
    m_ReadyHosts = hosts;
    emit catalogReady(catalog);
    emit hostsReady(hosts);
    checkPendingHost();
}

void PcCloudClient::subscribe()
{
    auto request = deviceRequest("/api/v1/hosts/events");
    request.setTransferTimeout(15000);
    auto reply = m_Nam->get(request);
    m_EventReply = reply;
    connect(reply, &QNetworkReply::readyRead, this, [this, reply]() {
        while (reply->canReadLine()) {
            const auto line = reply->readLine();
            if (line.startsWith("data: ")) {
                if (!m_EventsHealthy) logActivity(tr("Đang nhận cập nhật trực tiếp."));
                m_EventsHealthy = true;
                publishHosts(line.mid(6));
            }
        }
    });
    connect(reply, &QNetworkReply::finished, this, [this, reply]() {
        logActivity(tr("Luồng cập nhật đã đóng · %1").arg(replyStatus(reply)));
        m_EventReply = nullptr;
        m_EventsHealthy = false;
        reply->deleteLater();
    });
}

void PcCloudClient::pairHost(const QString& agentId, const QString& uuid, const QString& pin, const QString& name, const QString& attempt)
{
    if ((!m_Enrolled && m_PilotToken.isEmpty()) || QUrl(serverUrl()).scheme() != QStringLiteral("https")) {
        logActivity(tr("Pair %1 thất bại: thiết bị chưa đăng ký qua HTTPS (enrolled=%2).").arg(agentId, m_Enrolled ? "true" : "false"));
        emit pairRelayed(agentId, false, tr("Thiết bị chưa đăng ký qua HTTPS."));
        return;
    }
    auto request = deviceRequest("/api/v1/hosts/" + QString::fromLatin1(QUrl::toPercentEncoding(agentId)) + "/pair");
    request.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");
    request.setTransferTimeout(30000);
    const bool pilot = !m_PilotToken.isEmpty();
    if (pilot) {
        request.setUrl(QUrl(serverUrl() + "/api/v1/pilot/pair"));
        request.setRawHeader("Authorization", "Bearer " + m_PilotToken.toLatin1());
    }
    QJsonObject body;
    if (pilot) body["attempt"] = m_PilotAttempt;
    for (const auto& host : std::as_const(m_ReadyHosts)) {
        if (host.agentId == agentId && host.uuid == uuid && !uuid.isEmpty()) {
            body["uuid"] = uuid;
            body["address"] = host.address;
            body["port"] = host.port;
            break;
        }
    }
    if (pilot && pilotHost.agentId == agentId && pilotHost.uuid == uuid)
        body["uuid"] = uuid;
    if (!body.contains("uuid")) {
        logActivity(tr("Pair %1 thất bại: không còn khớp host trong danh sách sẵn sàng (uuid %2).").arg(agentId, uuid));
        emit pairRelayed(agentId, false, tr("Thông tin host đã thay đổi."));
        return;
    }
    m_Attempts.insert(agentId, attempt);
    body["attempt_id"] = attempt;
    body["pin"] = pin;
    body["name"] = name;

    logActivity(tr("POST pair relay %1 (attempt %2) · Đang gửi PIN tới host").arg(agentId, attempt));
    QNetworkReply* reply = m_Nam->post(request, QJsonDocument(body).toJson());

    connect(reply, &QNetworkReply::finished, this, [this, reply, agentId, attempt]() {
        reply->deleteLater();

        if (m_Attempts.value(agentId) != attempt) return;
        logActivity(tr("Pair relay %1 (attempt %2) · %3").arg(agentId, attempt, replyStatus(reply)));
        if (reply->error() != QNetworkReply::NoError) {
            emit pairRelayed(agentId, false, reply->errorString());
            return;
        }

        emit pairRelayed(agentId, true, QString());
    });
}

void PcCloudClient::cancelResolve()
{
    ++m_ResolveGeneration;
    m_PendingIP.clear();
    m_ResolveInFlight = false;
}

void PcCloudClient::resolveHost(QString ip, int port)
{
    cancelResolve();
    const QHostAddress address(ip);
    if (address.isNull()) {
        emit resolveFailed(tr("Địa chỉ IP không hợp lệ."));
        return;
    }
    m_PendingIP = address.toString();
    m_PendingPort = port;
    const auto generation = m_ResolveGeneration;
    logActivity(tr("Đang chờ host sẵn sàng tại %1:%2").arg(m_PendingIP).arg(port));
    QTimer::singleShot(30000, this, [this, generation]() {
        if (m_ResolveGeneration == generation) {
            logActivity(tr("Hết 30s chờ host %1 sẵn sàng (chưa thấy online+ready qua pc-server).").arg(m_PendingIP));
            cancelResolve();
            emit resolveFailed(tr("Hết thời gian chờ host sẵn sàng. Hãy thử lại."));
        }
    });
    checkPendingHost();
}

void PcCloudClient::checkPendingHost()
{
    if (m_PendingIP.isEmpty() || !m_Enrolled || m_ResolveInFlight) return;
    m_ResolveInFlight = true;
    QUrlQuery query;
    query.addQueryItem("ip", m_PendingIP);
    if (m_PendingPort > 0) query.addQueryItem("port", QString::number(m_PendingPort));
    const auto generation = m_ResolveGeneration;
    auto reply = m_Nam->get(deviceRequest("/api/v1/hosts/resolve?" + query.toString(QUrl::FullyEncoded)));
    connect(reply, &QNetworkReply::finished, this, [this, reply, generation]() {
        reply->deleteLater();
        if (generation != m_ResolveGeneration) return;
        m_ResolveInFlight = false;
        if (reply->error() != QNetworkReply::NoError) {
            logActivity(tr("GET /api/v1/hosts/resolve · %1").arg(replyStatus(reply)));
            return;
        }
        const auto doc = QJsonDocument::fromJson(reply->readAll());
        if (!doc.isArray()) return;
        const auto hosts = doc.array();
        if (hosts.size() != 1) {
            cancelResolve();
            emit resolveFailed(hosts.isEmpty() ? tr("Không tìm thấy host được cấp quyền tại địa chỉ này.")
                                               : tr("Nhiều host dùng IP này. Hãy chọn host trong danh sách hoặc nhập thêm port."));
            return;
        }
        const auto obj = hosts.first().toObject();
        if (!obj.value("ready").toBool()) return;
        cancelResolve();
        emit hostResolved(PcCloudHost{obj.value("agent_id").toString(), obj.value("hostname").toString(),
                                      obj.value("address").toString(), parsePcCloudPort(obj.value("port")), obj.value("uuid").toString()});
    });
}

bool PcCloudClient::ready(const QString& agent, const QString& uuid, const QString& address, quint16 port) const
{
    if (!m_PilotToken.isEmpty() && pilotHost.agentId == agent && pilotHost.uuid == uuid && !uuid.isEmpty() &&
        pilotHost.address == address && pilotHost.port == port) {
        return true;
    }
    for (const auto& host : m_ReadyHosts) {
        if (host.agentId == agent && host.uuid == uuid && !uuid.isEmpty() &&
            host.address == address && host.port == port) return true;
    }
    return false;
}

void PcCloudClient::reportPairResult(const QString& agent, bool paired)
{
    const QString attempt = m_Attempts.take(agent);
    if (attempt.isEmpty()) return;
    auto request = deviceRequest("/api/v1/attempts/" + attempt + "/result");
    request.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");
    auto reply = m_Nam->post(request, QJsonDocument(QJsonObject{{"result", paired ? "paired" : "failed"}}).toJson());
    connect(reply, &QNetworkReply::finished, reply, &QObject::deleteLater);
}

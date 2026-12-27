#include "pccloudclient.h"
#include <QDebug>
#include <QTime>
#include "pccloudidentity.h"
#include <QSysInfo>
#include <QTimer>
#include <QUrlQuery>
#include "autoupdatechecker.h"
#include "pccloudtailscale.h"
#include <QCryptographicHash>
#include <QDir>
#include <QFileInfo>
#include <QProcess>
#include <QSaveFile>
#include <QStandardPaths>
#include <QTemporaryFile>
#include <memory>
#include <utility>

#include <QEventLoop>

#include <QNetworkReply>
#include <QJsonDocument>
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
    m_TailscaleFolder = QStandardPaths::writableLocation(QStandardPaths::AppLocalDataLocation) + "/tailscale-setup";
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
    fetchTailscaleInstaller([this, agentId, executable](const QString& package, const QString& error) {
        if (error.isEmpty()) runTailscaleInstaller(agentId, executable, package);
        else finishTailscaleSetup(agentId, error);
    });
#else
    finishTailscaleSetup(agentId, tr("Bản PC Cloud này chưa hỗ trợ tự kết nối Headscale."));
#endif
}

void PcCloudClient::prefetchTailscale()
{
    if (!tailscaleSetupAvailable() || QSysInfo::currentCpuArchitecture() != "x86_64") return;
    if (tailscaleInstalled()) QDir(m_TailscaleFolder).removeRecursively(); // không cần giữ bộ cài nữa
    else fetchTailscaleInstaller({});
}

void PcCloudClient::fetchTailscaleInstaller(const std::function<void(const QString&, const QString&)>& ready)
{
    if (ready) m_TailscaleWaiting.append(ready);
    if (m_TailscaleDownloading) return;
    const auto path = QDir(m_TailscaleFolder).filePath(PC_CLOUD_TAILSCALE_MSI);
    if (pcCloudFileMatches(path, m_TailscaleSha256)) {
        tailscaleInstallerReady(path, {});
        return;
    }
    // Không dùng QTemporaryFile: close() của nó không đóng file thật, app vẫn giữ quyền ghi nên msiexec không mở được
    // (mã 1619). QSaveFile đóng hẳn khi commit().
    auto file = std::make_shared<QSaveFile>(path);
    if (!QDir().mkpath(m_TailscaleFolder) || !file->open(QIODevice::WriteOnly)) {
        tailscaleInstallerReady({}, tr("Không lưu được bộ cài Tailscale."));
        return;
    }
    m_TailscaleDownloading = true;
    logActivity(tr("Đang tải bộ cài Tailscale."));
    auto request = cloudRequest("https://pkgs.tailscale.com/stable/" PC_CLOUD_TAILSCALE_MSI);
    request.setTransferTimeout(30000);
    auto reply = m_Nam->get(request);
    auto hash = std::make_shared<QCryptographicHash>(QCryptographicHash::Sha256);
    const auto save = [reply, file, hash]() {
        const auto data = reply->readAll();
        hash->addData(data);
        return file->write(data) == data.size();
    };
    connect(reply, &QNetworkReply::readyRead, this, [reply, save]() {
        if (!save()) reply->abort();
    });
    connect(reply, &QNetworkReply::downloadProgress, reply, [reply](qint64 bytes, qint64 total) {
        // Chỉ chặn phản hồi lớn bất thường, nội dung đã có SHA-256 kiểm. Bản 1.106.3 nặng 165 MiB: nâng phiên bản ghim
        // thì xem lại trần này.
        constexpr qint64 limit = 400 * 1024 * 1024;
        if (bytes > limit || total > limit) reply->abort();
    });
    connect(reply, &QNetworkReply::finished, this, [this, reply, file, hash, save, path]() {
        reply->deleteLater();
        m_TailscaleDownloading = false;
        if (file->error() != QFileDevice::NoError) {
            tailscaleInstallerReady({}, tr("Không lưu được bộ cài Tailscale."));
            return;
        }
        if (reply->error() != QNetworkReply::NoError ||
            reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt() != 200) {
            qWarning() << "PcCloud: tải bộ cài Tailscale lỗi:" << reply->error()
                       << "HTTP" << reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt()
                       << "dung lượng" << reply->header(QNetworkRequest::ContentLengthHeader).toLongLong();
            tailscaleInstallerReady({}, tr("Không tải được bộ cài Tailscale."));
            return;
        }
        const bool saved = save();
        if (hash->result().toHex() != m_TailscaleSha256) {
            tailscaleInstallerReady({}, tr("SHA-256 của bộ cài Tailscale không khớp."));
            return;
        }
        if (saved && file->commit()) tailscaleInstallerReady(path, {});
        else tailscaleInstallerReady({}, tr("Không lưu được bộ cài Tailscale."));
    });
}

void PcCloudClient::tailscaleInstallerReady(const QString& package, const QString& error)
{
    logActivity(error.isEmpty() ? tr("Đã có bộ cài Tailscale.") : error);
    const auto waiting = std::exchange(m_TailscaleWaiting, {});
    for (const auto& ready : waiting) ready(package, error);
}

void PcCloudClient::runTailscaleInstaller(const QString& agentId, const QString& executable, const QString& package)
{
    // Tên không khớp "PCCloud-*.log" để không bị dọn chung với log app (main.cpp).
    const auto log = QDir::toNativeSeparators(QDir::temp().filePath("PCCloudTailscale.log"));
    auto installer = new QProcess(this);
    connect(installer, &QProcess::errorOccurred, this, [this, installer, agentId](QProcess::ProcessError error) {
        if (error != QProcess::FailedToStart) return;
        installer->deleteLater();
        finishTailscaleSetup(agentId, tr("Không khởi động được Windows Installer."));
    });
    connect(installer, &QProcess::finished, this, [this, installer, executable, agentId, log](int code, QProcess::ExitStatus status) {
        installer->deleteLater();
        if (status == QProcess::NormalExit && code == 0 && QFileInfo(executable).isFile()) {
            QDir(m_TailscaleFolder).removeRecursively();
            if (m_TailscaleInstallOnly) finishTailscaleSetup(agentId, {});
            else resumeOrJoinHeadscale(agentId, executable);
            return;
        }
        qWarning() << "PcCloud: cài Tailscale lỗi, mã" << code << "log" << log;
        finishTailscaleSetup(agentId, code == 3010 ? tr("Hãy khởi động lại Windows rồi thiết lập Tailscale.")
                                 : tr("Cài Tailscale chưa hoàn tất (mã %1).").arg(code));
    });
    // /passive: chỉ thanh tiến trình, không trình hướng dẫn; Windows vẫn hỏi quyền (UAC) vì
    // MSI cài cho cả máy (app đã báo trước bằng hộp thoại tiếng Việt).
    logActivity(tr("Đang cài Tailscale. Hãy bấm Yes khi Windows hỏi quyền."));
    installer->start(QDir(qEnvironmentVariable("SystemRoot")).filePath("System32/msiexec.exe"),
                     {"/i", QDir::toNativeSeparators(package), "/passive", "/norestart", "/l*v", log});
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
}

static QString replyStatus(QNetworkReply* reply)
{
    const auto status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute);
    return status.isValid() ? QStringLiteral("HTTP %1").arg(status.toInt())
                            : QObject::tr("Lỗi mạng (%1)").arg(int(reply->error()));
}

// Đăng ký thiết bị để gửi được log và báo cáo crash. Gọi lại mỗi 10 giây tới khi được, xong rồi thì không gọi nữa.
void PcCloudClient::enroll()
{
    if (m_Enrolled || m_EnrollInFlight) {
        return;
    }
    QSettings settings;
    const auto identity = pcCloudIdentity(settings);
    if (QUrl(serverUrl()).scheme() != QStringLiteral("https") ||
        identity.value("token").toString().size() != 64) {
        logActivity(tr("Không thể đăng ký. Kiểm tra cấu hình HTTPS và danh tính thiết bị."));
        return;
    }
    m_EnrollInFlight = true;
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
        m_EnrollInFlight = false;
        reply->deleteLater();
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

void PcCloudClient::pairHost(const QString& agentId, const QString& uuid, const QString& pin, const QString& name, const QString& attempt)
{
    if (m_PilotToken.isEmpty() || QUrl(serverUrl()).scheme() != QStringLiteral("https")) {
        logActivity(tr("Pair %1 thất bại: chưa giữ máy hoặc server không phải HTTPS.").arg(agentId));
        emit pairRelayed(agentId, false, tr("Chưa giữ máy này trên PC Cloud."));
        return;
    }
    if (pilotHost.agentId != agentId || pilotHost.uuid != uuid || uuid.isEmpty()) {
        logActivity(tr("Pair %1 thất bại: không khớp PC đang giữ (uuid %2).").arg(agentId, uuid));
        emit pairRelayed(agentId, false, tr("Thông tin host đã thay đổi."));
        return;
    }
    auto request = cloudRequest(serverUrl() + "/api/v1/pilot/pair");
    request.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");
    request.setRawHeader("Authorization", "Bearer " + m_PilotToken.toLatin1());
    request.setTransferTimeout(30000);
    m_Attempts.insert(agentId, attempt);
    const QJsonObject body{{"attempt", m_PilotAttempt}, {"uuid", uuid}, {"attempt_id", attempt}, {"pin", pin}, {"name", name}};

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

bool PcCloudClient::ready(const QString& agent, const QString& uuid, const QString& address, quint16 port) const
{
    return !m_PilotToken.isEmpty() && pilotHost.agentId == agent && pilotHost.uuid == uuid && !uuid.isEmpty() &&
           pilotHost.address == address && pilotHost.port == port;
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

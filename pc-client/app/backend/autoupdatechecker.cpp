#include "autoupdatechecker.h"
#include "pccloudclient.h"

#include <QCoreApplication>
#include <QCryptographicHash>
#include <QDir>
#include <QFile>
#include <QJsonDocument>
#include <QJsonObject>
#include <QNetworkReply>
#include <QProcess>
#include <QRegularExpression>
#include <QSaveFile>
#include <QSettings>
#include <QStandardPaths>
#include <QTemporaryDir>
#include <QVersionNumber>
#include <memory>
#include <openssl/evp.h>

namespace {
bool isVersion(const QString& value)
{
    static const QRegularExpression pattern(QStringLiteral(
        "\\A(0|[1-9][0-9]{0,5})\\.(0|[1-9][0-9]{0,5})\\.(0|[1-9][0-9]{0,5})\\z"));
    return pattern.match(value).hasMatch();
}

bool verifiesRelease(const QJsonObject& release)
{
    const QByteArray key = QByteArray::fromBase64(PC_CLOUD_UPDATE_KEY);
    const auto version = release.value("version").toString();
    const auto url = release.value("url").toString();
    const auto hash = release.value("sha256").toString();
    const auto signature = QByteArray::fromBase64(release.value("signature").toString().toLatin1());
    const QUrl target(url, QUrl::StrictMode);
    static const QRegularExpression hashPattern(QStringLiteral("\\A[0-9a-f]{64}\\z"));
    if (key.size() != 32 || signature.size() != 64 || !isVersion(version) ||
        !hashPattern.match(hash).hasMatch() || !target.isValid() ||
        target.scheme() != "https" || target.host().isEmpty() || !target.userInfo().isEmpty()) {
        return false;
    }
    const QByteArray message = "pc-cloud-release-v1\nclient\nwindows-x64\n" +
        version.toUtf8() + '\n' + url.toUtf8() + '\n' + hash.toLatin1() + '\n';
    std::unique_ptr<EVP_PKEY, decltype(&EVP_PKEY_free)> publicKey(
        EVP_PKEY_new_raw_public_key(EVP_PKEY_ED25519, nullptr,
            reinterpret_cast<const unsigned char*>(key.constData()), key.size()), EVP_PKEY_free);
    std::unique_ptr<EVP_MD_CTX, decltype(&EVP_MD_CTX_free)> context(EVP_MD_CTX_new(), EVP_MD_CTX_free);
    return publicKey && context &&
        EVP_DigestVerifyInit(context.get(), nullptr, nullptr, nullptr, publicKey.get()) == 1 &&
        EVP_DigestVerify(context.get(), reinterpret_cast<const unsigned char*>(signature.constData()), signature.size(),
                         reinterpret_cast<const unsigned char*>(message.constData()), message.size()) == 1;
}

#ifdef Q_OS_WIN
QString psQuote(QString text)
{
    return "'" + text.replace("'", "''") + "'";
}

bool launchInstaller(const QString& fileName)
{
    const QString shell = qEnvironmentVariable("SystemRoot") + "/System32/WindowsPowerShell/v1.0/powershell.exe";
    const QString installer = qEnvironmentVariable("SystemRoot") + "/System32/msiexec.exe";
    const QString installed = qEnvironmentVariable("ProgramFiles") + "/PC Cloud/PCCloud.exe";
    const auto pid = QCoreApplication::applicationPid();
    const QString command = QStringLiteral(
        "$ErrorActionPreference='Stop';"
        "$old=Get-Process -Id %1 -ErrorAction SilentlyContinue;"
        "$package=%2; $previous=%3; $installed=%4;"
        "try {"
        "  if ($old -and !$old.WaitForExit(20000)) { throw 'PC Cloud is still running' };"
        "  $arguments='/i ' + [char]34 + $package + [char]34 + ' /passive /norestart';"
        "  $result=Start-Process -FilePath %5 -ArgumentList $arguments -Wait -PassThru;"
        "  if ($result.ExitCode -eq 0 -and (Test-Path -LiteralPath $installed)) { Start-Process -FilePath $installed }"
        "  elseif ($result.ExitCode -eq 3010) {"
        "    Add-Type -AssemblyName System.Windows.Forms;"
        "    [void][Windows.Forms.MessageBox]::Show('Restart Windows to finish updating.', 'PC Cloud');"
        "  } else { throw ('Windows Installer: ' + $result.ExitCode) }"
        "} catch {"
        "  if ((!$old -or $old.HasExited) -and (Test-Path -LiteralPath $previous)) { Start-Process -FilePath $previous };"
        "  Add-Type -AssemblyName System.Windows.Forms;"
        "  [void][Windows.Forms.MessageBox]::Show($_.Exception.Message, 'PC Cloud');"
        "} finally { Remove-Item -LiteralPath (Split-Path -Parent $package) -Recurse -Force -ErrorAction SilentlyContinue }")
        .arg(pid).arg(psQuote(fileName), psQuote(QCoreApplication::applicationFilePath()),
                      psQuote(installed), psQuote(installer));
    QByteArray utf16;
    utf16.reserve(command.size() * 2);
    for (QChar ch : command) {
        utf16.append(char(ch.unicode() & 0xff));
        utf16.append(char(ch.unicode() >> 8));
    }
    return QProcess::startDetached(shell, {"-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden",
                                           "-EncodedCommand", QString::fromLatin1(utf16.toBase64())});
}
#endif
}

AutoUpdateChecker::AutoUpdateChecker(QObject* parent)
    : QObject(parent), m_Network(this)
{
    m_Network.setRedirectPolicy(QNetworkRequest::NoLessSafeRedirectPolicy);
}

QString AutoUpdateChecker::version()
{
    return QStringLiteral(PC_CLOUD_VERSION);
}

bool AutoUpdateChecker::supported()
{
#if defined(Q_OS_WIN) && defined(Q_PROCESSOR_X86_64)
    return true;
#else
    return false;
#endif
}

void AutoUpdateChecker::start()
{
    if (m_Busy || !supported()) {
        return;
    }
    const QUrl endpoint(PcCloudClient::serverUrl() + "/api/public/updates/client");
    if (endpoint.scheme() != "https") {
        finish(tr("Cần địa chỉ HTTPS để kiểm tra cập nhật."));
        return;
    }
    m_Busy = true;
    m_Status = tr("Đang kiểm tra cập nhật…");
    emit changed();

    QNetworkRequest request(endpoint);
    request.setTransferTimeout(8000);
    auto reply = m_Network.get(request);
    connect(reply, &QNetworkReply::readyRead, this, [reply]() {
        if (reply->bytesAvailable() > 65536) {
            reply->abort();
        }
    });
    connect(reply, &QNetworkReply::finished, this, [this, reply]() {
        reply->deleteLater();
        if (reply->error() != QNetworkReply::NoError) {
            finish(tr("Không kiểm tra được cập nhật."));
            return;
        }
        const auto document = QJsonDocument::fromJson(reply->readAll());
        const auto release = document.object();
        const auto minimum = release.value("minimum").toString();
        const auto latest = release.value("version").toString();
        if (!document.isObject() || (!minimum.isEmpty() && !isVersion(minimum))) {
            finish(tr("Thông tin bản phát hành không hợp lệ."));
            return;
        }
        const auto current = QVersionNumber::fromString(version());
        m_Required = !minimum.isEmpty() && current < QVersionNumber::fromString(minimum);
        m_AvailableVersion.clear();
        m_URL.clear();
        if (release.value("catalog_error").toBool()) {
            finish(tr("Nguồn phát hành PC Cloud hiện không khả dụng."));
            return;
        }
        if (!latest.isEmpty() && !verifiesRelease(release)) {
            finish(tr("Không xác minh được chữ ký bản phát hành."));
            return;
        }
        if (!latest.isEmpty() && current < QVersionNumber::fromString(latest)) {
            m_AvailableVersion = latest;
            m_URL = QUrl(release.value("url").toString());
            m_Hash = release.value("sha256").toString();
            m_Signature = release.value("signature").toString();
            finish(m_Required ? tr("Cập nhật bắt buộc lên bản %1.").arg(latest) :
                                tr("Có bản cập nhật %1.").arg(latest));
            if (!m_Required)
                prefetch();
        } else {
            finish(m_Required ? tr("Bản hiện tại đã hết hỗ trợ. Chưa có gói cài phù hợp.") :
                                tr("PC Cloud đã ở phiên bản mới nhất."));
        }
    });
}

void AutoUpdateChecker::install()
{
#ifdef Q_OS_WIN
    if (m_Busy || m_AvailableVersion.isEmpty() || !m_URL.isValid()) {
        return;
    }
    auto directory = std::make_shared<QTemporaryDir>(QDir::tempPath() + "/pc-cloud-update-XXXXXX");
    auto file = std::make_shared<QFile>(directory->filePath("PCCloud.msi"));
    if (!directory->isValid() || !file->open(QIODevice::WriteOnly)) {
        finish(tr("Không tạo được file tải xuống."));
        return;
    }
    m_Busy = true;
    m_Status = tr("Đang tải bản cập nhật…");
    emit changed();
    auto hash = std::make_shared<QCryptographicHash>(QCryptographicHash::Sha256);
    const QByteArray expected = m_Hash.toLatin1();
    QNetworkRequest request(m_URL);
    request.setTransferTimeout(20000);
    auto reply = m_Network.get(request);
    auto save = [reply, file, hash]() {
        const auto bytes = reply->readAll();
        if (file->size() + bytes.size() > 512 * 1024 * 1024 || file->write(bytes) != bytes.size()) {
            return false;
        }
        hash->addData(bytes);
        return true;
    };
    connect(reply, &QNetworkReply::readyRead, this, [reply, save]() {
        if (!save()) {
            reply->abort();
        }
    });
    connect(reply, &QNetworkReply::finished, this, [this, reply, file, directory, hash, expected, save]() {
        reply->deleteLater();
        if (reply->error() != QNetworkReply::NoError || !save() || !file->flush() ||
            hash->result().toHex() != expected) {
            file->close();
            finish(tr("Tải bản cập nhật thất bại hoặc file tải xuống không khớp SHA-256."));
            return;
        }
        file->close();
        if (!launchInstaller(file->fileName())) {
            finish(tr("Không mở được trình cài đặt."));
            return;
        }
        directory->setAutoRemove(false);
        QCoreApplication::quit();
    });
#endif
}

static const char* pendingVersionKey = "pccloud/pendingUpdateVersion";
static const char* pendingPathKey = "pccloud/pendingUpdatePath";
static const char* pendingHashKey = "pccloud/pendingUpdateSha256";
static const char* pendingUrlKey = "pccloud/pendingUpdateUrl";
static const char* pendingSignatureKey = "pccloud/pendingUpdateSignature";

static QByteArray fileSha256(const QString& path)
{
    QFile file(path);
    QCryptographicHash hash(QCryptographicHash::Sha256);
    return file.open(QIODevice::ReadOnly) && hash.addData(&file) ? hash.result().toHex() : QByteArray();
}

// Tải ngầm bản mới vào %LOCALAPPDATA%\PC Cloud\updates; lần mở app sau installPendingUpdate() cài.
void AutoUpdateChecker::prefetch()
{
#ifdef Q_OS_WIN
    if (m_Prefetching || m_AvailableVersion.isEmpty() || !m_URL.isValid())
        return;
    QSettings settings;
    if (settings.value(pendingVersionKey).toString() == m_AvailableVersion &&
        fileSha256(settings.value(pendingPathKey).toString()) == m_Hash.toLatin1()) {
        m_Status = tr("Bản %1 đã tải sẵn, sẽ cài khi mở lại PC Cloud.").arg(m_AvailableVersion);
        emit changed();
        return;
    }
    const QString dir = QStandardPaths::writableLocation(QStandardPaths::AppLocalDataLocation) + "/updates";
    if (!QDir().mkpath(dir))
        return;
    auto file = std::make_shared<QSaveFile>(dir + "/PCCloud-" + m_AvailableVersion + ".msi");
    if (!file->open(QIODevice::WriteOnly))
        return;
    m_Prefetching = true;
    auto hash = std::make_shared<QCryptographicHash>(QCryptographicHash::Sha256);
    const QString version = m_AvailableVersion;
    const QByteArray expected = m_Hash.toLatin1();
    const QString url = m_URL.toString();
    const QString signature = m_Signature;
    QNetworkRequest request(m_URL);
    request.setTransferTimeout(60000);
    auto reply = m_Network.get(request);
    auto save = [reply, file, hash]() {
        const auto bytes = reply->readAll();
        if (file->size() + bytes.size() > 512 * 1024 * 1024 || file->write(bytes) != bytes.size())
            return false;
        hash->addData(bytes);
        return true;
    };
    connect(reply, &QNetworkReply::readyRead, this, [reply, save]() {
        if (!save())
            reply->abort();
    });
    connect(reply, &QNetworkReply::finished, this, [this, reply, file, hash, expected, version, url, signature, save]() {
        reply->deleteLater();
        m_Prefetching = false;
        if (reply->error() != QNetworkReply::NoError || !save() || hash->result().toHex() != expected || !file->commit()) {
            file->cancelWriting();
            return;
        }
        QSettings settings;
        settings.setValue(pendingVersionKey, version);
        settings.setValue(pendingPathKey, file->fileName());
        settings.setValue(pendingHashKey, QString::fromLatin1(expected));
        // Lưu cả descriptor đã ký: lúc cài kiểm lại chữ ký (QSettings ở HKCU, user nào cũng sửa được).
        settings.setValue(pendingUrlKey, url);
        settings.setValue(pendingSignatureKey, signature);
        if (!m_Busy && version == m_AvailableVersion) {
            m_Status = tr("Bản %1 đã tải sẵn, sẽ cài khi mở lại PC Cloud.").arg(version);
            emit changed();
        }
    });
#endif
}

bool AutoUpdateChecker::installPendingUpdate()
{
#ifdef Q_OS_WIN
    QSettings settings;
    const auto pending = settings.value(pendingVersionKey).toString();
    const auto path = settings.value(pendingPathKey).toString();
    const auto expected = settings.value(pendingHashKey).toString().toLatin1();
    QJsonObject release;
    release.insert("version", pending);
    release.insert("url", settings.value(pendingUrlKey).toString());
    release.insert("sha256", QString::fromLatin1(expected));
    release.insert("signature", settings.value(pendingSignatureKey).toString());
    if (pending.isEmpty())
        return false;
    // Xoá ghi chú trước khi cài: cài lỗi thì lần mở sau không lặp lại mãi.
    for (const char* key : {pendingVersionKey, pendingPathKey, pendingHashKey, pendingUrlKey, pendingSignatureKey})
        settings.remove(key);
    settings.sync();
    // Chữ ký Ed25519 phủ phiên bản + sha256: file khác hoặc ghi chú bị sửa thì không cài.
    if (!supported() || !isVersion(pending) || !pendingIsNewer(pending, version()) ||
        expected.size() != 64 || !verifiesRelease(release) || fileSha256(path) != expected) {
        QFile::remove(path);
        return false;
    }
    return launchInstaller(path);
#else
    return false;
#endif
}

void AutoUpdateChecker::finish(const QString& status)
{
    m_Busy = false;
    m_Status = status;
    emit changed();
}

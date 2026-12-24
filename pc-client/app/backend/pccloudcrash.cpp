#include "pccloudcrash.h"
#include "pccloudclient.h"

#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonDocument>
#include <QNetworkReply>
#include <QRegularExpression>

static const QString kAsked = QStringLiteral("PCCloud-*.crash");
static const QString kConsented = QStringLiteral("PCCloud-*.crash-send");

// Server nhận 16384 ký tự: stack (dưới 5000) đứng trước, phần còn lại là cuối file log.
static const int kMaxDetail = 16000;
static const int kLogTail = 8000;

static QStringList newestFirst(const QString& dir, const QString& pattern)
{
    return QDir(dir).entryList({pattern}, QDir::Files, QDir::Time);
}

// Lỗi nằm trong DLL hệ thống (mọi C++ exception đều ở KERNELBASE) thì offset đổi theo bản Windows và không nói
// lên lỗi nào: bỏ offset, thêm chỗ gọi gần nhất trong app để server gom đúng nhóm. Stack vẫn có đủ địa chỉ.
static QString groupTitle(const QString& where, const QString& stack)
{
    static const QRegularExpression frame(QStringLiteral("^#\\d+ (PCCloud\\.exe\\+0x[0-9A-F]+)\\s*$"),
            QRegularExpression::MultilineOption | QRegularExpression::CaseInsensitiveOption);
    const auto match = frame.match(stack);
    if (where.contains(QLatin1String("PCCloud.exe+"), Qt::CaseInsensitive) || !match.hasMatch()) {
        return where;
    }
    return where.section('+', 0, 0) + QStringLiteral(" · ") + match.captured(1);
}

// Đường dẫn trong log thường nằm dưới thư mục người dùng; tên người dùng Windows hay là tên thật.
static QString hideUserName(QString text)
{
    static const QRegularExpression home(QStringLiteral("([\\\\/]+Users[\\\\/]+)[^\\\\/\"'\r\n]+"), QRegularExpression::CaseInsensitiveOption);
    return text.replace(home, QStringLiteral("\\1***"));
}

bool PcCloudCrash::pending(const QString& dir)
{
    for (const auto& name : newestFirst(dir, kAsked)) {
        if (QFileInfo(QDir(dir).filePath(name)).size() > 0) { // file rỗng: không ghi kịp lúc crash, không có gì để gửi
            return true;
        }
    }
    return false;
}

void PcCloudCrash::answer(const QString& dir, bool send)
{
    const QDir folder(dir);
    for (const auto& name : newestFirst(dir, kAsked)) {
        const auto path = folder.filePath(name);
        // Không đổi tên được thì cũng xóa, nếu không lần nào mở app cũng hỏi lại.
        if (!send || !QFile::rename(path, path + "-send")) {
            QFile::remove(path);
        }
    }
}

QJsonObject PcCloudCrash::next(const QString& dir, QString* path)
{
    path->clear();
    const QDir folder(dir);
    for (const auto& name : newestFirst(dir, kConsented)) {
        const auto current = folder.filePath(name);
        QFile file(current);
        if (!file.open(QIODevice::ReadOnly)) {
            continue;
        }
        const auto text = QString::fromUtf8(file.read(64 * 1024));
        const auto written = file.fileTime(QFileDevice::FileModificationTime);
        file.close();
        const auto version = text.section('\n', 0, 0).trimmed(), title = text.section('\n', 1, 1).trimmed();
        if (version.isEmpty() || title.isEmpty()) {
            QFile::remove(current); // ghi dở lúc crash
            continue;
        }
        auto detail = text.section('\n', 3).trimmed().left(kMaxDetail - kLogTail - 100);
        // Chỉ nhận đúng dạng tên file log của app, không theo đường dẫn ghi trong file.
        static const QRegularExpression logName(QStringLiteral("^PCCloud-\\d+\\.log$"));
        const auto log = text.section('\n', 2, 2).trimmed();
        if (logName.match(log).hasMatch()) {
            QFile logFile(folder.filePath(log));
            if (logFile.open(QIODevice::ReadOnly)) {
                if (logFile.size() > kLogTail) {
                    logFile.seek(logFile.size() - kLogTail);
                    logFile.readLine(); // dòng bị cắt đầu có thể còn sót tên người dùng
                }
                detail += "\n\nLog:\n" + hideUserName(QString::fromUtf8(logFile.readAll())).trimmed();
            }
        }
        *path = current;
        return {{"version", version}, {"title", groupTitle(title, detail)}, {"detail", detail}, {"at", written.toSecsSinceEpoch()}};
    }
    return {};
}

void PcCloudCrash::prune(const QString& dir, int keep)
{
    for (const auto& pattern : {QStringLiteral("PCCloud-*.dmp"), kAsked, kConsented}) {
        const auto names = newestFirst(dir, pattern);
        for (int i = keep; i < names.size(); i++) {
            QFile::remove(QDir(dir).filePath(names.at(i)));
        }
    }
}

void PcCloudClient::shipCrash(const QString& dir)
{
    if (m_CrashInFlight || !m_Enrolled) {
        return;
    }
    QString path;
    const auto report = PcCloudCrash::next(dir, &path);
    if (path.isEmpty()) {
        return;
    }
    m_CrashInFlight = true;
    auto request = deviceRequest("/api/v1/clients/crashes");
    request.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");
    auto reply = m_Nam->post(request, QJsonDocument(report).toJson(QJsonDocument::Compact));
    connect(reply, &QNetworkReply::finished, this, [this, reply, path]() {
        reply->deleteLater();
        m_CrashInFlight = false;
        const int status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
        // 400/413: server từ chối hẳn, gửi lại cũng vậy. Lỗi khác thì để nguyên file cho lượt sau.
        if ((status >= 200 && status < 300) || status == 400 || status == 413) {
            QFile::remove(path);
        }
    });
}

#pragma once
#include <QDateTime>
#include <QDir>
#include <QFile>
#include <QJsonDocument>
#include <QJsonObject>
#include <QSaveFile>
#include <QStandardPaths>
#include <QVariantMap>

// Điều khoản sử dụng lưu trên máy để mở app là đọc được ngay, không tải lại mỗi lần. App chỉ có tiếng Việt nên một file.
// Đổi phiên bản thì server báo kèm danh sách PC (PilotView.syncTerms), 24 giờ chỉ là lưới an toàn.
namespace TermsCache {

inline constexpr qint64 freshMs = 24 * 3600 * 1000;

inline QString path()
{
    return QStandardPaths::writableLocation(QStandardPaths::CacheLocation) + "/terms-vi.json";
}

// Ghi hỏng (đầy đĩa, không có quyền) thì thôi: lần mở app sau tải lại.
inline void save(const QString& server, const QJsonObject& terms, qint64 now = QDateTime::currentMSecsSinceEpoch())
{
    QDir().mkpath(QFileInfo(path()).path());
    QSaveFile file(path());
    if (!file.open(QIODevice::WriteOnly))
        return;
    file.write(QJsonDocument(QJsonObject{{"server", server}, {"saved", static_cast<double>(now)}, {"terms", terms}}).toJson(QJsonDocument::Compact));
    file.commit();
}

// {version, markdown, ..., fresh}; rỗng khi chưa có, file hỏng, hoặc của server khác (bản dev trỏ chỗ khác).
inline QVariantMap load(const QString& server, qint64 now)
{
    QFile file(path());
    if (!file.open(QIODevice::ReadOnly))
        return {};
    const auto kept = QJsonDocument::fromJson(file.readAll()).object();
    const auto terms = kept["terms"].toObject();
    if (kept["server"].toString() != server || terms["version"].toString().isEmpty() || terms["markdown"].toString().isEmpty())
        return {};
    auto result = terms.toVariantMap();
    // Đồng hồ máy bị chỉnh lùi thì tuổi âm: coi là cũ.
    const qint64 age = now - static_cast<qint64>(kept["saved"].toDouble());
    result["fresh"] = age >= 0 && age < freshMs;
    return result;
}

}

#pragma once

#include <QJsonDocument>
#include <QJsonObject>
#include <QStringList>
#include <QUrl>

inline bool pcCloudTailscaleOriginValid(const QUrl& server)
{
    return server.isValid() && server.scheme() == "https" && !server.host().isEmpty() &&
           server.authority().indexOf('@') < 0 && !server.hasQuery() && !server.hasFragment() &&
           (server.path().isEmpty() || server.path() == "/");
}

inline bool pcCloudTailscaleSameOrigin(const QUrl& server, const QUrl& other)
{
    return pcCloudTailscaleOriginValid(server) && pcCloudTailscaleOriginValid(other) &&
           server.host() == other.host() && server.port(443) == other.port(443);
}

inline bool pcCloudTailscaleProfileMatches(const QByteArray& prefsJson, const QUrl& server)
{
    const auto prefs = QJsonDocument::fromJson(prefsJson).object();
    return prefs.value("LoggedOut") == QJsonValue(false) &&
           pcCloudTailscaleSameOrigin(server, QUrl(prefs.value("ControlURL").toString(), QUrl::StrictMode));
}

// Tailscale đang đăng nhập một mạng khác (tailnet riêng của người thuê, Tailscale cloud...):
// phải hỏi trước khi chuyển sang Headscale của PC Cloud, không tự đè.
inline bool pcCloudTailscaleOtherNetwork(const QByteArray& prefsJson, const QUrl& server)
{
    const auto prefs = QJsonDocument::fromJson(prefsJson).object();
    const auto control = prefs.value("ControlURL").toString();
    return prefs.value("LoggedOut") == QJsonValue(false) && !control.isEmpty() &&
           !pcCloudTailscaleSameOrigin(server, QUrl(control, QUrl::StrictMode));
}

// Tailscale đang bật (người dùng chưa bấm ngắt), đọc từ `tailscale debug prefs`.
inline bool pcCloudTailscaleSwitchedOn(const QByteArray& prefsJson)
{
    return QJsonDocument::fromJson(prefsJson).object().value("WantRunning") == QJsonValue(true);
}

// Bật lại Tailscale đã tắt bằng đúng máy đã đăng ký, giữ mọi tùy chọn đang có. Không thêm cờ nào, kể cả --timeout: có cờ
// mà không nhắc lại đủ tùy chọn đang đặt (vd --hostname do agent đặt) thì `tailscale up` từ chối và app phải xin khóa mới.
// Chỉ dùng khi đã tắt: đang bật thì lệnh này báo lỗi "can't change --login-server".
inline QStringList pcCloudTailscaleResumeArguments()
{
    return {QStringLiteral("up")};
}

// Máy đã thật sự lên mạng chưa, đọc từ `tailscale status --json`. `tailscale up` có thể báo xong bằng dữ liệu cũ dù máy đã bị
// xóa khỏi Headscale; Self.Online chỉ bật khi Headscale đã nhận máy.
inline bool pcCloudTailscaleOnline(const QByteArray& statusJson)
{
    const auto status = QJsonDocument::fromJson(statusJson).object();
    return status.value("BackendState").toString() == QStringLiteral("Running") &&
           status.value("Self").toObject().value("Online").toBool();
}

inline QStringList pcCloudTailscaleLoginArguments(const QUrl& configuredServer, const QUrl& loginServer,
                                                 const QString& keyFile)
{
    if (!pcCloudTailscaleSameOrigin(configuredServer, loginServer) || keyFile.isEmpty()) {
        return {};
    }
    return {QStringLiteral("login"), QStringLiteral("--login-server=") + configuredServer.toString(),
            QStringLiteral("--auth-key=file:") + keyFile, QStringLiteral("--timeout=45s")};
}

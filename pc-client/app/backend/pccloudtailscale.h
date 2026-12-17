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

inline QStringList pcCloudTailscaleLoginArguments(const QUrl& configuredServer, const QUrl& loginServer,
                                                 const QString& keyFile)
{
    if (!pcCloudTailscaleSameOrigin(configuredServer, loginServer) || keyFile.isEmpty()) {
        return {};
    }
    return {QStringLiteral("login"), QStringLiteral("--login-server=") + configuredServer.toString(),
            QStringLiteral("--auth-key=file:") + keyFile, QStringLiteral("--timeout=45s")};
}

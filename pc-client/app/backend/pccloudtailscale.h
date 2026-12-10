#pragma once

#include <QRegularExpression>
#include <QStringList>
#include <QUrl>

inline QStringList pcCloudTailscaleLoginArguments(const QUrl& server)
{
    if (!server.isValid() || server.scheme() != "https" || server.host().isEmpty() ||
        !server.userInfo().isEmpty() || server.hasQuery() || server.hasFragment() ||
        (!server.path().isEmpty() && server.path() != "/")) {
        return {};
    }
    return {QStringLiteral("login"), QStringLiteral("--login-server=") + server.toString()};
}

inline QUrl pcCloudTailscaleAuthUrl(const QString& output, const QUrl& server)
{
    static const QRegularExpression urlPattern(QStringLiteral(R"(https://[^\s]+)"));
    auto matches = urlPattern.globalMatch(output);
    while (matches.hasNext()) {
        const QUrl url(matches.next().captured(), QUrl::StrictMode);
        if (url.isValid() && url.host() == server.host() && url.port(443) == server.port(443) &&
            url.userInfo().isEmpty() && url.path().startsWith("/register/")) {
            return url;
        }
    }
    return {};
}

#pragma once
#include <QCryptographicHash>
#include <QRandomGenerator>
#include <QUrlQuery>

namespace DiscordLogin {
inline const QUrl callback("http://127.0.0.1:47831/discord/callback");

inline QByteArray nonce()
{
    QByteArray bytes(32, Qt::Uninitialized);
    for (int i = 0; i < bytes.size(); ++i)
        bytes[i] = char(QRandomGenerator::system()->generate());
    return bytes.toBase64(QByteArray::Base64UrlEncoding | QByteArray::OmitTrailingEquals);
}

inline QUrl authorization(const QString& clientId, const QByteArray& state, const QByteArray& verifier)
{
    const QByteArray challenge = QCryptographicHash::hash(verifier, QCryptographicHash::Sha256)
            .toBase64(QByteArray::Base64UrlEncoding | QByteArray::OmitTrailingEquals);
    QUrl url("https://discord.com/oauth2/authorize");
    url.setQuery(QUrlQuery({{"client_id",clientId},{"redirect_uri",callback.toString()},
                            {"response_type","code"},{"scope","identify"},{"state",QString::fromLatin1(state)},
                            {"code_challenge_method","S256"},{"code_challenge",QString::fromLatin1(challenge)}}));
    return url;
}

inline bool matchesCallback(const QUrl& target, const QByteArray& state)
{
    const QUrlQuery query(target);
    return !state.isEmpty() && target.isRelative() && target.authority().isEmpty()
            && target.path() == callback.path()
            && query.allQueryItemValues("state") == QStringList{QString::fromLatin1(state)}
            && (!query.hasQueryItem("iss") || query.queryItemValue("iss") == "https://discord.com");
}
}

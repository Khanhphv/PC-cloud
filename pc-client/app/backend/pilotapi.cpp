#include "pilotapi.h"
#include "discordlogin.h"
#include <QTcpSocket>
#include "pccloudclient.h"
#include "pccloudsecret.h"
#include <QRegularExpression>
#include <QSettings>
#include <QEventLoop>
#include <QJsonDocument>
#include <QJsonObject>
#include <QNetworkReply>
#include <QThreadPool>
#include <QThread>
#include <QTimer>
#include <QUrlQuery>

static QNetworkReply* sendRequest(QNetworkAccessManager& network, const QString& action,
                                  const QString& token, const QString& attempt, const QString& agent = {})
{
    QUrl url(PcCloudClient::serverUrl() + "/api/v1/pilot/session");
    if (url.scheme() != "https" || token.size() != 64)
        return nullptr;
    if (!action.isEmpty())
        url.setPath(url.path() + "/" + action);
    QUrlQuery query;
    if (action.isEmpty())
        query.addQueryItem("catalog", "1");
    if (!attempt.isEmpty())
        query.addQueryItem("attempt", attempt);
    if (!agent.isEmpty())
        query.addQueryItem("agent", agent);
    url.setQuery(query);
    QNetworkRequest req(url);
    req.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::ManualRedirectPolicy);
    req.setRawHeader("Authorization", "Bearer " + token.toLatin1());
    req.setTransferTimeout(5000);
    return action.isEmpty() ? network.get(req) : network.post(req, QByteArray());
}

void PilotApi::request(QString action, QString token, QString attempt, QString agent)
{
    auto reply = sendRequest(*network, action, token, attempt, agent);
    if (!reply) {
        emit completed(action, {}, 401);
        return;
    }
    connect(reply, &QNetworkReply::finished, this, [this, reply, action] {
        auto state = QJsonDocument::fromJson(reply->readAll()).object().toVariantMap();
        emit completed(action, state, reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt());
        reply->deleteLater();
    });
}

void PilotApi::submitFrame(QString token, QString attempt, std::shared_ptr<std::atomic<qint64>> result)
{
    QThreadPool::globalInstance()->start([token, attempt, result] {
        QNetworkAccessManager manager;
        // Retry the same attempt if the server committed but its response was lost.
        for (int retry = 0; retry < 25; ++retry) {
            auto reply = sendRequest(manager, "frame", token, attempt);
            if (!reply)
                break;
            QEventLoop loop;
            QObject::connect(reply, &QNetworkReply::finished, &loop, &QEventLoop::quit);
            QTimer::singleShot(5000, reply, &QNetworkReply::abort);
            if (!reply->isFinished())
                loop.exec();
            const int status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
            const auto state = QJsonDocument::fromJson(reply->readAll()).object();
            if (status == 200 && state["attempt"].toString() == attempt && state["deadline"].toDouble() > 0) {
                result->store(static_cast<qint64>(state["deadline"].toDouble()));
                return;
            }
            if (status == 200 && state["status"].toString() == "committing") {
                QThread::msleep(500);
                continue;
            }
            if (status >= 400 && status < 500)
                break;
        }
        result->store(-1);
    });
}


static const char* loginKey = "pccloud/pilotLogin";

QString PilotApi::savedLogin() const
{
    QSettings settings;
    const auto token = QString::fromLatin1(PcCloudSecret::unprotect(QByteArray::fromBase64(settings.value(loginKey).toByteArray())));
    static const QRegularExpression hex("^[0-9a-f]{64}$");
    return hex.match(token).hasMatch() ? token : QString();
}

void PilotApi::rememberLogin(QString token)
{
    QSettings settings;
    const auto sealed = PcCloudSecret::protect(token.toLatin1());
    if (token.size() == 64 && !sealed.isEmpty())
        settings.setValue(loginKey, sealed.toBase64());
}

void PilotApi::forgetLogin()
{
    QSettings settings;
    settings.remove(loginKey);
}

void PilotApi::logout(QString token)
{
    forgetLogin();
    QNetworkRequest req(QUrl(PcCloudClient::serverUrl() + "/api/v1/pilot/logout"));
    if (req.url().scheme() != "https" || token.size() != 64)
        return;
    req.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::ManualRedirectPolicy);
    req.setRawHeader("Authorization", "Bearer " + token.toLatin1());
    req.setTransferTimeout(5000);
    auto reply = network->post(req, QByteArray());
    connect(reply, &QNetworkReply::finished, reply, &QNetworkReply::deleteLater);
}

PilotApi::PilotApi(QObject* parent, QNetworkAccessManager* manager)
    : QObject(parent), network(manager ? manager : new QNetworkAccessManager(this))
{
    loginTimeout.setSingleShot(true);
    connect(&loginTimeout, &QTimer::timeout, this, &PilotApi::cancelDiscord);
    connect(&listener, &QTcpServer::newConnection, this, &PilotApi::acceptCallback);
}

static QNetworkRequest discordRequest()
{
    QNetworkRequest request(QUrl(PcCloudClient::serverUrl() + "/api/v1/pilot/discord"));
    request.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::ManualRedirectPolicy);
    request.setTransferTimeout(15000);
    return request;
}

void PilotApi::loginDiscord()
{
    if (loginTimeout.isActive())
        return;
    auto req = discordRequest();
    if (req.url().scheme() != "https" ||
        !listener.listen(QHostAddress::LocalHost, DiscordLogin::callback.port())) {
        finishLogin({}, tr("Không mở được địa chỉ nhận đăng nhập Discord."));
        return;
    }
    loginTimeout.start(180000);
    loginReply = network->get(req);
    connect(loginReply, &QNetworkReply::finished, this, [this] {
        const auto config = QJsonDocument::fromJson(loginReply->readAll()).object();
        const bool ok = loginReply->error() == QNetworkReply::NoError &&
                config["redirect_uri"].toString() == DiscordLogin::callback.toString() &&
                !config["client_id"].toString().isEmpty();
        loginReply->deleteLater();
        loginReply = nullptr;
        if (!ok) {
            finishLogin({}, tr("Server chưa sẵn sàng cho đăng nhập Discord."));
            return;
        }
        verifier = DiscordLogin::nonce();
        loginState = DiscordLogin::nonce();
        emit browserRequested(DiscordLogin::authorization(config["client_id"].toString(), loginState, verifier));
    });
}

void PilotApi::cancelDiscord()
{
    finishLogin({}, tr("Đăng nhập đã hủy hoặc hết thời gian chờ."));
}

void PilotApi::finishLogin(const QString& token, const QString& error)
{
    loginTimeout.stop();
    listener.close();
    loginState.clear();
    verifier.clear();
    if (loginReply) {
        loginReply->disconnect(this);
        loginReply->abort();
        loginReply->deleteLater();
        loginReply = nullptr;
    }
    emit discordFinished(token, error);
}

// Trang trình duyệt thấy sau khi đăng nhập Discord: tiếng Việt, nền tối giống app.
static QByteArray loginDonePage()
{
    return QStringLiteral(
        "<!doctype html><html lang=\"vi\"><meta charset=\"utf-8\"><title>PC Cloud</title>"
        "<body style=\"background:#202020;color:#fff;font-family:Segoe UI,sans-serif;text-align:center;padding-top:15vh\">"
        "<h1>Đã đăng nhập PC Cloud</h1><p>Bạn có thể đóng tab này và quay lại app PC Cloud.</p>"
        "<script>setTimeout(function(){window.close()},1500)</script></body></html>").toUtf8();
}

void PilotApi::acceptCallback()
{
    while (auto socket = listener.nextPendingConnection()) {
        socket->setReadBufferSize(8192);
        QTimer::singleShot(5000, socket, &QTcpSocket::deleteLater);
        connect(socket, &QTcpSocket::readyRead, this, [this, socket] {
            if (!socket->canReadLine())
                return;
            const auto parts = socket->readLine(8192).trimmed().split(' ');
            const QUrl target = QUrl::fromEncoded(parts.value(1));
            const bool valid = parts.size() == 3 && parts.first() == "GET" &&
                    DiscordLogin::matchesCallback(target, loginState);
            socket->disconnect(this);
            socket->write(valid ? QByteArray("HTTP/1.0 200 OK\r\nCache-Control: no-store\r\nContent-Type: text/html; charset=utf-8\r\n\r\n") + loginDonePage()
                                : QByteArray("HTTP/1.0 400 Bad Request\r\n\r\n"));
            socket->disconnectFromHost();
            if (!valid)
                return;
            listener.close();
            loginState.clear();
            const QUrlQuery query(target);
            const auto code = query.queryItemValue("code", QUrl::FullyDecoded);
            if (query.hasQueryItem("error") || code.isEmpty()) {
                cancelDiscord();
                return;
            }
            auto req = discordRequest();
            req.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");
            const QJsonObject body{{"code",code},{"verifier",QString::fromLatin1(verifier)}};
            loginReply = network->post(req, QJsonDocument(body).toJson(QJsonDocument::Compact));
            connect(loginReply, &QNetworkReply::finished, this, [this] {
                const int status = loginReply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
                const auto token = QJsonDocument::fromJson(loginReply->readAll()).object()["token"].toString();
                loginReply->deleteLater();
                loginReply = nullptr;
                if (status == 200 && token.size() == 64)
                    finishLogin(token, {});
                else
                    finishLogin({}, status == 403 ? tr("Tài khoản Discord chưa được mời thuê PC.") :
                                                   tr("Đăng nhập Discord thất bại. Hãy thử lại."));
            });
        });
    }
}

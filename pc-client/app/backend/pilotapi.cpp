#include "pilotapi.h"
#include "discordlogin.h"
#include <QTcpSocket>
#include "pccloudclient.h"
#include "pccloudsecret.h"
#include "termscache.h"
#include <QRegularExpression>
#include <QSettings>
#include <QDateTime>
#include <QEventLoop>
#include <QJsonDocument>
#include <QJsonObject>
#include <QNetworkReply>
#include <QThreadPool>
#include <QThread>
#include <QTimer>
#include <QUrlQuery>

// Yêu cầu có token tới /api/v1/<path>. nullptr: chưa đăng nhập hoặc server không phải HTTPS.
static QNetworkReply* authorized(QNetworkAccessManager& network, QNetworkAccessManager::Operation operation,
                                 const QString& path, const QString& token, const QUrlQuery& query = {},
                                 int timeoutMs = 5000)
{
    QUrl url(PcCloudClient::serverUrl() + "/api/v1/" + path);
    if (url.scheme() != "https" || token.size() != 64)
        return nullptr;
    if (!query.isEmpty())
        url.setQuery(query);
    QNetworkRequest req(url);
    req.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::ManualRedirectPolicy);
    req.setRawHeader("Authorization", "Bearer " + token.toLatin1());
    // Lỗi có mã thì server trả câu tiếng Việt cho khách đọc, mã ở header X-PC-Error.
    req.setRawHeader("X-PC-Lang", "vi");
    req.setTransferTimeout(timeoutMs);
    return operation == QNetworkAccessManager::GetOperation ? network.get(req) : network.post(req, QByteArray());
}

static QNetworkReply* sendRequest(QNetworkAccessManager& network, const QString& action, const QString& token,
                                  const QList<QPair<QString, QString>>& items)
{
    QUrlQuery query;
    if (action.isEmpty())
        query.addQueryItem("catalog", "1");
    for (const auto& item : items) {
        if (!item.second.isEmpty())
            query.addQueryItem(item.first, item.second);
    }
    return action.isEmpty() ? authorized(network, QNetworkAccessManager::GetOperation, "pilot/session", token, query)
                            : authorized(network, QNetworkAccessManager::PostOperation, "pilot/session/" + action, token, query);
}

static int httpStatus(const QNetworkReply* reply)
{
    return reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
}

// Đọc trạng thái phiên, đổi hạn từ giờ server sang giờ máy này: đồng hồ khách lệch thì đếm ngược và lúc
// tự ngắt stream vẫn đúng. Lệch dưới 5 giây có thể chỉ là độ trễ mạng nên giữ nguyên.
static QJsonObject parseSession(const QByteArray& body)
{
    auto state = QJsonDocument::fromJson(body).object();
    const auto server = static_cast<qint64>(state["now"].toDouble());
    const auto deadline = static_cast<qint64>(state["deadline"].toDouble());
    const qint64 skew = server > 0 ? QDateTime::currentMSecsSinceEpoch() - server : 0;
    if (deadline > 0 && qAbs(skew) >= 5000)
        state["deadline"] = static_cast<double>(deadline + skew);
    return state;
}

void PilotApi::request(QString action, QString token, QString attempt, QString agent, int minutes, double price)
{
    account = token;
    // Có minutes là thuê trả tiền; price là giá đang hiện cho khách, server từ chối nếu đã đổi.
    const bool paid = action == "reserve" && minutes > 0;
    auto reply = sendRequest(*network, action, token, {
        {"attempt", attempt}, {"agent", agent},
        {"minutes", paid ? QString::number(minutes) : QString()},
        {"price", paid ? QString::number(price, 'f', 0) : QString()},
    });
    if (!reply) {
        emit completed(action, {}, 401);
        return;
    }
    connect(reply, &QNetworkReply::finished, this, [this, reply, action] {
        const int status = httpStatus(reply);
        const auto body = reply->readAll();
        auto state = parseSession(body).toVariantMap();
        // Lỗi trả chữ thường kèm mã (server cũ không có mã): giao diện dựa vào đó để nói đúng lý do.
        if (status >= 400)
            state = {{"error", QString::fromUtf8(body).trimmed()}, {"code", QString::fromLatin1(reply->rawHeader("X-PC-Error"))}};
        emit completed(action, state, status);
        reply->deleteLater();
    });
}

// Chờ trả lời trên luồng nền. Trả mã HTTP, 0 nếu không tới được server.
static int waitForReply(QNetworkReply* reply)
{
    QEventLoop loop;
    QObject::connect(reply, &QNetworkReply::finished, &loop, &QEventLoop::quit);
    QTimer::singleShot(5000, reply, &QNetworkReply::abort);
    if (!reply->isFinished())
        loop.exec();
    return httpStatus(reply);
}

void PilotApi::submitFrame(QString token, QString attempt, std::shared_ptr<std::atomic<qint64>> result)
{
    QThreadPool::globalInstance()->start([token, attempt, result] {
        QNetworkAccessManager manager;
        // Retry the same attempt if the server committed but its response was lost.
        for (int retry = 0; retry < 25; ++retry) {
            std::unique_ptr<QNetworkReply> reply(sendRequest(manager, "frame", token, {{"attempt", attempt}}));
            if (!reply)
                break;
            const int status = waitForReply(reply.get());
            const auto state = parseSession(reply->readAll());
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

void PilotApi::startHeartbeat(PilotHeartbeat& heartbeat, QString token, QString attempt)
{
    heartbeat.start([token, attempt]() -> PilotHeartbeat::Send {
        auto manager = std::make_shared<QNetworkAccessManager>();
        return [manager, token, attempt] {
            std::unique_ptr<QNetworkReply> reply(sendRequest(*manager, "alive", token, {{"attempt", attempt}, {"state", "streaming"}}));
            return reply ? waitForReply(reply.get()) : 401;
        };
    });
}

void PilotApi::hold(QString token, QString attempt)
{
    auto reply = sendRequest(*network, "alive", token, {{"attempt", attempt}, {"state", "holding"}});
    if (!reply) {
        emit held(attempt, 401);
        return;
    }
    connect(reply, &QNetworkReply::finished, this, [this, reply, attempt] {
        emit held(attempt, httpStatus(reply));
        reply->deleteLater();
    });
}

void PilotApi::loadReceipt(QString token, QString attempt)
{
    QUrlQuery query;
    query.addQueryItem("attempt", attempt);
    auto reply = authorized(*network, QNetworkAccessManager::GetOperation, "pilot/session", token, query);
    if (!reply) {
        emit receiptLoaded(attempt, {}, 401);
        return;
    }
    connect(reply, &QNetworkReply::finished, this, [this, reply, attempt] {
        // Không gửi mã lần kết nối trong trả lời tức là server đang nói về phiên khác.
        const auto state = QJsonDocument::fromJson(reply->readAll()).object();
        const bool same = state["attempt"].toString() == attempt;
        emit receiptLoaded(attempt, same ? state["rental"].toObject().toVariantMap() : QVariantMap(), httpStatus(reply));
        reply->deleteLater();
    });
}

void PilotApi::loadWallet(QString token)
{
    auto reply = authorized(*network, QNetworkAccessManager::GetOperation, "pilot/wallet", token);
    account = token;
    if (!reply)
        return;
    connect(reply, &QNetworkReply::finished, this, [this, reply, token] {
        const auto wallet = QJsonDocument::fromJson(reply->readAll()).object();
        if (httpStatus(reply) == 200 && wallet.contains("available") && token == account)
            emit walletLoaded(wallet.toVariantMap());
        reply->deleteLater();
    });
}

void PilotApi::loadTopup(QString token)
{
    auto reply = authorized(*network, QNetworkAccessManager::GetOperation, "payments/topup", token);
    account = token;
    if (!reply) {
        emit topupLoaded({}, 401);
        return;
    }
    connect(reply, &QNetworkReply::finished, this, [this, reply, token] {
        if (token == account)
            emit topupLoaded(QJsonDocument::fromJson(reply->readAll()).object().toVariantMap(), httpStatus(reply));
        reply->deleteLater();
    });
}

// Ảnh QR cần token nên QML không tự tải được: đưa ảnh sang dạng data URL.
void PilotApi::loadTopupQr(QString token, double amount)
{
    QUrlQuery query;
    query.addQueryItem("amount", QString::number(amount, 'f', 0));
    auto reply = authorized(*network, QNetworkAccessManager::GetOperation, "payments/topup/qr", token, query,
                            12000); // server lấy ảnh từ dịch vụ ngoài, tối đa 8 giây
    account = token;
    if (!reply) {
        emit topupQrLoaded(amount, {});
        return;
    }
    connect(reply, &QNetworkReply::finished, this, [this, reply, amount, token] {
        const auto image = reply->readAll();
        const bool ok = httpStatus(reply) == 200 && image.startsWith("\x89PNG");
        if (token == account)
            emit topupQrLoaded(amount, ok ? "data:image/png;base64," + QString::fromLatin1(image.toBase64()) : QString());
        reply->deleteLater();
    });
}

// Điều khoản sử dụng: server phát cùng nội dung cho web (/terms) và app. Không cần token, không cần HTTPS
// (chỉ là văn bản công khai); QML so `version` với bản đã đồng ý để bắt đồng ý lại khi điều khoản đổi.
void PilotApi::loadTerms()
{
    QNetworkRequest req(QUrl(PcCloudClient::serverUrl() + "/api/public/terms"));
    req.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::ManualRedirectPolicy);
    req.setTransferTimeout(8000);
    auto reply = network->get(req);
    connect(reply, &QNetworkReply::finished, this, [this, reply] {
        const auto terms = QJsonDocument::fromJson(reply->readAll()).object();
        const int status = httpStatus(reply);
        const bool ok = status == 200 && terms["version"].isString() && !terms["version"].toString().isEmpty() &&
                terms["markdown"].isString() && !terms["markdown"].toString().isEmpty();
        if (ok)
            TermsCache::save(PcCloudClient::serverUrl(), terms);
        emit termsLoaded(ok ? terms.toVariantMap() : QVariantMap(), ok ? 200 : status == 200 ? 0 : status);
        reply->deleteLater();
    });
}

QVariantMap PilotApi::cachedTerms() const
{
    return TermsCache::load(PcCloudClient::serverUrl(), QDateTime::currentMSecsSinceEpoch());
}

static const char* termsKey = "pccloud/termsAccepted";

QString PilotApi::acceptedTerms() const
{
    return QSettings().value(termsKey).toString();
}

void PilotApi::rememberTerms(QString version)
{
    if (!version.isEmpty())
        QSettings().setValue(termsKey, version);
}

static const char* pendingEndKey = "pccloud/pilotPendingEnds";

QStringList PilotApi::pendingEnds() const
{
    return QSettings().value(pendingEndKey).toStringList();
}

void PilotApi::addPendingEnd(QString attempt)
{
    auto list = pendingEnds();
    if (attempt.isEmpty() || list.contains(attempt))
        return;
    list.append(attempt);
    // Phiên quá cũ thì server đã tự kết thúc từ lâu.
    while (list.size() > 20)
        list.removeFirst();
    QSettings().setValue(pendingEndKey, list);
}

void PilotApi::removePendingEnd(QString attempt)
{
    auto list = pendingEnds();
    if (!list.removeAll(attempt))
        return;
    QSettings settings;
    if (list.isEmpty())
        settings.remove(pendingEndKey);
    else
        settings.setValue(pendingEndKey, list);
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
    account.clear();
    QSettings settings;
    settings.remove(loginKey);
}

void PilotApi::logout(QString token, QString unsentEnd)
{
    forgetLogin();
    auto reply = unsentEnd.isEmpty() ? nullptr : sendRequest(*network, "end", token, {{"attempt", unsentEnd}});
    if (!reply) {
        revokeLogin(token);
        return;
    }
    connect(reply, &QNetworkReply::finished, this, [this, reply, token, unsentEnd] {
        const int status = httpStatus(reply);
        // Chưa tới được server thì giữ lại, tài khoản này đăng nhập lại sẽ gửi tiếp.
        if (status == 200 || status == 409 || status == 410)
            removePendingEnd(unsentEnd);
        revokeLogin(token);
        reply->deleteLater();
    });
}

void PilotApi::revokeLogin(const QString& token)
{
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

// Trang trình duyệt thấy sau khi đăng nhập Discord: tiếng Việt, màu giống web.
static QByteArray loginDonePage()
{
    return QStringLiteral(
        "<!doctype html><html lang=\"vi\"><meta charset=\"utf-8\"><title>PC Cloud</title>"
        "<body style=\"background:#f3f1ec;color:#16150f;font-family:Segoe UI,sans-serif;text-align:center;padding-top:15vh\">"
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

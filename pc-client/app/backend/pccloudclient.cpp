#include "pccloudclient.h"
#include "autoupdatechecker.h"
#include "pccloudendpoint.h"

#include <QEventLoop>

#include <QNetworkReply>
#include <QJsonDocument>
#include <QJsonArray>
#include <QJsonObject>
#include <QUrl>
#include <QSharedPointer>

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
        return tr("Không kiểm tra được trạng thái kết nối PC Cloud. Hãy thử lại.");
    }
    return {};
}

PcCloudClient::PcCloudClient(QObject* parent)
    : QObject(parent)
{
    m_Nam = new QNetworkAccessManager(this);
}

void PcCloudClient::refreshHosts()
{
    // Tránh poll chồng nhau nếu pc-server trả lời chậm hơn chu kỳ timer.
    if (m_RefreshInFlight) {
        return;
    }
    m_RefreshInFlight = true;

    auto request = cloudRequest(serverUrl() + "/api/public/hosts");
    QNetworkReply* reply = m_Nam->get(request);

    connect(reply, &QNetworkReply::finished, this, [this, reply]() {
        reply->deleteLater();

        if (reply->error() != QNetworkReply::NoError) {
            qWarning() << "pc-cloud: lỗi gọi /api/public/hosts:" << reply->errorString();
            m_RefreshInFlight = false;
            return;
        }

        QJsonDocument doc = QJsonDocument::fromJson(reply->readAll());
        if (!doc.isArray()) {
            qWarning() << "pc-cloud: /api/public/hosts trả dữ liệu không hợp lệ";
            m_RefreshInFlight = false;
            return;
        }

        QJsonArray array = doc.array();

        // Mỗi host online cần thêm 1 round-trip /connect để biết address/port.
        // Dùng QSharedPointer để đếm số request còn chờ, vì các callback finished()
        // hoàn thành không theo thứ tự.
        auto pending = QSharedPointer<int>::create(0);
        auto results = QSharedPointer<QVector<PcCloudHost>>::create();

        for (const QJsonValue& v : std::as_const(array)) {
            QJsonObject obj = v.toObject();
            if (!obj.value("online").toBool()) {
                continue;
            }

            QString agentId = obj.value("agent_id").toString();
            QString hostname = obj.value("hostname").toString();
            if (agentId.isEmpty()) {
                continue;
            }

            (*pending)++;

            auto connReq = cloudRequest(encodedAgentPath(agentId, "/connect"));
            QNetworkReply* connReply = m_Nam->get(connReq);

            connect(connReply, &QNetworkReply::finished, this,
                    [this, connReply, agentId, hostname, pending, results]() {
                connReply->deleteLater();

                if (connReply->error() == QNetworkReply::NoError) {
                    QJsonObject connObj = QJsonDocument::fromJson(connReply->readAll()).object();
                    QString address = connObj.value("address").toString();
                    const quint16 port = parsePcCloudPort(connObj.value("port"));

                    if (!address.isEmpty() && port != 0) {
                        PcCloudHost host;
                        host.agentId = agentId;
                        host.hostname = hostname;
                        host.address = address;
                        host.port = port;
                        results->append(host);
                    }
                }
                else {
                    // Host chưa có đường vào (mode=none) hoặc lỗi mạng — không fatal, bỏ qua.
                    qWarning() << "pc-cloud: /connect lỗi cho" << agentId << ":" << connReply->errorString();
                }

                if (--(*pending) == 0) {
                    m_RefreshInFlight = false;
                    emit hostsReady(*results);
                }
            });
        }

        if (*pending == 0) {
            m_RefreshInFlight = false;
            emit hostsReady(QVector<PcCloudHost>());
        }
    });
}

void PcCloudClient::pairHost(const QString& agentId, const QString& pin, const QString& name)
{
    auto request = cloudRequest(encodedAgentPath(agentId, "/pair"));
    request.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");
    request.setTransferTimeout(5000);

    QJsonObject body;
    body["pin"] = pin;
    body["name"] = name;

    QNetworkReply* reply = m_Nam->post(request, QJsonDocument(body).toJson());

    connect(reply, &QNetworkReply::finished, this, [this, reply, agentId]() {
        reply->deleteLater();

        if (reply->error() != QNetworkReply::NoError) {
            emit pairRelayed(agentId, false, reply->errorString());
            return;
        }

        emit pairRelayed(agentId, true, QString());
    });
}

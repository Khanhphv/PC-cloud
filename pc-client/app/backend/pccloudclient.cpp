#include "pccloudclient.h"

#include <QNetworkReply>
#include <QJsonDocument>
#include <QJsonArray>
#include <QJsonObject>
#include <QUrl>
#include <QSharedPointer>

// Chưa có UI cấu hình server ở patch này — sửa hằng số này khi đổi server.
static const QString k_PcCloudBaseUrl = QStringLiteral("http://server.pc-cloud.vsharp.net:8080");

// pc-server sinh agent_id, nhưng vẫn percent-encode trước khi ghép vào URL cho chắc.
static QString encodedAgentPath(const QString& agentId, const QString& suffix)
{
    return k_PcCloudBaseUrl + "/api/public/hosts/" + QString::fromUtf8(QUrl::toPercentEncoding(agentId)) + suffix;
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

    QNetworkRequest request(QUrl(k_PcCloudBaseUrl + "/api/public/hosts"));
    request.setTransferTimeout(5000);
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

            QNetworkRequest connReq(QUrl(encodedAgentPath(agentId, "/connect")));
            connReq.setTransferTimeout(5000);
            QNetworkReply* connReply = m_Nam->get(connReq);

            connect(connReply, &QNetworkReply::finished, this,
                    [this, connReply, agentId, hostname, pending, results]() {
                connReply->deleteLater();

                if (connReply->error() == QNetworkReply::NoError) {
                    QJsonObject connObj = QJsonDocument::fromJson(connReply->readAll()).object();
                    QString address = connObj.value("address").toString();
                    int port = connObj.value("port").toInt();

                    if (!address.isEmpty() && port > 0) {
                        PcCloudHost host;
                        host.agentId = agentId;
                        host.hostname = hostname;
                        host.address = address;
                        host.port = static_cast<quint16>(port);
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
    QNetworkRequest request(QUrl(encodedAgentPath(agentId, "/pair")));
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

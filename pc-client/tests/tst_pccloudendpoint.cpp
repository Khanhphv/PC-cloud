#include "pccloudendpoint.h"
#include "pccloudtailscale.h"

#include <QtTest>
#include <QTemporaryDir>
#include "pccloudidentity.h"

#include "pccloudclient.h"
#include "autoupdatechecker.h"
#include <QNetworkReply>
#include <QTimer>

QString AutoUpdateChecker::version() { return QStringLiteral("1.0.0"); }

class MockReply : public QNetworkReply
{
public:
    MockReply(const QNetworkRequest& req, QObject* parent, int status, QByteArray data) : QNetworkReply(parent), m_Data(std::move(data))
    {
        setRequest(req);
        setUrl(req.url());
        open(QIODevice::ReadOnly);
        QTimer::singleShot(0, this, [this, status]() {
            setAttribute(QNetworkRequest::HttpStatusCodeAttribute, status);
            if (status == 0) setError(QNetworkReply::RemoteHostClosedError, "connection lost");
            setFinished(true);
            emit finished();
        });
    }
    void abort() override {}
    qint64 bytesAvailable() const override { return m_Data.size() + QNetworkReply::bytesAvailable(); }
    qint64 readData(char* dest, qint64 max) override
    {
        const auto size = std::min<qint64>(max, m_Data.size());
        if (!size) return -1;
        memcpy(dest, m_Data.constData(), size);
        m_Data.remove(0, size);
        return size;
    }
private:
    QByteArray m_Data;
};

class MockNetwork : public QNetworkAccessManager
{
public:
    QList<QByteArray> bodies, tokens;
    QList<QUrl> urls;
    QList<Operation> operations;
    QHash<QString, QPair<int, QByteArray>> responses;
protected:
    QNetworkReply* createRequest(Operation operation, const QNetworkRequest& request, QIODevice* body) override
    {
        operations.append(operation);
        bodies.append(body ? body->readAll() : QByteArray());
        tokens.append(request.rawHeader("Authorization"));
        urls.append(request.url());
        const auto response = responses.value(request.url().path());
        return new MockReply(request, this, response.first, response.second);
    }
};

class TestPcCloudEndpoint : public QObject
{
    Q_OBJECT

private slots:
    void headscaleLoginRequiresKeyForConfiguredOrigin();
    void headscaleReusesOnlySignedInProfileForConfiguredOrigin();
    void headscaleKeyRequest();

    void lostEnrollmentResponse()
    {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        QCoreApplication::setOrganizationName("PcCloudTests");
        QSettings::setDefaultFormat(QSettings::IniFormat);
        QSettings::setPath(QSettings::IniFormat, QSettings::UserScope, dir.path());
        MockNetwork network;
        {
            PcCloudClient client(nullptr, &network);
            client.refreshHosts();
            client.refreshHosts();
            QCOMPARE(network.urls.size(), 1);
            QCoreApplication::processEvents();
            client.refreshHosts();
        }
        PcCloudClient restarted(nullptr, &network);
        restarted.refreshHosts();
        QCOMPARE(network.urls.size(), 3);
        for (qsizetype i = 0; i < network.urls.size(); ++i) {
            QCOMPARE(network.urls[i].scheme(), QString("https"));
            QCOMPARE(network.urls[i].path(), QString("/api/v1/clients/enroll"));
            QCOMPARE(network.bodies[i], network.bodies.first());
            QCOMPARE(network.tokens[i], network.tokens.first());
            QCOMPARE(network.tokens[i].size(), 71);
        }
    }

    void catalogAvailability()
    {
        QTemporaryDir dir;
        QCoreApplication::setOrganizationName("PcCloudTests");
        QSettings::setDefaultFormat(QSettings::IniFormat);
        QSettings::setPath(QSettings::IniFormat, QSettings::UserScope, dir.path());
        MockNetwork network;
        network.responses.insert("/api/v1/clients/enroll", {204, {}});
        network.responses.insert("/api/v1/hosts", {200,
            R"([{"online":false,"ready":false},{"online":true,"ready":false},{"online":true,"ready":true,"connect_mode":"tailscale"}])"});
        PcCloudClient client(nullptr, &network);
        QSignalSpy catalog(&client, &PcCloudClient::catalogReady);
        client.refreshHosts();
        QTRY_COMPARE(catalog.size(), 1);
        const auto hosts = catalog.first().first().toList();
        QCOMPARE(hosts.size(), 3);
        const auto log = client.property("activityLog").toStringList().join('\n');
        QVERIFY(log.contains("POST /api/v1/clients/enroll"));
        QVERIFY(log.contains("GET /api/v1/hosts"));
        QVERIFY(log.contains("2 online"));
        QVERIFY(log.contains("1 offline"));
        QVERIFY(!log.contains(network.tokens.first()));
        QCOMPARE(hosts[0].toMap().value("availability").toString(), QString("offline"));
        QCOMPARE(hosts[1].toMap().value("availability").toString(), QString("pending"));
        QCOMPARE(hosts[2].toMap().value("availability").toString(), QString("ready"));
        QCOMPARE(hosts[2].toMap().value("connect_mode").toString(), QString("tailscale"));
    }

    void catalogAndCancellation()
    {
        QTemporaryDir dir;
        QSettings::setDefaultFormat(QSettings::IniFormat);
        QSettings::setPath(QSettings::IniFormat, QSettings::UserScope, dir.path());
        QCoreApplication::setOrganizationName("PcCloudTests");
        MockNetwork network;
        const QByteArray hosts = R"([{"agent_id":"a","uuid":"u","address":"10.0.0.1","port":47989,"ready":true}])";
        network.responses.insert("/api/v1/clients/enroll", {204, {}});
        network.responses.insert("/api/v1/hosts", {200, hosts});
        network.responses.insert("/api/v1/hosts/resolve", {200, hosts});
        PcCloudClient client(nullptr, &network);
        QSignalSpy catalog(&client, &PcCloudClient::hostsReady);
        QSignalSpy resolved(&client, &PcCloudClient::hostResolved);
        QSignalSpy failed(&client, &PcCloudClient::resolveFailed);
        client.refreshHosts();
        QTRY_COMPARE(catalog.size(), 1);
        QVERIFY(client.ready("a","u","10.0.0.1",47989));
        QVERIFY(!client.ready("a","old","10.0.0.1",47989));
        QVERIFY(!client.ready("a","u","10.0.0.2",47989));
        client.resolveHost("10.0.0.1", 47989);
        client.cancelResolve();
        QCoreApplication::processEvents();
        QCOMPARE(resolved.size(), 0);
        client.resolveHost("10.0.0.1", 47989);
        QTRY_COMPARE(resolved.size(), 1);
        network.responses.insert("/api/v1/hosts/resolve", {200, "[{},{}]"});
        client.resolveHost("10.0.0.1", -1);
        QTRY_COMPARE(failed.size(), 1);
        QCOMPARE(resolved.size(), 1);
    }

    void identitySurvivesRetryAndRestart()
    {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        const QString path = dir.filePath("client.ini");
        QJsonObject original;
        {
            QSettings settings(path, QSettings::IniFormat);
            original = pcCloudIdentity(settings);
            QVERIFY(!QUuid(original.value("client_id").toString()).isNull());
            QCOMPARE(original.value("token").toString().size(), 64);
            QCOMPARE(pcCloudIdentity(settings), original);
        }
        QSettings reopened(path, QSettings::IniFormat);
        QCOMPARE(pcCloudIdentity(reopened), original);
    }

    void port_data()
    {
        QTest::addColumn<QJsonValue>("value");
        QTest::addColumn<quint16>("expected");

        QTest::newRow("lowest") << QJsonValue(1) << quint16(1);
        QTest::newRow("sunshine") << QJsonValue(47989) << quint16(47989);
        QTest::newRow("highest") << QJsonValue(65535) << quint16(65535);
        QTest::newRow("overflow") << QJsonValue(65536) << quint16(0);
        QTest::newRow("negative") << QJsonValue(-1) << quint16(0);
        QTest::newRow("zero") << QJsonValue(0) << quint16(0);
        QTest::newRow("fractional") << QJsonValue(47989.5) << quint16(0);
        QTest::newRow("string") << QJsonValue(QStringLiteral("47989")) << quint16(0);
        QTest::newRow("missing") << QJsonValue(QJsonValue::Undefined) << quint16(0);
    }

    void port()
    {
        QFETCH(QJsonValue, value);
        QFETCH(quint16, expected);
        QCOMPARE(parsePcCloudPort(value), expected);
    }
};

void TestPcCloudEndpoint::headscaleLoginRequiresKeyForConfiguredOrigin()
{
    const QUrl server("https://headscale.example:8443");
    const QStringList expected{"login", "--login-server=https://headscale.example:8443",
                               "--auth-key=file:C:/path with spaces/key.txt", "--timeout=45s"};
    QCOMPARE(pcCloudTailscaleLoginArguments(server, server, "C:/path with spaces/key.txt"), expected);
    QVERIFY(pcCloudTailscaleLoginArguments(server, QUrl("http://headscale.example:8443"), "key").isEmpty());
    QVERIFY(pcCloudTailscaleLoginArguments(server, QUrl("https://headscale.example"), "key").isEmpty());
    QVERIFY(pcCloudTailscaleLoginArguments(server, QUrl("https://headscale.example:8443/other"), "key").isEmpty());
    QVERIFY(pcCloudTailscaleLoginArguments(server, QUrl("https://headscale.example:8443/?key=x"), "key").isEmpty());
    QVERIFY(pcCloudTailscaleLoginArguments(server, server, QString()).isEmpty());
}

void TestPcCloudEndpoint::headscaleReusesOnlySignedInProfileForConfiguredOrigin()
{
    const QUrl server("https://headscale.example:8443");
    const QByteArray signedIn = R"({"ControlURL":"https://headscale.example:8443/","LoggedOut":false})";
    const QByteArray signedOut = R"({"ControlURL":"https://headscale.example:8443","LoggedOut":true})";
    const QByteArray personal = R"({"ControlURL":"https://controlplane.tailscale.com","LoggedOut":false})";
    QVERIFY(pcCloudTailscaleProfileMatches(signedIn, server));
    QVERIFY(!pcCloudTailscaleProfileMatches(signedOut, server));
    QVERIFY(!pcCloudTailscaleProfileMatches(personal, server));
    QVERIFY(!pcCloudTailscaleProfileMatches("invalid JSON", server));
}

void TestPcCloudEndpoint::headscaleKeyRequest()
{
    QTemporaryDir dir;
    QVERIFY(dir.isValid());
    QCoreApplication::setOrganizationName("PcCloudTests");
    QSettings::setDefaultFormat(QSettings::IniFormat);
    QSettings::setPath(QSettings::IniFormat, QSettings::UserScope, dir.path());

    MockNetwork network;
    PcCloudClient client(nullptr, &network);
    QSignalSpy finished(&client, &PcCloudClient::tailscaleSetupFinished);
    const QString url = "/api/v1/hosts/host%2Fid/headscale-key";
    const QString mockPath = "/api/v1/hosts/host/id/headscale-key";
    const auto invalidExecutable = dir.filePath("missing-tailscale");

    network.responses.insert(mockPath, {401, {}});
    client.requestHeadscaleKey("host/id", invalidExecutable);
    QTRY_COMPARE(finished.size(), 1);
    QVERIFY(!finished.takeFirst().at(1).toString().isEmpty());
    QCOMPARE(network.operations.first(), QNetworkAccessManager::PostOperation);
    QCOMPARE(network.urls.first().path(QUrl::FullyEncoded), url);
    QCOMPARE(network.urls.first().scheme(), QString("https"));
    QCOMPARE(network.tokens.first().size(), 71);
    QVERIFY(network.tokens.first().startsWith("Bearer "));

    network.responses.insert(mockPath, {200, R"({"login_server":"https://other.example","auth_key":"wrong-origin-key"})"});
    client.requestHeadscaleKey("host/id", invalidExecutable);
    QTRY_COMPARE(finished.size(), 1);
    QVERIFY(finished.takeFirst().at(1).toString().contains("Headscale"));

    network.responses.insert(mockPath, {200, R"({"login_server":"https://headscale.example.test:8443","auth_key":"test-single-use-key"})"});
    client.requestHeadscaleKey("host/id", invalidExecutable);
    QTRY_COMPARE(finished.size(), 1);
    QVERIFY(finished.takeFirst().at(1).toString().contains("Tailscale"));
    const auto log = client.activityLog().join('\n');
    QVERIFY(!log.contains("test-single-use-key"));
    QVERIFY(!log.contains("wrong-origin-key"));
}

QTEST_GUILESS_MAIN(TestPcCloudEndpoint)
#include "tst_pccloudendpoint.moc"

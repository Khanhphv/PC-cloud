// IT mạng: PcCloudClient và ComputerManager thật, tailscale/tailscaled/Headscale thật (start.sh dựng sẵn).
#include "computermanager.h"
#include "nvcomputer.h"
#include "pccloudclient.h"
#include "settings/streamingpreferences.h"

#include <QGuiApplication>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QProcess>
#include <QStandardPaths>
#include <QtTest>

static const QString kTailscale = QStringLiteral("/usr/local/bin/tailscale");

static QString output(const QString& program, const QStringList& arguments)
{
    QProcess process;
    process.start(program, arguments);
    if (!process.waitForFinished(20000) || process.exitCode() != 0)
        qWarning() << program << arguments.value(0) << process.readAllStandardError();
    return QString::fromUtf8(process.readAllStandardOutput()).trimmed();
}

class TestNetwork : public QObject
{
    Q_OBJECT

    int keys() const // số khóa server đã cấp
    {
        QFile file(qEnvironmentVariable("KEYS_LOG"));
        return file.open(QIODevice::ReadOnly) ? file.readAll().count('\n') : -1;
    }
    QStringList clientNodes() const // id các máy khách đang đăng ký trong Headscale
    {
        QStringList ids;
        const auto nodes = QJsonDocument::fromJson(output("headscale", {"nodes", "list", "-o", "json"}).toUtf8()).array();
        for (const auto& node : nodes) {
            const auto entry = node.toObject();
            if (entry["user"].toObject()["name"].toString() == "pccloud-client") ids << entry["id"].toVariant().toString();
        }
        return ids;
    }
    QString backendState() const
    {
        return QJsonDocument::fromJson(output(kTailscale, {"status", "--json"}).toUtf8())["BackendState"].toString();
    }
    QString clientIp() const { return output(kTailscale, {"ip", "-4"}); }
    void host(const QString& command) const { output(kTailscale, {"--socket=" + qEnvironmentVariable("HOST_SOCKET"), command}); }

    // Bước "Đang kết nối mạng PC Cloud" của một lần thuê. Trả về câu lỗi, rỗng là xong.
    // Gọi thẳng resumeOrJoinHeadscale vì setupTailscale chỉ chạy trên Windows (tìm tailscale.exe trong Program Files).
    QString joinForRental()
    {
        PcCloudClient client;
        QSignalSpy finished(&client, &PcCloudClient::tailscaleSetupFinished);
        client.m_TailscaleSetupRunning = true;
        client.m_TailscalePilotToken = "it-session";
        client.m_TailscalePilotAttempt = "attempt-" + QString::number(++m_Attempt);
        client.resumeOrJoinHeadscale("pc-1", kTailscale);
        if (!finished.count() && !finished.wait(80000)) return "không có kết quả";
        return finished.first().at(1).toString();
    }
    // Bước tìm PC: gọi loadPilotHost mỗi 500 ms như PilotStreamView.openDesktop, tối đa 45 giây (discoveryMs).
    bool findHost()
    {
        ComputerManager manager(StreamingPreferences::get());
        const QVariantMap host{{"agent_id", "pc-1"}, {"hostname", "PC-1"}, {"address", qEnvironmentVariable("HOST_IP")},
                               {"port", 47989}, {"uuid", "it-host-uuid"}};
        return QTest::qWaitFor([&]() {
            const auto computers = manager.getComputers();
            for (const auto computer : computers) {
                if (computer->agentId == "pc-1") return true;
            }
            manager.loadPilotHost(host);
            QTest::qWait(500);
            return false;
        }, 45000);
    }
    int m_Attempt = 0;

private slots:
    void initTestCase()
    {
        QStandardPaths::setTestModeEnabled(true);
        QVERIFY(!qEnvironmentVariable("HOST_IP").isEmpty());
    }
    void init() { QSettings().clear(); } // không nhớ PC từ bài trước

    // Máy khách chưa có Tailscale. Tải bộ cài Windows thật và kiểm SHA-256; phần cài chỉ chạy được trên Windows.
    // Lỗi 2026-12-26: app tự chặn vì bộ cài lớn hơn trần tải.
    void downloadsThePinnedInstaller()
    {
        PcCloudClient client;
        bool done = false;
        QString package, error;
        client.fetchTailscaleInstaller([&](const QString& path, const QString& message) { done = true; package = path; error = message; });
        QTRY_VERIFY_WITH_TIMEOUT(done, 240000);
        QCOMPARE(error, QString());
        QVERIFY(pcCloudFileMatches(package, PC_CLOUD_TAILSCALE_SHA256));
        QDir(client.m_TailscaleFolder).removeRecursively();
    }

    void firstRentalJoinsAndFindsThePc()
    {
        QCOMPARE(joinForRental(), QString());
        QCOMPARE(keys(), 1);
        QCOMPARE(clientNodes().size(), 1);
        QVERIFY(findHost());
    }

    // Lỗi 2026-12-25: mỗi lần thuê lại xin khóa và thành máy mới, địa chỉ mới.
    void nextRentalKeepsTheSameDevice_data()
    {
        QTest::addColumn<bool>("stopped");
        QTest::newRow("Tailscale đang chạy") << false;
        QTest::newRow("Tailscale đã tắt") << true;
    }
    void nextRentalKeepsTheSameDevice()
    {
        QFETCH(bool, stopped);
        const auto ip = clientIp();
        const auto nodes = clientNodes();
        const int issued = keys();
        QVERIFY(!ip.isEmpty());
        if (stopped) output(kTailscale, {"down"});
        QCOMPARE(joinForRental(), QString());
        QCOMPARE(keys(), issued);
        QCOMPARE(clientIp(), ip);
        QCOMPARE(clientNodes(), nodes);
        QVERIFY(findHost());
    }

    // Lỗi 2026-12-25: đường tới PC thông chậm vài giây mà app chỉ dò một lần.
    void findsThePcWhenThePathComesUpLate()
    {
        host("down");
        QTimer::singleShot(10000, this, [this]() { host("up"); });
        QVERIFY(findHost());
    }

    // Máy từng cài agent cho thuê: Tailscale còn tùy chọn của agent, có tên máy riêng (tailscale.go). `tailscale up`
    // có cờ mà thiếu một tùy chọn đang đặt thì bị từ chối, app phải xin khóa mới ở mọi lần thuê (lỗi 2026-12-25).
    void joinsWithTheProfileLeftByTheAgent()
    {
        output(kTailscale, {"set", "--hostname=may-cua-agent"});
        const auto ip = clientIp();
        const int issued = keys();
        for (int rental = 0; rental < 2; ++rental) {
            QCOMPARE(joinForRental(), QString());
            QCOMPARE(keys(), issued);
            QCOMPARE(clientIp(), ip);
        }
        QVERIFY(findHost());
    }

    // Quản trị xóa máy khách khỏi Headscale: lần thuê sau phải tự vào lại được bằng khóa mới.
    void joinsAgainAfterTheDeviceWasRemoved_data()
    {
        QTest::addColumn<bool>("stopped");
        QTest::newRow("Tailscale đang chạy") << false;
        QTest::newRow("Tailscale đã tắt") << true;
    }
    void joinsAgainAfterTheDeviceWasRemoved()
    {
        QFETCH(bool, stopped);
        const int issued = keys();
        if (stopped) output(kTailscale, {"down"});
        const auto nodes = clientNodes();
        QVERIFY(!nodes.isEmpty());
        for (const auto& id : nodes) output("headscale", {"nodes", "delete", "-i", id, "--force"});
        // Headscale báo cho máy đang chạy sau một nhịp ngắn.
        if (!stopped) QTRY_COMPARE(backendState(), QString("NeedsLogin"));
        QCOMPARE(joinForRental(), QString());
        QCOMPARE(keys(), issued + 1);
        QVERIFY(findHost());
    }
};

int main(int argc, char** argv)
{
    QGuiApplication app(argc, argv);
    QCoreApplication::setOrganizationName("PcCloudIT");
    QCoreApplication::setApplicationName("PcCloudIT");
    TestNetwork test;
    return QTest::qExec(&test, argc, argv);
}

#include "tst_network.moc"

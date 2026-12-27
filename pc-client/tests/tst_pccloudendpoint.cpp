#include "../app/streaming/pilotclock.h"
#include "pccloudendpoint.h"
#include "pilotdesktop.h"
#include "pilotapi.h"
#include "discordlogin.h"
#include "pccloudtailscale.h"

#include <QtTest>
#include <QTemporaryDir>
#include "pccloudidentity.h"

#include "pccloudclient.h"
#include "pccloudcrash.h"
#include "crashwriter.h"
#include "autoupdatechecker.h"
#include "updatecommand.h"
#include <QNetworkReply>
#include <QTimer>
#include <QDateTime>
#include <QElapsedTimer>
#include <QThreadPool>
#include <QJsonDocument>
#include <QJsonArray>
#include <QJsonObject>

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
            if (announcedSize) emit downloadProgress(1, announcedSize);
            setFinished(true);
            emit finished();
        });
    }
    qint64 announcedSize = 0; // dung lượng server báo trước khi gửi nội dung
    void abort() override { setError(QNetworkReply::OperationCanceledError, "aborted"); }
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
    qint64 announcedSize = 0;
protected:
    QNetworkReply* createRequest(Operation operation, const QNetworkRequest& request, QIODevice* body) override
    {
        operations.append(operation);
        bodies.append(body ? body->readAll() : QByteArray());
        tokens.append(request.rawHeader("Authorization"));
        urls.append(request.url());
        const auto response = responses.value(request.url().path());
        auto reply = new MockReply(request, this, response.first, response.second);
        reply->announcedSize = announcedSize;
        return reply;
    }
};

static void writeFile(const QString& path, const QByteArray& data)
{
    QFile file(path);
    QVERIFY(file.open(QIODevice::WriteOnly));
    file.write(data);
}

#ifdef Q_OS_WIN32
// __try không dùng chung hàm với đối tượng C++ cần hủy.
static LONG writeFromFilter(const wchar_t* path, const EXCEPTION_POINTERS* info)
{
    writeCrashReport(path, "1.2.3", "PCCloud-1.log", info);
    return EXCEPTION_EXECUTE_HANDLER;
}
static void crashInto(const wchar_t* path, volatile int* target)
{
    __try {
        *target = 1;
    } __except (writeFromFilter(path, GetExceptionInformation())) {
    }
}
#endif

class TestPcCloudEndpoint : public QObject
{
    Q_OBJECT

private slots:
    void discordAuthorizationAndCallback()
    {
        const QByteArray verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        const auto state = DiscordLogin::nonce();
        const QUrlQuery query(DiscordLogin::authorization("app", state, verifier));
        QCOMPARE(query.queryItemValue("code_challenge"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
        QCOMPARE(query.queryItemValue("scope"), "identify");
        QCOMPARE(query.queryItemValue("redirect_uri"), DiscordLogin::callback.toString());
        const auto callback = QUrl("/discord/callback?code=code&state=" + QString::fromLatin1(state));
        QVERIFY(DiscordLogin::matchesCallback(callback, state));
        QVERIFY(!DiscordLogin::matchesCallback(callback, "other"));
        QVERIFY(!DiscordLogin::matchesCallback(QUrl(callback.toString() + "&state=other"), state));
        QVERIFY(!DiscordLogin::matchesCallback(QUrl(callback.toString() + "&iss=other"), state));
        // Discord gửi iss đã percent-encode; client đọc request line bằng QUrl::fromEncoded.
        QVERIFY(DiscordLogin::matchesCallback(QUrl::fromEncoded(callback.toEncoded() + "&iss=https%3A%2F%2Fdiscord.com"), state));
        QVERIFY(!DiscordLogin::matchesCallback(QUrl::fromEncoded(callback.toEncoded() + "&iss=https%3A%2F%2Fevil.com"), state));
        QVERIFY(!DiscordLogin::matchesCallback(QUrl("/other?state=" + QString::fromLatin1(state)), state));
    }

    void pilotLoadsAndAuthorizesResume()
    {
        MockNetwork network;
        PilotApi api(nullptr, &network);
        QSignalSpy completed(&api, &PilotApi::completed);
        const QString token(64, 'b');
        const QString path = "/api/v1/pilot/session";
        network.responses.insert(path, {200, R"({"status":"active","agent":"host","attempt":"id","deadline":601000})"});
        api.request("", token, "");
        QTRY_COMPARE(completed.size(), 1);
        QCOMPARE(network.operations.last(), QNetworkAccessManager::GetOperation);
        QCOMPARE(network.tokens.last(), "Bearer " + token.toLatin1());
        QCOMPARE(network.urls.last().query(), "catalog=1");
        auto state = completed.takeFirst().at(1).toMap();
        QCOMPARE(state.value("deadline").toLongLong(), 601000);
        network.responses.insert(path + "/resume", {410, {}});
        api.request("resume", token, state.value("attempt").toString(), "host");
        QTRY_COMPARE(completed.size(), 1);
        QCOMPARE(network.operations.last(), QNetworkAccessManager::PostOperation);
        QCOMPARE(network.urls.last().query(), "attempt=id&agent=host");
        QCOMPARE(completed.takeFirst().at(2).toInt(), 410);
        // Server cũ và lượt miễn phí: không được có thêm tham số tiền.
        network.responses.insert(path + "/reserve", {409, "price changed\n"});
        api.request("reserve", token, "", "host");
        QTRY_COMPARE(completed.size(), 1);
        QCOMPARE(network.urls.last().query(), "agent=host");
        completed.clear();
        api.request("reserve", token, "", "host", 90, 12000000);
        QTRY_COMPARE(completed.size(), 1);
        QCOMPARE(network.urls.last().query(), "agent=host&minutes=90&price=12000000");
        QCOMPARE(completed.last().at(1).toMap().value("error").toString(), "price changed");
    }

    // Đồng hồ máy khách sai: hạn đổi sang giờ máy khách, để đếm ngược và lúc tự ngắt vẫn đúng.
    void deadlineFollowsLocalClock()
    {
        const QString path = "/api/v1/pilot/session";
        for (const qint64 skew : {-3600000, 0, 1000, 3600000}) {
            MockNetwork network;
            PilotApi api(nullptr, &network);
            QSignalSpy completed(&api, &PilotApi::completed);
            const qint64 local = QDateTime::currentMSecsSinceEpoch(), server = local - skew, deadline = server + 600000;
            network.responses.insert(path, {200, QByteArray("{\"status\":\"active\",\"deadline\":") + QByteArray::number(deadline) +
                                                 ",\"now\":" + QByteArray::number(server) + "}"});
            api.request("", QString(64, 'b'), "");
            QTRY_COMPARE(completed.size(), 1);
            const auto got = completed.last().at(1).toMap().value("deadline").toLongLong();
            if (qAbs(skew) < 5000)
                QCOMPARE(got, deadline); // lệch nhỏ có thể chỉ là độ trễ mạng
            else
                QVERIFY2(qAbs(got - (local + 600000)) < 2000, QByteArray::number(got - local));
        }
    }

    void logoutSendsTheUnsentEndFirst()
    {
        QTemporaryDir dir;
        QCoreApplication::setOrganizationName("PcCloudEndTests");
        QSettings::setDefaultFormat(QSettings::IniFormat);
        QSettings::setPath(QSettings::IniFormat, QSettings::UserScope, dir.path());
        for (const int status : {200, 409, 503, 401}) {
            MockNetwork network;
            PilotApi api(nullptr, &network);
            network.responses.insert("/api/v1/pilot/session/end", {status, "{}"});
            network.responses.insert("/api/v1/pilot/logout", {204, {}});
            api.addPendingEnd("id1");
            api.addPendingEnd("khac");
            api.logout(QString(64, 'b'), "id1");
            QTRY_COMPARE(network.urls.size(), 2);
            QCOMPARE(network.urls.first().path(), "/api/v1/pilot/session/end");
            QCOMPARE(network.urls.last().path(), "/api/v1/pilot/logout");
            QCOMPARE(api.pendingEnds().contains("id1"), status != 200 && status != 409);
            QVERIFY(api.pendingEnds().contains("khac"));
        }
    }

    void pilotWalletAndTopup()
    {
        MockNetwork network;
        PilotApi api(nullptr, &network);
        const QString token(64, 'b');
        QSignalSpy wallet(&api, &PilotApi::walletLoaded), topup(&api, &PilotApi::topupLoaded), qr(&api, &PilotApi::topupQrLoaded);
        network.responses.insert("/api/v1/pilot/wallet", {200, R"({"balance":50000,"held":0,"available":50000})"});
        api.loadWallet(token);
        QTRY_COMPARE(wallet.size(), 1);
        QCOMPARE(wallet.last().at(0).toMap().value("available").toInt(), 50000);
        QCOMPARE(network.tokens.last(), "Bearer " + token.toLatin1());
        // Tắt thanh toán hoặc mất mạng: giữ số cũ, không báo ví trống.
        network.responses.insert("/api/v1/pilot/wallet", {404, "payments disabled"});
        api.loadWallet(token);
        QTest::qWait(20);
        QCOMPARE(wallet.size(), 1);
        network.responses.insert("/api/v1/payments/topup", {200, R"({"code":"PCCABCDEFGH","min":10000})"});
        api.loadTopup(token);
        QTRY_COMPARE(topup.size(), 1);
        QCOMPARE(topup.last().at(0).toMap().value("code").toString(), "PCCABCDEFGH");
        network.responses.insert("/api/v1/payments/topup/qr", {200, QByteArray("\x89PNG-data")});
        api.loadTopupQr(token, 20000000);
        QTRY_COMPARE(qr.size(), 1);
        QCOMPARE(network.urls.last().query(), "amount=20000000");
        QCOMPARE(qr.last().at(1).toString(), "data:image/png;base64," + QString::fromLatin1(QByteArray("\x89PNG-data").toBase64()));
        network.responses.insert("/api/v1/payments/topup/qr", {200, "<html>"});
        api.loadTopupQr(token, 50000);
        QTRY_COMPARE(qr.size(), 2);
        QCOMPARE(qr.last().at(1).toString(), QString());
        QSignalSpy receipt(&api, &PilotApi::receiptLoaded);
        network.responses.insert("/api/v1/pilot/session", {200, R"({"attempt":"id","rental":{"status":"settled","charged":4200}})"});
        api.loadReceipt(token, "id");
        QTRY_COMPARE(receipt.size(), 1);
        QCOMPARE(network.urls.last().query(), "attempt=id");
        QCOMPARE(receipt.last().at(1).toMap().value("charged").toInt(), 4200);
        api.loadReceipt(token, "other");
        QTRY_COMPARE(receipt.size(), 2);
        QVERIFY2(receipt.last().at(1).toMap().isEmpty(), "trả lời về phiên khác thì không nhận nhầm tiền");
        QSignalSpy held(&api, &PilotApi::held);
        network.responses.insert("/api/v1/pilot/session/alive", {200, "{}"});
        api.hold(token, "id");
        QTRY_COMPARE(held.size(), 1);
        QCOMPARE(network.urls.last().query(), "attempt=id&state=holding");
        QCOMPARE(held.last().at(1).toInt(), 200);
    }

    void pilotHeartbeatKeepsGoingUntilTheSessionEnds()
    {
        std::atomic<int> status{200}, sent{0};
        PilotHeartbeat beat;
        QVERIFY(!beat.started());
        const auto connect = [&] { return PilotHeartbeat::Send([&] { ++sent; return status.load(); }); };
        beat.start(connect, 5, 5);
        QVERIFY(beat.started());
        QTRY_VERIFY(sent >= 3);
        QVERIFY(!beat.offline());
        status = 0;
        QTRY_VERIFY(beat.offline());
        status = 503;
        QTest::qWait(20);
        QVERIFY(beat.offline());
        status = 200;
        QTRY_VERIFY(!beat.offline());
        // Server báo phiên đã dừng: thôi gửi, không coi là mất mạng.
        status = 410;
        QTest::qWait(30);
        int before = sent;
        QTest::qWait(30);
        QCOMPARE(sent.load(), before);
        QVERIFY(!beat.offline());
        // Dừng lúc đang chờ nhịp sau thì không phải đợi hết chu kỳ.
        status = 200;
        beat.start(connect, 60000, 60000);
        QTRY_COMPARE(sent.load(), before + 1);
        QElapsedTimer timer;
        timer.start();
        beat.stop();
        QVERIFY(QThreadPool::globalInstance()->waitForDone(1000));
        QVERIFY(timer.elapsed() < 1000);
        QVERIFY(!beat.started());
        QVERIFY(beat.delivered());
        // Lần stream sau đếm lại từ đầu.
        beat.start([] { return PilotHeartbeat::Send([] { return 0; }); }, 5, 5);
        QTRY_VERIFY(beat.offline());
        beat.stop();
        QVERIFY(!beat.delivered());
    }

    void pendingEndSurvivesRestart()
    {
        QTemporaryDir dir;
        QCoreApplication::setOrganizationName("PcCloudEndTests");
        QSettings::setDefaultFormat(QSettings::IniFormat);
        QSettings::setPath(QSettings::IniFormat, QSettings::UserScope, dir.path());
        QCOMPARE(PilotApi().pendingEnds(), QStringList());
        for (const auto id : {"id1", "id2", "id1", ""})
            PilotApi().addPendingEnd(id);
        QCOMPARE(PilotApi().pendingEnds(), QStringList({"id1", "id2"}));
        PilotApi().removePendingEnd("id1");
        QCOMPARE(PilotApi().pendingEnds(), QStringList({"id2"}));
        PilotApi().removePendingEnd("id2");
        QCOMPARE(PilotApi().pendingEnds(), QStringList());
        for (int i = 0; i < 25; ++i)
            PilotApi().addPendingEnd(QString::number(i));
        QCOMPARE(PilotApi().pendingEnds().size(), 20);
        QCOMPARE(PilotApi().pendingEnds().last(), QString("24"));
    }

    // Đăng xuất rồi đăng nhập tài khoản khác: ví, mã nạp trả về muộn của người trước không được hiện ra.
    void lateMoneyRepliesOfPreviousAccountAreDropped()
    {
        QTemporaryDir dir;
        QCoreApplication::setOrganizationName("PcCloudEndTests");
        QSettings::setDefaultFormat(QSettings::IniFormat);
        QSettings::setPath(QSettings::IniFormat, QSettings::UserScope, dir.path());
        MockNetwork network;
        PilotApi api(nullptr, &network);
        const QString first(64, 'a'), second(64, 'b');
        QSignalSpy wallet(&api, &PilotApi::walletLoaded), topup(&api, &PilotApi::topupLoaded), qr(&api, &PilotApi::topupQrLoaded);
        network.responses.insert("/api/v1/pilot/wallet", {200, R"({"available":1})"});
        network.responses.insert("/api/v1/payments/topup", {200, R"({"code":"PCCAAAAAAAA"})"});
        network.responses.insert("/api/v1/payments/topup/qr", {200, QByteArray("\x89PNG")});
        for (const bool login : {false, true}) {
            api.loadWallet(first);
            api.loadTopup(first);
            api.loadTopupQr(first, 10000);
            api.forgetLogin();
            if (login)
                api.request("", second, "");
            QTest::qWait(30);
            QCOMPARE(wallet.size() + topup.size() + qr.size(), 0);
        }
        api.loadTopup(second);
        QTRY_COMPARE(topup.size(), 1);
    }

    void pilotSelectsOnlyUnambiguousDesktop()
    {
        NvApp game, desktop;
        game.name = "Game";
        game.id = 1;
        desktop.name = "Desktop";
        desktop.id = 47;
        QCOMPARE(pilotDesktopIndex({game}, 0), -1);
        QCOMPARE(pilotDesktopIndex({game, desktop}, 0), 1);
        QCOMPARE(pilotDesktopIndex({game, desktop}, 47), 1);
        QCOMPARE(pilotDesktopIndex({game, desktop}, 1), -1);
        QCOMPARE(pilotDesktopIndex({desktop, desktop}, 0), -1);
        desktop.id = 0;
        QCOMPARE(pilotDesktopIndex({desktop}, 0), -1);
    }

    void pilotClockStartsOnPresentation()
    {
        PilotClock clock;
        clock.confirmDeadline(100);
        QCOMPARE(clock.deadline(), 0);
        clock.configure(0);
        QVERIFY(!clock.expired(900000));
        clock.confirmDeadline(1500000);
        clock.confirmDeadline(1505000);
        QCOMPARE(clock.deadline(), 1500000);
        PilotClock reconnect;
        reconnect.configure(clock.deadline());
        reconnect.confirmDeadline(1600000);
        QVERIFY(!reconnect.expired(1499999));
        QVERIFY(reconnect.expired(1500000));
    }
    void pilotRemembersLoginEncrypted()
    {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        QCoreApplication::setOrganizationName("PcCloudLoginTests");
        QSettings::setDefaultFormat(QSettings::IniFormat);
        QSettings::setPath(QSettings::IniFormat, QSettings::UserScope, dir.path());
        MockNetwork network;
        PilotApi api(nullptr, &network);
        QCOMPARE(api.savedLogin(), QString());
        const QString token(64, 'c');
        api.rememberLogin(token);
        QCOMPARE(api.savedLogin(), token);
        {
            QSettings settings;
            QVERIFY(!settings.value("pccloud/pilotLogin").toByteArray().contains(token.toLatin1()));
        }
        api.rememberLogin("short");
        QCOMPARE(api.savedLogin(), token);
        api.logout(token);
        QCOMPARE(api.savedLogin(), QString());
        QTRY_COMPARE(network.urls.size(), 1);
        QCOMPARE(network.urls.last().path(), "/api/v1/pilot/logout");
        QCOMPARE(network.tokens.last(), "Bearer " + token.toLatin1());
    }

    void pendingUpdateOnlyWhenNewer()
    {
        QVERIFY(AutoUpdateChecker::pendingIsNewer("0.3.0", "0.2.0"));
        QVERIFY(AutoUpdateChecker::pendingIsNewer("0.10.0", "0.9.9"));
        QVERIFY(!AutoUpdateChecker::pendingIsNewer("0.2.0", "0.2.0"));
        QVERIFY(!AutoUpdateChecker::pendingIsNewer("0.1.9", "0.2.0"));
        QVERIFY(!AutoUpdateChecker::pendingIsNewer("", "0.2.0"));
    }

    // Qt trả đường dẫn dấu "/", msiexec có thể không mở được MSI (lỗi 1619).
    void updateCommandUsesNativePaths()
    {
        PcCloudUpdateCommand update;
        update.pid = 42;
        update.package = "C:/Users/O'Neil Lê/AppData/Local/PC Cloud/updates/PCCloud-0.4.3.msi";
        update.previous = "C:/Program Files/PC Cloud/PCCloud.exe";
        update.installed = "C:\\Program Files/PC Cloud/PCCloud.exe";
        update.msiexec = "C:\\WINDOWS/System32/msiexec.exe";
        update.log = "C:/Users/O'Neil Lê/AppData/Local/Temp/PCCloudUpdate.log";
        const auto script = update.script();
        QVERIFY(script.contains("Get-Process -Id 42 "));
        QVERIFY2(script.contains("$package='C:\\Users\\O''Neil Lê\\AppData\\Local\\PC Cloud\\updates\\PCCloud-0.4.3.msi';"),
                 qPrintable(script));
        QVERIFY(script.contains("$previous='C:\\Program Files\\PC Cloud\\PCCloud.exe';"));
        QVERIFY(script.contains("$installed='C:\\Program Files\\PC Cloud\\PCCloud.exe';"));
        QVERIFY(script.contains("-FilePath 'C:\\WINDOWS\\System32\\msiexec.exe'"));
    }

    // Cài lỗi phải để lại log và chỉ chỗ xem; log nằm ngoài thư mục bị xóa sau khi cài.
    void updateCommandKeepsInstallerLog()
    {
        PcCloudUpdateCommand update;
        update.package = "C:/Temp/pc-cloud-update-abc/PCCloud.msi";
        update.log = "C:/Temp/My Logs/PCCloudUpdate.log";
        const auto script = update.script();
        QVERIFY(script.contains("$log='C:\\Temp\\My Logs\\PCCloudUpdate.log';"));
        QVERIFY(script.contains("' /passive /norestart /l*v ' + [char]34 + $log + [char]34;"));
        QVERIFY(script.contains("throw ('Windows Installer: ' + $result.ExitCode + [Environment]::NewLine + $log)"));
    }

    void pilotReminderWarnsBeforeDeadline()
    {
        QCOMPARE(PilotReminder::clock(299), QByteArray("4:59"));
        QCOMPARE(PilotReminder::clock(3725), QByteArray("1:02:05"));
        PilotReminder reminder;
        const qint64 end = 1000000;
        QVERIFY(!reminder.update(end, end - 600000, false));
        QVERIFY(reminder.text().isEmpty());
        QVERIFY(reminder.update(end, end - 600000, true));
        QCOMPARE(reminder.text(), QByteArray("Còn 10:00 · Ctrl+Alt+Shift+Q để thoát"));
        QVERIFY(reminder.update(end, end - 594000, false));
        QVERIFY(reminder.text().isEmpty());
        QVERIFY(reminder.update(end, end - 300000, false));
        QCOMPARE(reminder.text(), QByteArray("Còn 5:00 · Ctrl+Alt+Shift+Q để thoát"));
        QVERIFY(reminder.update(end, end - 289000, false));
        QVERIFY(reminder.text().isEmpty());
        QVERIFY(!reminder.update(end, end - 120000, false));
        QVERIFY(reminder.update(end, end - 59500, false));
        QCOMPARE(reminder.text(), QByteArray("Còn 60 giây · hết giờ PC sẽ tự ngắt"));
        QVERIFY(reminder.update(end, end - 1, false));
        QCOMPARE(reminder.text(), QByteArray("Còn 1 giây · hết giờ PC sẽ tự ngắt"));
        QVERIFY(reminder.update(0, end, true));
        QVERIFY(reminder.text().isEmpty());
        PilotReminder reconnect;
        QVERIFY(reconnect.update(end, end - 200000, false));
        QCOMPARE(reconnect.text(), QByteArray("Còn 3:20 · Ctrl+Alt+Shift+Q để thoát"));

        const QByteArray lost("Mất kết nối tới PC Cloud · bạn vẫn chơi bình thường");
        PilotReminder offline;
        QVERIFY(offline.update(end, end - 600000, false, true));
        QCOMPARE(offline.text(), lost);
        QVERIFY(!offline.update(end, end - 595000, false, true));
        QVERIFY(offline.update(end, end - 589000, false, true));
        QVERIFY2(offline.text().isEmpty(), "chỉ báo 10 giây, không che màn hình mãi");
        QVERIFY(!offline.update(end, end - 588000, false, false));
        QVERIFY(offline.update(end, end - 587000, false, true));
        QCOMPARE(offline.text(), lost);
        QVERIFY(offline.update(end, end - 50000, false, true));
        QVERIFY2(offline.text().startsWith("Còn 50 giây"), "phút cuối vẫn ưu tiên đếm giờ");
    }
    void headscaleLoginRequiresKeyForConfiguredOrigin();
    void headscaleReusesOnlySignedInProfileForConfiguredOrigin();
    void headscaleResumeOnlyWhenSwitchedOff();
    void headscaleResumeHasNoFlags();
    void headscaleOnlineNeedsRunningAndAccepted();
    void rentedHostIsProbedAgainAfterATimeout();
    void tailscaleInstallerDownload_data();
    void tailscaleInstallerDownload();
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

    void pairRelayUsesHandshakeAttempt()
    {
        QTemporaryDir dir;
        QVERIFY(dir.isValid());
        QSettings::setDefaultFormat(QSettings::IniFormat);
        QSettings::setPath(QSettings::IniFormat, QSettings::UserScope, dir.path());
        QCoreApplication::setOrganizationName("PcCloudTests");
        MockNetwork network;
        network.responses.insert("/api/v1/clients/enroll", {204, {}});
        network.responses.insert("/api/v1/hosts", {200,
            R"([{"agent_id":"a","uuid":"u","address":"10.0.0.1","port":47989,"ready":true}])"});
        network.responses.insert("/api/v1/hosts/a/pair", {204, {}});
        PcCloudClient client(nullptr, &network);
        QSignalSpy hosts(&client, &PcCloudClient::hostsReady);
        QSignalSpy paired(&client, &PcCloudClient::pairRelayed);
        client.refreshHosts();
        QTRY_COMPARE(hosts.size(), 1);

        const QString attempt = QStringLiteral("12345678-1234-4123-8123-123456789012");
        client.pairHost("a", "u", "0123", "Client PC", attempt);
        QTRY_COMPARE(paired.size(), 1);
        QVERIFY(paired.first().at(1).toBool());

        const int request = network.urls.indexOf(QUrl("https://example.test/api/v1/hosts/a/pair"));
        QVERIFY(request >= 0);
        const auto body = QJsonDocument::fromJson(network.bodies[request]).object();
        QCOMPARE(body.value("attempt_id").toString(), attempt);
        QCOMPARE(body.value("name").toString(), QStringLiteral("Client PC"));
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

#ifdef Q_OS_WIN32
    void crashWriterRecordsLocationAndStack()
    {
        QTemporaryDir dir;
        const auto path = dir.filePath("PCCloud-5.crash");
        crashInto(reinterpret_cast<const wchar_t*>(path.utf16()), nullptr);
        QFile file(path);
        QVERIFY(file.open(QIODevice::ReadOnly));
        const auto lines = QString::fromUtf8(file.readAll()).split('\n');
        QCOMPARE(lines.at(0), QString("1.2.3"));
        const auto exe = QFileInfo(QCoreApplication::applicationFilePath()).fileName();
        QVERIFY2(lines.at(1).startsWith("0xC0000005 " + exe + "+0x"), qPrintable(lines.at(1)));
        QCOMPARE(lines.at(2), QString("PCCloud-1.log"));
        // Khung đầu đúng chỗ lỗi, và lần được tới hàm main của Windows (nhiều khung, có kernel32).
        QCOMPARE(lines.at(3), "#00 " + lines.at(1).section(' ', 1));
        QVERIFY2(lines.filter("kernel32.dll", Qt::CaseInsensitive).size() > 0, qPrintable(lines.join('\n')));
    }

#ifdef _M_X64
    void crashWriterSurvivesBrokenStack()
    {
        QTemporaryDir dir;
        const auto path = dir.filePath("PCCloud-6.crash");
        CONTEXT context;
        RtlCaptureContext(&context);
        context.Rsp = context.Rbp = 16; // lần stack từ đây đọc vào địa chỉ sai
        EXCEPTION_RECORD record = {};
        record.ExceptionCode = 0xC0000005;
        record.ExceptionAddress = reinterpret_cast<PVOID>(context.Rip);
        EXCEPTION_POINTERS info = {&record, &context};
        writeCrashReport(reinterpret_cast<const wchar_t*>(path.utf16()), "1.2.3", "PCCloud-1.log", &info);
        QFile file(path);
        QVERIFY2(file.open(QIODevice::ReadOnly), "file phải được đóng để lần sau đọc được");
        const auto lines = QString::fromUtf8(file.readAll()).split('\n');
        QCOMPARE(lines.at(0), QString("1.2.3"));
        QVERIFY(lines.at(1).startsWith("0xC0000005 "));
        QVERIFY(lines.at(3).startsWith("#00 "));
    }
#endif
#endif

    void crashTitleNamesTheAppFrame_data()
    {
        QTest::addColumn<QString>("where");
        QTest::addColumn<QString>("stack");
        QTest::addColumn<QString>("title");
        const QString stack = "#00 KERNELBASE.dll+0x1\n#01 PCCloud.exe+0xAB\n#02 PCCloud.exe+0xCD\n";
        QTest::newRow("exception C++") << "0xE06D7363 KERNELBASE.dll+0x1" << stack << "0xE06D7363 KERNELBASE.dll · PCCloud.exe+0xAB";
        QTest::newRow("con tro ham null") << "0xC0000005 ?+0x0" << stack << "0xC0000005 ? · PCCloud.exe+0xAB";
        QTest::newRow("trong app") << "0xC0000005 PCCloud.exe+0x12" << stack << "0xC0000005 PCCloud.exe+0x12";
        QTest::newRow("khong co khung app") << "0xC0000005 ntdll.dll+0x5" << "#00 ntdll.dll+0x5\n" << "0xC0000005 ntdll.dll+0x5";
    }

    void crashTitleNamesTheAppFrame()
    {
        QFETCH(QString, where);
        QFETCH(QString, stack);
        QTemporaryDir dir;
        writeFile(dir.filePath("PCCloud-9.crash-send"), ("1.2.3\n" + where + "\nPCCloud-1.log\n" + stack).toUtf8());
        QString path;
        QTEST(PcCloudCrash::next(dir.path(), &path).value("title").toString(), "title");
    }

    void crashReportHidesWindowsUserName()
    {
        QTemporaryDir dir;
        writeFile(dir.filePath("PCCloud-1.log"), "a \"C:\\\\Users\\\\Khanh Pham\\\\AppData\\\\x.dmp\"\nb C:/Users/Khanh Pham/y\nhet\n");
        writeFile(dir.filePath("PCCloud-9.crash-send"), "1.2.3\nloi\nPCCloud-1.log\n#00 a\n");
        QString path;
        const auto detail = PcCloudCrash::next(dir.path(), &path).value("detail").toString();
        QVERIFY2(!detail.contains("Khanh"), qPrintable(detail));
        QVERIFY(detail.contains("x.dmp"));
        QVERIFY(detail.contains("C:/Users/***/y"));
        QVERIFY(detail.endsWith("het"));
    }

    void emptyCrashFileIsNotAsked()
    {
        QTemporaryDir dir;
        writeFile(dir.filePath("PCCloud-9.crash"), "");
        QVERIFY(!PcCloudCrash::pending(dir.path()));
    }

    void crashReportNeedsConsentAndIncludesLogTail()
    {
        QTemporaryDir dir;
        QVERIFY(!PcCloudCrash::pending(dir.path()));
        writeFile(dir.filePath("PCCloud-1.log"), QByteArray(20000, 'x') + "\ndong cuoi\n");
        writeFile(dir.filePath("PCCloud-9.crash"), "1.2.3\n0xC0000005 PCCloud.exe+0x12\nPCCloud-1.log\n#00 PCCloud.exe+0x12\n");
        QVERIFY(PcCloudCrash::pending(dir.path()));
        QString path;
        PcCloudCrash::next(dir.path(), &path);
        QVERIFY2(path.isEmpty(), "chưa đồng ý thì không được gửi");

        PcCloudCrash::answer(dir.path(), true);
        QVERIFY(!PcCloudCrash::pending(dir.path()));
        const auto report = PcCloudCrash::next(dir.path(), &path);
        QVERIFY(!path.isEmpty());
        QCOMPARE(report.value("version").toString(), QString("1.2.3"));
        QCOMPARE(report.value("title").toString(), QString("0xC0000005 PCCloud.exe+0x12"));
        QVERIFY(qAbs(report.value("at").toInteger() - QDateTime::currentSecsSinceEpoch()) < 60);
        const auto detail = report.value("detail").toString();
        QVERIFY(detail.startsWith("#00 PCCloud.exe+0x12"));
        QVERIFY(detail.endsWith("dong cuoi"));
        QVERIFY2(detail.size() < 16384, "server nhận tối đa 16384 ký tự");
    }

    void declinedOrBrokenCrashReportIsDeleted()
    {
        QTemporaryDir dir;
        writeFile(dir.filePath("PCCloud-9.crash"), "1.2.3\nloi\n\n");
        PcCloudCrash::answer(dir.path(), false);
        writeFile(dir.filePath("PCCloud-10.crash"), "1.2");
        PcCloudCrash::answer(dir.path(), true);
        // Tên file log lạ không được dùng làm đường dẫn.
        writeFile(dir.filePath("secret.txt"), "mat khau");
        writeFile(dir.filePath("PCCloud-11.crash-send"), "1.2.3\nloi\nsecret.txt\n#00 a\n");
        QString path;
        const auto report = PcCloudCrash::next(dir.path(), &path);
        QCOMPARE(report.value("detail").toString(), QString("#00 a"));
        QFile::remove(path);
        PcCloudCrash::next(dir.path(), &path);
        QVERIFY(path.isEmpty());
        QCOMPARE(QDir(dir.path()).entryList(QDir::Files), QStringList{"secret.txt"});
    }

    void crashFilesArePruned()
    {
        QTemporaryDir dir;
        for (int i = 10; i < 18; i++) {
            const auto path = dir.filePath(QString("PCCloud-%1.dmp").arg(i));
            writeFile(path, "x");
            QFile file(path);
            QVERIFY(file.open(QIODevice::ReadWrite));
            file.setFileTime(QDateTime::fromSecsSinceEpoch(1000 + i), QFileDevice::FileModificationTime);
        }
        PcCloudCrash::prune(dir.path(), 2);
        QCOMPARE(QDir(dir.path()).entryList(QDir::Files, QDir::Name), (QStringList{"PCCloud-16.dmp", "PCCloud-17.dmp"}));
    }

    void shipCrashWaitsForEnrollmentAndRetries()
    {
        QTemporaryDir dir;
        QCoreApplication::setOrganizationName("PcCloudTests");
        QSettings::setDefaultFormat(QSettings::IniFormat);
        QSettings::setPath(QSettings::IniFormat, QSettings::UserScope, dir.path());
        const auto path = dir.filePath("PCCloud-9.crash-send");
        writeFile(path, "1.2.3\nloi\n\n#00 a\n");
        MockNetwork network;
        network.responses.insert("/api/v1/clients/enroll", {204, {}});
        network.responses.insert("/api/v1/hosts", {200, "[]"});
        network.responses.insert("/api/v1/clients/crashes", {503, {}});
        PcCloudClient client(nullptr, &network);
        client.shipCrash(dir.path());
        QCOMPARE(network.urls.size(), 0);
        QSignalSpy catalog(&client, &PcCloudClient::catalogReady);
        client.refreshHosts();
        QTRY_COMPARE(catalog.size(), 1);

        client.shipCrash(dir.path());
        QCOMPARE(network.urls.last().path(), QString("/api/v1/clients/crashes"));
        QVERIFY(network.tokens.last().startsWith("Bearer "));
        QTRY_VERIFY(!client.m_CrashInFlight);
        QVERIFY2(QFile::exists(path), "server lỗi thì giữ lại để gửi sau");
        network.responses.insert("/api/v1/clients/crashes", {200, {}});
        client.shipCrash(dir.path());
        QTRY_VERIFY(!client.m_CrashInFlight);
        QVERIFY(!QFile::exists(path));
    }

    // Log tập trung (giai đoạn dev, xem CLAUDE.md): shipLogs() không được gửi gì trước khi
    // thiết bị enroll xong — tránh request thất bại lặp lại vô ích mỗi lần timer chạy.
    void shipLogsDoesNothingBeforeEnrollment()
    {
        QTemporaryDir dir;
        QCoreApplication::setOrganizationName("PcCloudTests");
        QSettings::setDefaultFormat(QSettings::IniFormat);
        QSettings::setPath(QSettings::IniFormat, QSettings::UserScope, dir.path());
        MockNetwork network;
        PcCloudClient client(nullptr, &network);
        const QString marker = "marker-" + QUuid::createUuid().toString();
        PcCloudClient::queueLogLine(marker);
        client.shipLogs();
        QCoreApplication::processEvents();
        QCOMPARE(network.urls.size(), 0);

        // Dọn lại hàng đợi (static, dùng chung cả process test) để không ảnh hưởng test khác:
        // enroll xong rồi gửi lại dòng vừa queue ở trên.
        network.responses.insert("/api/v1/clients/enroll", {204, {}});
        network.responses.insert("/api/v1/hosts", {200, "[]"});
        network.responses.insert("/api/v1/clients/logs", {204, {}});
        QSignalSpy catalog(&client, &PcCloudClient::catalogReady);
        client.refreshHosts();
        QTRY_COMPARE(catalog.size(), 1);
        client.shipLogs();
        QTRY_VERIFY(network.bodies.last().contains(marker.toUtf8()));
    }

    // shipLogs() gửi đúng những dòng đã queueLogLine() lên /api/v1/clients/logs sau khi enroll
    // xong, kèm Bearer token thiết bị như các route /api/v1/* khác.
    void shipLogsSendsQueuedLines()
    {
        QTemporaryDir dir;
        QCoreApplication::setOrganizationName("PcCloudTests");
        QSettings::setDefaultFormat(QSettings::IniFormat);
        QSettings::setPath(QSettings::IniFormat, QSettings::UserScope, dir.path());
        MockNetwork network;
        network.responses.insert("/api/v1/clients/enroll", {204, {}});
        network.responses.insert("/api/v1/hosts", {200, "[]"});
        network.responses.insert("/api/v1/clients/logs", {204, {}});
        PcCloudClient client(nullptr, &network);
        QSignalSpy catalog(&client, &PcCloudClient::catalogReady);
        client.refreshHosts();
        QTRY_COMPARE(catalog.size(), 1); // chờ enroll + lấy host xong, không còn request nào đang chờ

        const QString marker = "marker-" + QUuid::createUuid().toString();
        PcCloudClient::queueLogLine(marker);
        PcCloudClient::queueLogLine("  "); // dòng trắng không được gửi
        const auto before = network.urls.size();
        client.shipLogs();
        QTRY_VERIFY(network.urls.size() > before);
        QCOMPARE(network.urls.last().path(), QString("/api/v1/clients/logs"));
        QCOMPARE(network.operations.last(), QNetworkAccessManager::PostOperation);
        QVERIFY(network.tokens.last().startsWith("Bearer "));
        QVERIFY(network.bodies.last().contains(marker.toUtf8()));
    }

    // Gửi thất bại (server lỗi/mất mạng) thì dòng log phải được giữ lại để gửi lại ở lượt sau,
    // không được mất.
    void shipLogsRequeuesOnFailure()
    {
        QTemporaryDir dir;
        QCoreApplication::setOrganizationName("PcCloudTests");
        QSettings::setDefaultFormat(QSettings::IniFormat);
        QSettings::setPath(QSettings::IniFormat, QSettings::UserScope, dir.path());
        MockNetwork network;
        network.responses.insert("/api/v1/clients/enroll", {204, {}});
        network.responses.insert("/api/v1/hosts", {200, "[]"});
        network.responses.insert("/api/v1/clients/logs", {503, {}});
        PcCloudClient client(nullptr, &network);
        QSignalSpy catalog(&client, &PcCloudClient::catalogReady);
        client.refreshHosts();
        QTRY_COMPARE(catalog.size(), 1);

        const QString marker = "marker-" + QUuid::createUuid().toString();
        PcCloudClient::queueLogLine(marker);
        auto before = network.urls.size();
        client.shipLogs();
        QTRY_VERIFY(network.urls.size() > before);
        QCOMPARE(network.urls.last().path(), QString("/api/v1/clients/logs"));
        QTRY_VERIFY(!client.m_LogShipInFlight); // chờ finished() của lượt lỗi chạy xong (re-queue)

        // phải gửi lại ở lượt sau, không bị mất dù lượt trước lỗi
        network.responses.insert("/api/v1/clients/logs", {204, {}});
        before = network.urls.size();
        client.shipLogs();
        QTRY_VERIFY(network.urls.size() > before);
        QCOMPARE(network.urls.last().path(), QString("/api/v1/clients/logs"));
        QVERIFY(network.bodies.last().contains(marker.toUtf8()));
    }

    // shipLogs() không gửi cả hàng đợi lớn trong 1 request — chia theo lô có giới hạn dòng
    // (khớp maxLinesPerDeviceLogRequest=500 ở pc-server), phần còn lại chờ lượt sau. Trước khi
    // sửa: hàng đợi vượt giới hạn server bị từ chối rồi requeue y nguyên mãi mãi — kẹt vĩnh
    // viễn, không bao giờ thu nhỏ lại được (lỗi nghiêm trọng phát hiện qua review).
    void shipLogsSendsBoundedBatch()
    {
        QTemporaryDir dir;
        QCoreApplication::setOrganizationName("PcCloudTests");
        QSettings::setDefaultFormat(QSettings::IniFormat);
        QSettings::setPath(QSettings::IniFormat, QSettings::UserScope, dir.path());
        MockNetwork network;
        network.responses.insert("/api/v1/clients/enroll", {204, {}});
        network.responses.insert("/api/v1/hosts", {200, "[]"});
        network.responses.insert("/api/v1/clients/logs", {204, {}});
        PcCloudClient client(nullptr, &network);
        QSignalSpy catalog(&client, &PcCloudClient::catalogReady);
        client.refreshHosts();
        QTRY_COMPARE(catalog.size(), 1);

        for (int i = 0; i < 700; ++i) {
            PcCloudClient::queueLogLine(QString("line-%1").arg(i));
        }
        const auto before = network.urls.size();
        client.shipLogs();
        QTRY_VERIFY(network.urls.size() > before);
        const auto sent = QJsonDocument::fromJson(network.bodies.last()).object().value("lines").toArray();
        QVERIFY2(sent.size() <= 500, "1 lô không được vượt giới hạn dòng của server");
        QVERIFY2(sent.size() < 700, "chưa gửi hết 1 lần — phần còn lại phải đợi lượt sau");

        // Lượt sau phải gửi tiếp phần còn lại (không mất, không kẹt lại ở lô đầu).
        QTRY_VERIFY(!client.m_LogShipInFlight);
        const auto beforeNext = network.urls.size();
        client.shipLogs();
        QTRY_VERIFY(network.urls.size() > beforeNext);
        const auto sentNext = QJsonDocument::fromJson(network.bodies.last()).object().value("lines").toArray();
        QVERIFY(sentNext.size() > 0);
    }

    // Server từ chối hẳn 1 lô (400/413, vd dữ liệu hỏng) — phải bỏ lô đó, không requeue y
    // nguyên để lặp lại lỗi này mãi mãi.
    void shipLogsDropsOnNonRetryableFailure()
    {
        QTemporaryDir dir;
        QCoreApplication::setOrganizationName("PcCloudTests");
        QSettings::setDefaultFormat(QSettings::IniFormat);
        QSettings::setPath(QSettings::IniFormat, QSettings::UserScope, dir.path());
        MockNetwork network;
        network.responses.insert("/api/v1/clients/enroll", {204, {}});
        network.responses.insert("/api/v1/hosts", {200, "[]"});
        network.responses.insert("/api/v1/clients/logs", {413, {}});
        PcCloudClient client(nullptr, &network);
        QSignalSpy catalog(&client, &PcCloudClient::catalogReady);
        client.refreshHosts();
        QTRY_COMPARE(catalog.size(), 1);

        const QString marker = "marker-" + QUuid::createUuid().toString();
        PcCloudClient::queueLogLine(marker);
        const auto before = network.urls.size();
        client.shipLogs();
        QTRY_VERIFY(network.urls.size() > before);
        QTRY_VERIFY(!client.m_LogShipInFlight);

        // Lượt sau không được gửi lại dòng đã bị server từ chối hẳn ở trên.
        network.responses.insert("/api/v1/clients/logs", {204, {}});
        PcCloudClient::queueLogLine("dong-khac-" + QUuid::createUuid().toString());
        const auto before2 = network.urls.size();
        client.shipLogs();
        QTRY_VERIFY(network.urls.size() > before2);
        QVERIFY(!network.bodies.last().contains(marker.toUtf8()));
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
    // Mạng Tailscale khác đang đăng nhập: phải hỏi người dùng trước khi chuyển.
    QVERIFY(pcCloudTailscaleOtherNetwork(personal, server));
    QVERIFY(!pcCloudTailscaleOtherNetwork(signedIn, server));
    QVERIFY(!pcCloudTailscaleOtherNetwork(signedOut, server));
    QVERIFY(!pcCloudTailscaleOtherNetwork(R"({"ControlURL":"","LoggedOut":false})", server));
    QVERIFY(!pcCloudTailscaleOtherNetwork("invalid JSON", server));
}

// Đang bật thì app chỉ chờ Headscale xác nhận: gọi `tailscale up` lúc này bị lỗi và app phải xin khóa mới.
void TestPcCloudEndpoint::headscaleResumeOnlyWhenSwitchedOff()
{
    QVERIFY(pcCloudTailscaleSwitchedOn(R"({"WantRunning":true})"));
    QVERIFY(!pcCloudTailscaleSwitchedOn(R"({"WantRunning":false})"));
    QVERIFY(!pcCloudTailscaleSwitchedOn(R"({})"));
    QVERIFY(!pcCloudTailscaleSwitchedOn("invalid JSON"));
}

// `tailscale up` có bất kỳ cờ nào mà thiếu một tùy chọn đang đặt (--login-server, --hostname và --unattended do agent
// đặt...) thì bị từ chối. App khi đó đăng nhập lại bằng khóa mới ở mỗi lần thuê.
void TestPcCloudEndpoint::headscaleResumeHasNoFlags()
{
    QCOMPARE(pcCloudTailscaleResumeArguments(), QStringList{"up"});
}

void TestPcCloudEndpoint::headscaleOnlineNeedsRunningAndAccepted()
{
    QVERIFY(pcCloudTailscaleOnline(R"({"BackendState":"Running","Self":{"Online":true}})"));
    QVERIFY(!pcCloudTailscaleOnline(R"({"BackendState":"Running","Self":{"Online":false}})"));
    QVERIFY(!pcCloudTailscaleOnline(R"({"BackendState":"NeedsLogin","Self":{"Online":true}})"));
    QVERIFY(!pcCloudTailscaleOnline("invalid JSON"));
}

void TestPcCloudEndpoint::rentedHostIsProbedAgainAfterATimeout()
{
    const qint64 start = 1000000;
    // Lần dò hết 5 giây: PC đang thuê được dò tiếp ngay, không chồng lên lần đang chạy.
    QVERIFY(!pcCloudProbeDue(start, start + 5000, true));
    QVERIFY(pcCloudProbeDue(start, start + 5500, true));
    // PC khác trong danh sách vẫn chờ 15 giây.
    QVERIFY(!pcCloudProbeDue(start, start + 14999, false));
    QVERIFY(pcCloudProbeDue(start, start + 15000, false));
}

// Lỗi 2026-12-26: trần tải 150 MiB nhỏ hơn bộ cài đang ghim, nên máy chưa có Tailscale không bao giờ thuê được.
void TestPcCloudEndpoint::tailscaleInstallerDownload_data()
{
    QTest::addColumn<qint64>("size");
    QTest::addColumn<int>("status");
    QTest::addColumn<QString>("error");
    // Nội dung giả nên dừng ở bước kiểm SHA-256, tức là đã tải xong.
    QTest::newRow("đúng dung lượng bản 1.106.3") << qint64(172763648) << 200 << "SHA-256";
    QTest::newRow("lớn bất thường") << qint64(2) * 1024 * 1024 * 1024 << 200 << "Không tải được";
    QTest::newRow("server lỗi") << qint64(0) << 503 << "Không tải được";
}

void TestPcCloudEndpoint::tailscaleInstallerDownload()
{
    QFETCH(qint64, size);
    QFETCH(int, status);
    QFETCH(QString, error);
    MockNetwork network;
    network.announcedSize = size;
    PcCloudClient client(nullptr, &network);
    QSignalSpy finished(&client, &PcCloudClient::tailscaleSetupFinished);
    bool installed = false;
    network.responses.insert("/stable/tailscale-setup-1.106.3-amd64.msi", {status, "không phải bộ cài"});
    client.downloadTailscaleInstaller("host", [&installed](const QByteArray&) { installed = true; });
    QTRY_COMPARE(finished.size(), 1);
    QVERIFY2(finished.first().at(1).toString().contains(error), qPrintable(finished.first().at(1).toString()));
    QVERIFY(!installed);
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
    client.m_TailscalePilotToken = QString(64, 'a');
    client.m_TailscalePilotAttempt = "pilot-attempt";
    network.responses.insert("/api/v1/pilot/hosts/host/id/headscale-key", {403, {}});
    client.requestHeadscaleKey("host/id", invalidExecutable);
    QTRY_COMPARE(finished.size(), 1);
    QCOMPARE(network.urls.last().path(QUrl::FullyEncoded), "/api/v1/pilot/hosts/host%2Fid/headscale-key");
    QCOMPARE(network.urls.last().query(), "attempt=pilot-attempt");
    QCOMPARE(network.tokens.last(), QByteArray("Bearer ") + QByteArray(64, 'a'));
    QVERIFY(client.m_TailscalePilotToken.isEmpty());

    const auto log = client.activityLog().join('\n');
    QVERIFY(!log.contains("test-single-use-key"));
    QVERIFY(!log.contains("wrong-origin-key"));
}

QTEST_GUILESS_MAIN(TestPcCloudEndpoint)
#include "tst_pccloudendpoint.moc"

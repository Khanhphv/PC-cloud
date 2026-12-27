// IT cài Tailscale: code thật của app, bộ cài thật từ pkgs.tailscale.com, Windows Installer thật.
#include "autoupdatechecker.h"
#include "pccloudclient.h"

#include <QStandardPaths>
#include <QTemporaryFile>
#include <QtTest>

QString AutoUpdateChecker::version() { return QStringLiteral("1.0.0"); }

class TestInstall : public QObject
{
    Q_OBJECT

    const QString m_Executable = QDir(qEnvironmentVariable("ProgramFiles")).filePath("Tailscale/tailscale.exe");
    PcCloudClient m_Client;

    QString install(const QString& package) // câu báo lỗi, rỗng là cài được
    {
        QSignalSpy finished(&m_Client, &PcCloudClient::tailscaleSetupFinished);
        m_Client.m_TailscaleInstallOnly = true;
        m_Client.runTailscaleInstaller("pc-1", m_Executable, package);
        return finished.wait(180000) ? finished.first().at(1).toString() : QStringLiteral("quá giờ");
    }

private slots:
    void initTestCase()
    {
#ifndef Q_OS_WIN
        QSKIP("Chỉ chạy trên Windows");
#endif
        if (qEnvironmentVariableIsEmpty("CI")) QSKIP("Cài phần mềm vào máy nên chỉ chạy trên CI");
        QStandardPaths::setTestModeEnabled(true);
        QCoreApplication::setOrganizationName("PC Cloud"); // đường dẫn có dấu cách như bản thật
        m_Client.m_TailscaleFolder = QStandardPaths::writableLocation(QStandardPaths::AppLocalDataLocation) + "/PC Cloud/tailscale-setup";
        QVERIFY(!QFile::exists(m_Executable));

        bool done = false;
        QString error;
        m_Client.fetchTailscaleInstaller([&](const QString&, const QString& message) { done = true; error = message; });
        QTRY_VERIFY_WITH_TIMEOUT(done, 240000);
        QCOMPARE(error, QString());
    }

    // Lỗi 2026-12-27: app giữ bộ cài trong QTemporaryFile, close() không đóng file thật nên msiexec trả 1619.
    // Test này giữ bằng chứng nguyên nhân: nếu nó fail (cài được) thì QTemporaryFile không phải là lý do.
    void temporaryFileIsRefused()
    {
        QFile source(QDir(m_Client.m_TailscaleFolder).filePath(PC_CLOUD_TAILSCALE_MSI));
        QVERIFY(source.open(QIODevice::ReadOnly));
        QTemporaryFile file(QDir::temp().filePath("pc-cloud-tailscale-XXXXXX.msi"));
        QVERIFY(file.open());
        const auto data = source.readAll();
        QCOMPARE(file.write(data), data.size());
        file.close();
        const auto error = install(file.fileName());
        QVERIFY2(error.contains("1619"), qPrintable(error));
        QVERIFY(!QFile::exists(m_Executable));
    }

    void installsTheDownloadedFile()
    {
        const auto package = QDir(m_Client.m_TailscaleFolder).filePath(PC_CLOUD_TAILSCALE_MSI);
        QVERIFY(QFile::exists(package));
        QCOMPARE(install(package), QString());
        QVERIFY(QFile::exists(m_Executable));
        QVERIFY(!QFile::exists(package)); // cài xong thì dọn 165 MiB
    }
};

QTEST_GUILESS_MAIN(TestInstall)
#include "tst_install.moc"

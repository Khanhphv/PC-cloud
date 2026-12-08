#include "pccloudendpoint.h"

#include <QtTest>

class TestPcCloudEndpoint : public QObject
{
    Q_OBJECT

private slots:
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

QTEST_GUILESS_MAIN(TestPcCloudEndpoint)
#include "tst_pccloudendpoint.moc"

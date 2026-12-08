#pragma once

#include <QObject>
#include <QNetworkAccessManager>
#include <QString>
#include <QVector>

struct PcCloudHost
{
    QString agentId;
    QString hostname;
    QString address;
    quint16 port = 0;
};

// Networking tới pc-server (MVP giai đoạn 1 — xem memory-bank/decisions-log.md 2026-12-04/05).
// Chỉ thay nguồn host (mDNS -> pc-server) và relay PIN pairing, không đụng tới giao thức
// Moonlight/NvHTTP/NvPairingManager hiện có.
class PcCloudClient : public QObject
{
    Q_OBJECT

public:
    explicit PcCloudClient(QObject* parent = nullptr);

    static QString serverUrl();
    static QString streamBlockReason(const QString& agentId);

    void refreshHosts();

    void pairHost(const QString& agentId, const QString& pin, const QString& name);

signals:
    void hostsReady(QVector<PcCloudHost> hosts);

    // Chỉ để log/debug — nguồn sự thật về pairing thành công vẫn là
    // ComputerManager::pairingCompleted (đi qua NvPairingManager như cũ).
    void pairRelayed(QString agentId, bool ok, QString error);

private:
    QNetworkAccessManager* m_Nam;

    // Tránh poll chồng nhau nếu pc-server trả lời chậm hơn chu kỳ timer (10s).
    bool m_RefreshInFlight = false;
};

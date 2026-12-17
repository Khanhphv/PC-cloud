#pragma once

#include <QObject>
#include <QNetworkAccessManager>
#include <QString>
#include <QVersionNumber>

class AutoUpdateChecker : public QObject
{
    Q_OBJECT
    Q_PROPERTY(QString version READ version CONSTANT)
    Q_PROPERTY(bool supported READ supported CONSTANT)
    Q_PROPERTY(QString availableVersion READ availableVersion NOTIFY changed)
    Q_PROPERTY(bool required READ required NOTIFY changed)
    Q_PROPERTY(bool busy READ busy NOTIFY changed)
    Q_PROPERTY(QString status READ status NOTIFY changed)

public:
    explicit AutoUpdateChecker(QObject* parent = nullptr);

    static QString version();
    static bool supported();
    QString availableVersion() const { return m_AvailableVersion; }
    bool required() const { return m_Required; }
    bool busy() const { return m_Busy; }
    QString status() const { return m_Status; }

    Q_INVOKABLE void start();
    Q_INVOKABLE void install();

    // Cập nhật nền: bản không bắt buộc được tải ngầm, cài khi mở app lần sau (gọi trong main()
    // trước khi hiện giao diện). Trả true nếu đã chạy trình cài → app thoát ngay.
    static bool installPendingUpdate();
    // Bản đã tải chỉ dùng khi mới hơn bản đang chạy (hàm thuần, có UT).
    static bool pendingIsNewer(const QString& pending, const QString& current)
    {
        const auto candidate = QVersionNumber::fromString(pending);
        return !pending.isEmpty() && !candidate.isNull() && QVersionNumber::fromString(current) < candidate;
    }

signals:
    void changed();

private:
    void finish(const QString& status);
    void prefetch();
    bool m_Prefetching = false;

    QNetworkAccessManager m_Network;
    QString m_AvailableVersion;
    QString m_Hash;
    QString m_Signature;
    QUrl m_URL;
    QString m_Status;
    bool m_Required = false;
    bool m_Busy = false;
};

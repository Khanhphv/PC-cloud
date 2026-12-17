#pragma once
#include <QObject>
#include <QTcpServer>
#include <QTimer>
#include <QNetworkAccessManager>
#include <QVariantMap>
#include <memory>
#include <atomic>

class PilotApi : public QObject {
    Q_OBJECT
public:
    explicit PilotApi(QObject* parent = nullptr, QNetworkAccessManager* manager = nullptr);
    Q_INVOKABLE void loginDiscord();
    Q_INVOKABLE void cancelDiscord();
    Q_INVOKABLE void request(QString action, QString token, QString attempt, QString agent = QString());
    // Nhớ đăng nhập (server giữ 30 ngày, trượt): token lưu DPAPI trong QSettings.
    Q_INVOKABLE QString savedLogin() const;
    Q_INVOKABLE void rememberLogin(QString token);
    Q_INVOKABLE void forgetLogin();
    // Đăng xuất: báo server xoá token rồi quên bản lưu.
    Q_INVOKABLE void logout(QString token);
    // SDL owns the UI thread during streaming. Submit the first frame on a worker.
    static void submitFrame(QString token, QString attempt,
                            std::shared_ptr<std::atomic<qint64>> result);
signals:
    void browserRequested(QUrl url);
    void discordFinished(QString token, QString error);
    void completed(QString action, QVariantMap state, int status);
private:
    void finishLogin(const QString& token, const QString& error);
    void acceptCallback();
    QTcpServer listener;
    QTimer loginTimeout;
    QNetworkReply* loginReply = nullptr;
    QByteArray loginState, verifier;
    QNetworkAccessManager* network;
};

#pragma once
#include <QObject>
#include <QTcpServer>
#include <QTimer>
#include <QNetworkAccessManager>
#include <QVariantMap>
#include <memory>
#include <atomic>
#include "pilotheartbeat.h"

class PilotApi : public QObject {
    Q_OBJECT
public:
    explicit PilotApi(QObject* parent = nullptr, QNetworkAccessManager* manager = nullptr);
    Q_INVOKABLE void loginDiscord();
    Q_INVOKABLE void cancelDiscord();
    // minutes > 0 khi giữ máy trả tiền (action reserve).
    Q_INVOKABLE void request(QString action, QString token, QString attempt, QString agent = QString(),
                             int minutes = 0, double price = 0);
    // Báo "Giữ máy": đã thoát stream nhưng vẫn muốn giữ PC (vẫn tính tiền).
    Q_INVOKABLE void hold(QString token, QString attempt);
    // Tiền đã trừ của một phiên trả tiền vừa dừng.
    Q_INVOKABLE void loadReceipt(QString token, QString attempt);
    Q_INVOKABLE void loadWallet(QString token);
    Q_INVOKABLE void loadTopup(QString token);
    Q_INVOKABLE void loadTopupQr(QString token, double amount);
    // Điều khoản sử dụng (công khai, không token): {version, effective, url, markdown}. Tải được thì lưu lại trên máy.
    Q_INVOKABLE void loadTerms();
    // Bản đã lưu, kèm fresh: true khi lưu chưa quá 24 giờ. Rỗng: chưa có.
    Q_INVOKABLE QVariantMap cachedTerms() const;
    // Phiên bản điều khoản đã đồng ý trên máy này (QSettings); rỗng: chưa bao giờ.
    Q_INVOKABLE QString acceptedTerms() const;
    Q_INVOKABLE void rememberTerms(QString version);
    // Các phiên đã bấm Kết thúc hoặc Hủy mà server chưa trả lời: nhớ qua lần mở app sau để gửi lại.
    // Nhiều mã vì máy dùng chung có thể còn yêu cầu của tài khoản khác.
    Q_INVOKABLE QStringList pendingEnds() const;
    Q_INVOKABLE void addPendingEnd(QString attempt);
    Q_INVOKABLE void removePendingEnd(QString attempt);
    // Nhớ đăng nhập (server giữ 30 ngày, trượt): token lưu DPAPI trong QSettings.
    Q_INVOKABLE QString savedLogin() const;
    Q_INVOKABLE void rememberLogin(QString token);
    Q_INVOKABLE void forgetLogin();
    // Đăng xuất: báo server xoá token rồi quên bản lưu. unsentEnd: phiên đã bấm Kết thúc mà server chưa
    // nhận, gửi trước khi token mất hiệu lực.
    Q_INVOKABLE void logout(QString token, QString unsentEnd = QString());
    // SDL owns the UI thread during streaming. Submit the first frame on a worker.
    static void submitFrame(QString token, QString attempt,
                            std::shared_ptr<std::atomic<qint64>> result);
    static void startHeartbeat(PilotHeartbeat& heartbeat, QString token, QString attempt);
signals:
    void browserRequested(QUrl url);
    void discordFinished(QString token, QString error);
    void completed(QString action, QVariantMap state, int status);
    void held(QString attempt, int status);
    void receiptLoaded(QString attempt, QVariantMap rental, int status);
    void walletLoaded(QVariantMap wallet);
    void topupLoaded(QVariantMap topup, int status);
    // source: data URL của ảnh, trống nếu không tải được.
    void topupQrLoaded(double amount, QString source);
    // status 200 kèm terms hợp lệ; khác 200 (0: lỗi mạng hoặc dữ liệu sai dạng) thì terms rỗng.
    void termsLoaded(QVariantMap terms, int status);
private:
    void revokeLogin(const QString& token);
    void finishLogin(const QString& token, const QString& error);
    void acceptCallback();
    QTcpServer listener;
    QTimer loginTimeout;
    QNetworkReply* loginReply = nullptr;
    QByteArray loginState, verifier;
    QNetworkAccessManager* network;
    // Token của yêu cầu gần nhất. Ví và mã nạp trả về muộn của tài khoản trước thì bỏ.
    QString account;
};

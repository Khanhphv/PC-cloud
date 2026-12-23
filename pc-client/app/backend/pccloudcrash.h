#pragma once

#include <QJsonObject>
#include <QString>

// Báo cáo crash của lần chạy trước. File do crashwriter.cpp ghi: PCCloud-<giờ Unix>.crash trong thư mục log.
// Người thuê đồng ý thì đổi đuôi thành .crash-send, PcCloudClient::shipCrash() gửi khi đã đăng ký thiết bị
// (kể cả ở lần mở app sau nếu đang mất mạng). Không đồng ý thì xóa.
class PcCloudCrash
{
public:
    // Có báo cáo chưa hỏi người thuê không.
    static bool pending(const QString& dir);
    static void answer(const QString& dir, bool send);
    // Báo cáo kế tiếp được phép gửi; path rỗng là không còn gì.
    static QJsonObject next(const QString& dir, QString* path);
    // Giữ keep file .dmp mới nhất và keep báo cáo mới nhất: app crash liên tục không được làm đầy ổ.
    static void prune(const QString& dir, int keep = 5);
};

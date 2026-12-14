// Gửi log app (đã xếp hàng qua queueLogLine(), nguồn từ logToLoggerStream() ở main.cpp) lên
// pc-server theo lô — giám sát tập trung trong giai đoạn phát triển, xem CLAUDE.md. Tách riêng
// khỏi pccloudclient.cpp (đúng 1 concern/file, giống cách pc-agent tách logship.go) nhưng vẫn
// là phần thân các hàm thành viên của PcCloudClient khai báo ở pccloudclient.h — thành viên có
// quyền truy cập private như nhau dù định nghĩa ở file nào.
#include "pccloudclient.h"

#include <QMutexLocker>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QNetworkReply>

QMutex PcCloudClient::s_LogQueueMutex;
QStringList PcCloudClient::s_LogQueue;

// Giới hạn hàng đợi cục bộ chờ gửi — nếu không enroll được/mất mạng lâu, dòng cũ nhất bị bỏ
// thay vì phình vô hạn trong RAM (giống logShipper bên pc-agent).
static const int kMaxQueuedLogLines = 2000;

// Cắt từng dòng ngay khi xếp hàng, khớp maxDeviceLogLineLen ở pc-server (device_logs.go) —
// đảm bảo 1 dòng không bao giờ một mình đã vượt kLogBatchMaxBytes bên dưới.
static const int kMaxLogLineLen = 4096;

// Giới hạn mỗi lô gửi đi 1 lần, khớp maxLinesPerDeviceLogRequest (500) và http.MaxBytesReader
// (64KB) ở pc-server: gửi hết cả hàng đợi 1 lần (cũ) khiến lô vượt giới hạn server bị từ chối
// mãi mãi rồi requeue y nguyên — kẹt vĩnh viễn, không bao giờ thu nhỏ lại được (lỗi nghiêm
// trọng đã phát hiện qua review). kLogBatchMaxBytes để dư so với 64KB cho JSON overhead/header.
static const int kLogBatchMaxLines = 500;
static const int kLogBatchMaxBytes = 48 * 1024;

void PcCloudClient::queueLogLine(const QString& line)
{
    auto trimmed = line.trimmed();
    if (trimmed.isEmpty()) {
        return;
    }
    if (trimmed.size() > kMaxLogLineLen) {
        trimmed = trimmed.left(kMaxLogLineLen);
    }
    QMutexLocker locker(&s_LogQueueMutex);
    s_LogQueue.append(trimmed);
    if (s_LogQueue.size() > kMaxQueuedLogLines) {
        s_LogQueue.removeFirst();
    }
}

void PcCloudClient::shipLogs()
{
    if (m_LogShipInFlight || !m_Enrolled) {
        return;
    }
    QStringList lines;
    {
        QMutexLocker locker(&s_LogQueueMutex);
        if (s_LogQueue.isEmpty()) {
            return;
        }
        // Lấy 1 lô có giới hạn dòng/byte từ đầu hàng đợi, để lại phần còn lại cho lượt sau —
        // không lấy cả hàng đợi 1 lần (xem lý do ở kLogBatchMaxLines/kLogBatchMaxBytes).
        int bytes = 0;
        while (!s_LogQueue.isEmpty() && lines.size() < kLogBatchMaxLines) {
            const QString& front = s_LogQueue.first();
            const int lineBytes = front.toUtf8().size() + 1;
            // Dòng đầu luôn được lấy dù 1 mình đã vượt kLogBatchMaxBytes, để lô không bao giờ
            // rỗng (không nên xảy ra vì đã cắt ở queueLogLine, nhưng không dựa vào đó).
            if (!lines.isEmpty() && bytes + lineBytes > kLogBatchMaxBytes) {
                break;
            }
            bytes += lineBytes;
            lines.append(front);
            s_LogQueue.removeFirst();
        }
    }
    m_LogShipInFlight = true;
    QJsonArray arr;
    for (const auto& l : lines) {
        arr.append(l);
    }
    auto request = deviceRequest("/api/v1/clients/logs");
    request.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");
    auto reply = m_Nam->post(request, QJsonDocument(QJsonObject{{"lines", arr}}).toJson(QJsonDocument::Compact));
    connect(reply, &QNetworkReply::finished, this, [this, reply, lines]() {
        m_LogShipInFlight = false;
        const int status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
        const bool ok = reply->error() == QNetworkReply::NoError && status == 204;
        // 400/413: server từ chối hẳn lô này (dữ liệu hỏng, hoặc vượt giới hạn dù đã tự chia ở
        // trên) — requeue y nguyên sẽ lặp lại lỗi này mãi mãi, nên bỏ lô thay vì gửi lại.
        const bool nonRetryable = status == 400 || status == 413;
        if (!ok && !nonRetryable) {
            // Gửi lại ở lượt sau — không logActivity() ở đây để tránh vòng log-gửi-log lặp lại
            // khi server đang lỗi (giống lý do refreshHosts() không log khi gọi thành công).
            QMutexLocker locker(&s_LogQueueMutex);
            for (int i = lines.size() - 1; i >= 0; --i) {
                s_LogQueue.prepend(lines.at(i));
            }
            while (s_LogQueue.size() > kMaxQueuedLogLines) {
                s_LogQueue.removeFirst(); // bỏ dòng cũ nhất trước, giữ dòng mới nhất
            }
        }
        reply->deleteLater();
    });
}

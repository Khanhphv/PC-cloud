#pragma once

#include <QJsonValue>

#include <limits>

inline quint16 parsePcCloudPort(const QJsonValue& value)
{
    const int port = value.toInt();
    if (port <= 0 || port > std::numeric_limits<quint16>::max()) {
        return 0;
    }
    return static_cast<quint16>(port);
}

// Đã tới lúc dò lại một PC chưa thấy chưa (giờ epoch ms). Một lần dò tối đa 5 giây (REQUEST_TIMEOUT_MS trong nvhttp.cpp).
// PC đang thuê (renting) được dò tiếp ngay khi lần trước hết giờ; PC khác thì thưa hơn để không chiếm QThreadPool.
inline bool pcCloudProbeDue(qint64 last, qint64 now, bool renting)
{
    return now - last >= (renting ? 5500 : 15000);
}

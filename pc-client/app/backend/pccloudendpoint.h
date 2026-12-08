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

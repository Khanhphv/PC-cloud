#pragma once

#include "nvapp.h"
#include <QVector>

// Return the app list index only when Desktop is unambiguous and launchable.
inline int pilotDesktopIndex(const QVector<NvApp>& apps, int currentGameId)
{
    int desktop = -1;
    for (int index = 0; index < apps.size(); ++index) {
        const auto& app = apps[index];
        if (app.name.compare(QStringLiteral("Desktop"), Qt::CaseInsensitive) != 0)
            continue;
        if (desktop >= 0 || app.id <= 0 || (currentGameId && currentGameId != app.id))
            return -1;
        desktop = index;
    }
    return desktop;
}

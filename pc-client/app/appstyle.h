#pragma once

#include <QString>

// Style Qt Quick Controls dùng cho toàn app PC Cloud.
inline QString pcCloudQuickStyleName() { return QStringLiteral("FluentWinUI3"); }

// Chọn style FluentWinUI3 và ép chế độ tối. Phải gọi sau khi tạo QGuiApplication và
// trước khi tạo QQmlApplicationEngine.
void applyPcCloudStyle();

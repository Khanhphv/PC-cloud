#include "appstyle.h"

#include <QGuiApplication>
#include <QQuickStyle>
#include <QStyleHints>

void applyPcCloudStyle()
{
    // FluentWinUI3 (Qt >= 6.8) cho giao diện giống app Windows 11 — client chỉ hỗ trợ
    // chính thức Windows (xem CLAUDE.md). Style này cũng chạy trên macOS khi dev.
    QQuickStyle::setStyle(pcCloudQuickStyleName());

    // Icon của app (kế thừa từ Moonlight) vẽ cho nền tối, nên luôn ép dark thay vì
    // theo theme sáng/tối của Windows. Màu accent vẫn lấy theo accent hệ thống.
    QGuiApplication::styleHints()->setColorScheme(Qt::ColorScheme::Dark);
}

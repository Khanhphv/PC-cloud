#include <QtQuickTest/quicktest.h>
#include <QQmlContext>
#include <QQmlEngine>
#include <QQuickStyle>

#include "../../app/appstyle.h"

// Chạy test QML dưới đúng style của app (FluentWinUI3 + dark, appstyle.cpp) để bắt lỗi
// màn hình Pilot không tương thích style, thay vì style mặc định của Qt.
class PilotSetup : public QObject
{
    Q_OBJECT

public slots:
    void applicationAvailable() { applyPcCloudStyle(); }

    void qmlEngineAvailable(QQmlEngine* engine)
    {
        // Module C++ giả cho tst_pilot_stream.qml (PilotApi, ComputerManager...).
        engine->addImportPath(QStringLiteral(QUICK_TEST_SOURCE_DIR "/stubs"));
        engine->rootContext()->setContextProperty("quickStyleName", QQuickStyle::name());
    }
};

QUICK_TEST_MAIN_WITH_SETUP(pilot, PilotSetup)

#include "tst_pilot_main.moc"

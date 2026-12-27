QT = core network testlib
CONFIG += c++17 console testcase release
CONFIG -= app_bundle debug_and_release

TARGET = tst_pccloudendpoint
INCLUDEPATH += ../app/backend
HEADERS += ../app/backend/pccloudendpoint.h
HEADERS += ../app/backend/pccloudtailscale.h
SOURCES += tst_pccloudendpoint.cpp

HEADERS += ../app/backend/pccloudclient.h ../app/backend/pccloudidentity.h
SOURCES += ../app/backend/pccloudclient.cpp ../app/backend/pccloudlogship.cpp
DEFINES += PC_CLOUD_SERVER_URL=\\\"https://example.test\\\"
DEFINES += PC_CLOUD_HEADSCALE_URL=\\\"https://headscale.example.test:8443\\\"

HEADERS += ../app/backend/pccloudcrash.h ../app/backend/crashwriter.h
SOURCES += ../app/backend/pccloudcrash.cpp ../app/backend/crashwriter.cpp

HEADERS += ../app/backend/termscache.h ../app/backend/pilotapi.h ../app/backend/pilotheartbeat.h
SOURCES += ../app/backend/pilotapi.cpp

HEADERS += ../app/backend/updatecommand.h

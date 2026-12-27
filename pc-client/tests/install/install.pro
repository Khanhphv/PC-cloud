# Bài IT cài Tailscale bằng Windows Installer thật (xem tst_install.cpp). Chỉ chạy trên CI Windows, không nằm trong
# pc-client-tests.pro vì cài phần mềm vào máy.
QT = core network testlib
CONFIG += c++17 console testcase release
CONFIG -= app_bundle debug_and_release
TARGET = tst_install
APP = ../../app/backend
INCLUDEPATH += $$APP
DEFINES += PC_CLOUD_VERSION=\\\"1.0.0\\\" PC_CLOUD_UPDATE_KEY=\\\"\\\" PC_CLOUD_SERVER_URL=\\\"https://example.test\\\"
SOURCES += tst_install.cpp $$APP/pccloudclient.cpp $$APP/pccloudlogship.cpp
HEADERS += $$APP/pccloudclient.h $$APP/pccloudtailscale.h

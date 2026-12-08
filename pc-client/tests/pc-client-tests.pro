QT = core testlib
CONFIG += c++17 console testcase release
CONFIG -= app_bundle debug_and_release

TARGET = tst_pccloudendpoint
INCLUDEPATH += ../app/backend
HEADERS += ../app/backend/pccloudendpoint.h
SOURCES += tst_pccloudendpoint.cpp

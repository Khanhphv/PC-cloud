QT += qmltest quickcontrols2
CONFIG += c++17 console testcase release
CONFIG -= app_bundle debug_and_release
TARGET = tst_pilot
HEADERS += ../../app/appstyle.h
SOURCES += tst_pilot_main.cpp ../../app/appstyle.cpp
CONFIG += qmltestcase

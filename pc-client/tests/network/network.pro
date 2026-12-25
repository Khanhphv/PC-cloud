# Bài IT mạng (xem README.md): code thật của app, Tailscale và Headscale thật. Chỉ build trong Docker (Linux).
QT = core gui network qml testlib
CONFIG += c++17 console release link_pkgconfig
CONFIG -= app_bundle debug_and_release
TARGET = tst_network
PKGCONFIG += openssl sdl2

APP = ../../app
COMMON = ../../moonlight-common-c
MDNS = ../../qmdnsengine
INCLUDEPATH += $$APP $$APP/backend $$COMMON/moonlight-common-c/src $$MDNS/qmdnsengine/src/include $$MDNS
LIBS += -L$$(IT_LIBS) -lmoonlight-common-c -lqmdnsengine
PRE_TARGETDEPS += $$(IT_LIBS)/libmoonlight-common-c.a $$(IT_LIBS)/libqmdnsengine.a

DEFINES += PC_CLOUD_VERSION=\\\"1.0.0\\\" PC_CLOUD_UPDATE_KEY=\\\"\\\" \
    PC_CLOUD_SERVER_URL=\\\"https://server.test:9443\\\" \
    PC_CLOUD_HEADSCALE_URL=\\\"https://headscale.test:8443\\\"

SOURCES += tst_network.cpp
BACKEND = nvaddress nvapp identitymanager nvcomputer nvhttp nvpairingmanager computermanager \
    pccloudclient pccloudlogship pccloudcrash crashwriter boxartmanager autoupdatechecker
for(name, BACKEND) {
    SOURCES += $$APP/backend/$${name}.cpp
    HEADERS += $$APP/backend/$${name}.h
}
SOURCES += $$APP/settings/compatfetcher.cpp $$APP/settings/streamingpreferences.cpp $$APP/path.cpp $$APP/wm.cpp
HEADERS += $$APP/settings/compatfetcher.h $$APP/settings/streamingpreferences.h $$APP/path.h

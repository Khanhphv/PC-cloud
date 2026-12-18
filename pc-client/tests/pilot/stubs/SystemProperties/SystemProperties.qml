pragma Singleton
import QtQuick 2.15

QtObject {
    property string versionString: "0.0.0"
    property bool hasHardwareAcceleration: true
    signal maximumResolutionChanged()
    function getNativeResolution(index) { return Qt.rect(0, 0, 1920, 1080) }
    function getRefreshRate(index) { return 144 }
}

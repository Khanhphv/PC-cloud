pragma Singleton
import QtQuick 2.15

// Bản giả cho test: ghi lại lời gọi, test tự phát tín hiệu trả lời.
QtObject {
    property var api: null
    property var model: null
    property int setups: 0
    // Phần PilotApi giả nhớ qua lần mở app sau.
    // Các mã nối bằng dấu phẩy.
    property string pendingEnd: ""
    property string savedLogin: ""
    property string termsAccepted: ""
    property bool cloudTailscaleSetupAvailable: true
    signal cloudTailscaleSwitchNeeded(string agent)
    signal cloudTailscaleSetupFinished(string agent, string error)
    function reset() { setups = 0; pendingEnd = ""; savedLogin = ""; termsAccepted = "" }
    function cloudTailscaleInstalled() { return true }
    function setupPilotTailscale(agent, token, attempt, allowSwitch) { setups++ }
    function setPilotPair(token, attempt) {}
    function loadPilotHost(host) {}
}

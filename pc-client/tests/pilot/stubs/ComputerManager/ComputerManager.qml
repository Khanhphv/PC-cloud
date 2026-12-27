pragma Singleton
import QtQuick 2.15

// Bản giả cho test: ghi lại lời gọi, test tự phát tín hiệu trả lời.
QtObject {
    property var api: null
    property var model: null
    property int setups: 0
    property int installs: 0
    // Phần PilotApi giả nhớ qua lần mở app sau.
    // Các mã nối bằng dấu phẩy.
    property string pendingEnd: ""
    property string savedLogin: ""
    property string termsAccepted: ""
    property var keptTerms: ({})
    property bool cloudTailscaleSetupAvailable: true
    signal cloudTailscaleSwitchNeeded(string agent)
    signal cloudTailscaleSetupFinished(string agent, string error)
    property bool crashed: false
    property var crashAnswers: []
    function crashPending() { return crashed }
    function answerCrash(send) { crashAnswers = crashAnswers.concat([send]); crashed = false }
    function reset() { tailscaleInstalled = true; crashed = false; crashAnswers = []; setups = 0; installs = 0; probes = []; pendingEnd = ""; savedLogin = ""; termsAccepted = ""; keptTerms = {} }
    property bool tailscaleInstalled: true
    function cloudTailscaleInstalled() { return tailscaleInstalled }
    function installPilotTailscale(agent) { installs++ }
    function setupPilotTailscale(agent, token, attempt, allowSwitch) { setups++ }
    function setPilotPair(token, attempt) {}
    property var probes: [] // mã PC của từng lần app yêu cầu dò
    function loadPilotHost(host) { probes = probes.concat([host.agent_id]) }
}

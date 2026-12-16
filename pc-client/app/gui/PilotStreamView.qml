import QtQuick 2.15
import PilotApi 1.0
import ComputerManager 1.0
import ComputerModel 1.0

PilotView {
    id: page
    serverBacked: true
    onDiscordRequested: {
        notice = ""
        catalog = "authenticating"
        api.loginDiscord()
    }
    onDiscordCancelled: api.cancelDiscord()
    onLookupRequested: api.request("", credential, "")
    onDesktopRequested: {
        launchError = ""
        networkReadyFor = ""
        catalog = "loading"
        api.request(attempt ? "resume" : "reserve", credential, attempt, pcName)
    }
    PilotApi {
        id: api
        onBrowserRequested: function(url) {
            if (!Qt.openUrlExternally(url))
                api.cancelDiscord()
        }
        onDiscordFinished: function(token, error) {
            page.credential = token
            if (error) {
                page.catalog = "signedOut"
                page.notice = error
            } else {
                page.login()
            }
        }
        onCompleted: function(action, state, status) {
            if (action && status === 409) {
                page.notice = qsTr("PC hoặc phiên vừa thay đổi. Đang làm mới danh sách.")
                page.reload()
                return
            }
            if (status !== 200 || !page.applyRemote(state, Date.now())) {
                page.session = "none"
                page.deadline = 0
                page.attempt = ""
                page.notice = status === 401 || status === 403 ? qsTr("Tài khoản hoặc lượt thử không hợp lệ.") :
                              status === 410 ? qsTr("Phiên đã hết hạn.") : qsTr("Không truy cập được phiên. Hãy tải lại.")
                page.catalog = status === 401 || status === 403 ? "signedOut" : "error"
                return
            }
            if (!page.launchError)
                page.notice = ""
            if (action && state.host && (page.session === "pending" || page.session === "disconnected"))
                page.prepareHost(state.host)
        }
    }
    property var networkHost: null
    Connections {
        target: ComputerManager
        function onCloudTailscaleSetupFinished(agent, error) {
            if (!page.networkHost || agent !== page.networkHost.agent_id)
                return
            page.networkHost = null
            if (error) {
                page.failLaunch(error)
                return
            }
            // Revalidate the lease after setup, which can include a Windows install.
            page.catalog = "loading"
            page.networkReadyFor = page.attempt
            api.request("resume", page.credential, page.attempt, page.pcName)
        }
    }
    property string networkReadyFor: ""
    function prepareHost(host) {
        session = "connecting"
        if (host.connect_mode === "tailscale" && networkReadyFor !== attempt &&
                ComputerManager.cloudTailscaleSetupAvailable) {
            networkHost = host
            notice = qsTr("Đang thiết lập Tailscale cho PC này…")
            ComputerManager.setupPilotTailscale(pcName, credential, attempt)
            return
        }
        ComputerManager.loadPilotHost(host)
        openDesktop()
    }

    property double discoveryLimit: 0
    Timer {
        id: discovery
        interval: 500
        onTriggered: page.openDesktop()
    }
    property bool pairing: false
    Timer {
        interval: 1000
        repeat: true
        running: page.catalog === "ready" && (page.session === "arming" || page.session === "committing")
        onTriggered: {
            page.catalog = "loading"
            api.request("resume", page.credential, page.attempt, page.pcName)
        }
    }
    ComputerModel {
        id: computers
        Component.onCompleted: initialize(ComputerManager)
        onCloudPairCompleted: function(agent,error) {
            if (!page.pairing || agent !== page.pcName) return
            page.pairing = false
            ComputerManager.setPilotPair("", "")
            if (error) { page.notice = error; page.failLaunch(); return }
            page.launchDesktop()
        }
    }
    function openDesktop() {
        var row = computers.indexOfAgent(pcName)
        if (row < 0) {
            if (!discoveryLimit) discoveryLimit = Date.now() + 15000
            if (Date.now() < discoveryLimit) { discovery.restart(); return }
            discoveryLimit = 0
            notice = qsTr("Không tìm thấy host qua đường kết nối đã đăng ký.")
            failLaunch()
            return
        }
        discoveryLimit = 0
        if (!deadline || !computers.isPaired(row)) {
            ComputerManager.setPilotPair(credential, attempt)
            pairing = computers.pairComputerViaPcCloud(row, computers.generatePinString())
            if (pairing) {
                session = "connecting"
                return
            }
            ComputerManager.setPilotPair("", "")
            notice = qsTr("Chưa bắt đầu được ghép nối với PC.")
            failLaunch()
            return
        }
        launchDesktop()
    }
    property string launchError: ""
    function failLaunch(message) {
        launchError = message || notice
        notice = launchError
        if (!deadline) { catalog = "loading"; api.request("cancel", credential, attempt, pcName) }
        else reload()
    }
    function launchDesktop() {
        var desktop = computers.createPilotDesktop(pcName, deadline)
        if (!desktop) {
            notice = qsTr("Kiểm tra ID agent, kết nối, ghép nối và mục Desktop duy nhất trên host.")
            failLaunch()
            return
        }
        session = "connecting"
        desktop.setPilotAttempt(credential, attempt)
        stackView.push("qrc:/gui/StreamSegue.qml", {
            session: desktop, appName: "Desktop", pilotPage: page
        })
    }
}

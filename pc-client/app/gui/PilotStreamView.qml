import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Window 2.15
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
    onLogoutRequested: {
        api.logout(credential)
        credential = ""
        offers = []
        session = "none"
        attempt = ""
        deadline = 0
        catalog = "signedOut"
        notice = ""
    }
    onEndRequested: {
        catalog = "loading"
        api.request("end", credential, attempt, pcName)
    }
    // Mở app: dùng lại đăng nhập đã nhớ (server giữ 30 ngày), khỏi bấm Discord mỗi lần.
    Component.onCompleted: {
        var saved = api.savedLogin()
        if (saved) {
            credential = saved
            login()
        }
    }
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
                api.rememberLogin(token)
                // Đăng nhập xong trên trình duyệt: kéo app lên trước.
                var w = page.Window.window
                if (w) {
                    w.show()
                    w.raise()
                    w.requestActivate()
                }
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
                if (status === 401) {
                    // Token hết hạn/bị thu hồi: quên bản lưu, mời đăng nhập lại.
                    api.forgetLogin()
                    page.credential = ""
                }
                page.notice = status === 401 ? qsTr("Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại.") :
                              status === 403 ? qsTr("Tài khoản chưa được cấp lượt thuê. Liên hệ quản trị PC Cloud.") :
                              status === 410 ? qsTr("Hết giờ thuê.") : qsTr("Không kết nối được tới PC Cloud. Kiểm tra mạng rồi bấm Thử lại.")
                page.catalog = status === 401 || status === 403 ? "signedOut" : "error"
                return
            }
            if (action === "end") {
                page.notice = qsTr("Đã kết thúc phiên và trả PC. Cảm ơn bạn!")
                page.reload()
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
        function onCloudTailscaleSwitchNeeded(agent) {
            if (!page.networkHost || agent !== page.networkHost.agent_id)
                return
            switchDialog.open()
        }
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
            if (!ComputerManager.cloudTailscaleInstalled()) {
                // Báo trước hộp UAC của Windows thay vì để người thuê bất ngờ.
                installDialog.open()
                return
            }
            startNetworkSetup(false)
            return
        }
        ComputerManager.loadPilotHost(host)
        openDesktop()
    }

    function startNetworkSetup(allowSwitch) {
        notice = qsTr("Đang thiết lập kết nối riêng tới PC này…")
        ComputerManager.setupPilotTailscale(pcName, credential, attempt, allowSwitch)
    }
    function cancelNetworkSetup(message) {
        networkHost = null
        failLaunch(message)
    }
    Dialog {
        id: installDialog
        anchors.centerIn: parent
        modal: true
        title: qsTr("Cài thành phần kết nối")
        standardButtons: Dialog.Ok | Dialog.Cancel
        Label {
            width: 420
            wrapMode: Text.Wrap
            text: qsTr("PC này cần Tailscale để kết nối trực tiếp. PC Cloud sẽ tự tải và cài (khoảng 1 phút). Khi Windows hỏi quyền, hãy bấm Yes.")
        }
        onAccepted: page.startNetworkSetup(false)
        onRejected: page.cancelNetworkSetup(qsTr("Chưa cài Tailscale nên chưa kết nối được PC này."))
    }
    Dialog {
        id: switchDialog
        anchors.centerIn: parent
        modal: true
        title: qsTr("Chuyển mạng Tailscale?")
        standardButtons: Dialog.Yes | Dialog.No
        Label {
            width: 420
            wrapMode: Text.Wrap
            text: qsTr("Tailscale trên máy bạn đang đăng nhập một mạng khác. Để chơi, PC Cloud cần chuyển Tailscale sang mạng PC Cloud. Chơi xong, mở Tailscale để chuyển lại mạng cũ.")
        }
        onAccepted: page.startNetworkSetup(true)
        onRejected: page.cancelNetworkSetup(qsTr("Đã giữ nguyên mạng Tailscale hiện tại nên chưa kết nối được PC này."))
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
            notice = qsTr("Không kết nối được tới PC. Hãy thử lại sau ít phút.")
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
            notice = qsTr("Chưa kết nối được với PC. Hãy thử lại.")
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
            notice = qsTr("Không mở được màn hình của PC. Hãy thử lại hoặc chọn PC khác.")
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

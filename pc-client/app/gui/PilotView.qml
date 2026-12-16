import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

Page {
    id: pilot
    objectName: qsTr("PC Cloud · Pilot giả lập")
    property string catalog: "signedOut"
    property string session: "none"
    property bool available: true
    property bool hasGrant: true
    property double deadline: 0
    property int remaining: 0
    property string notice: ""
    property string pcName: "PC Studio 01"

    property bool serverBacked: false
    property var offers: []
    property string attempt: ""
    property string credential: ""
    signal discordRequested()
    signal discordCancelled()
    signal lookupRequested()
    signal desktopRequested()

    function applyRemote(state, now) {
        if (state.offers !== undefined)
            offers = state.offers
        if (state.status === "empty") {
            session = "none"
            attempt = ""
            deadline = 0
            available = false
            hasGrant = false
            catalog = offers.length ? "ready" : "empty"
            return true
        }
        if (!state.agent || ["available", "pending", "active", "expired", "arming", "committing", "cleanup"].indexOf(state.status) < 0)
            return false
        if (state.status !== "available" && !state.attempt)
            return false
        if (state.status === "active" && !(state.deadline > 0))
            return false
        pcName = state.agent
        attempt = state.attempt || ""
        deadline = state.deadline || 0
        available = state.status === "available"
        hasGrant = available || state.status === "pending"
        catalog = "ready"
        session = available ? "none" : state.status === "pending" ? "pending" :
                  state.status === "expired" ? "expired" : "disconnected"
        if (["arming","committing","cleanup"].indexOf(state.status)>=0) session=state.status
        if (session === "disconnected")
            tick(now)
        return true
    }

    function login() {
        reload()
    }
    function reload() {
        catalog = "loading"
        if (serverBacked)
            lookupRequested()
        else
            loadTimer.restart()
    }
    function finishLoad(result) {
        loadTimer.stop()
        catalog = result || "ready"
    }
    function startTrial(result) {
        if (catalog !== "ready" || !available || !hasGrant)
            return
        if (result === "denied") {
            hasGrant = false
            notice = qsTr("Quyền thuê đã bị thu hồi.")
            return
        }
        available = false
        if (result === "busy") {
            notice = qsTr("PC vừa có người giữ.")
            return
        }
        session = "connecting"
        desktopRequested()
    }
    function reserveOffer(index) {
        if (catalog !== "ready" || index < 0 || index >= offers.length || offers[index].minutes <= 0 ||
                (session !== "none" && session !== "expired"))
            return
        pcName = offers[index].agent
        attempt = ""
        deadline = 0
        session = "connecting"
        desktopRequested()
    }
    function tick(now) {
        remaining = Math.max(0, Math.ceil((deadline - now) / 1000))
        if (remaining === 0) {
            session = "expired"
        }
    }
    function streamEnded(end, now) {
        if (end > 0) {
            deadline = end
            hasGrant = false
            session = "disconnected"
            tick(now)
        } else {
            launchFailed()
        }
    }
    function reconnect(now) {
        if (session === "pending") {
            session = "connecting"
            desktopRequested()
            return
        }
        if (session !== "disconnected")
            return
        tick(now)
        if (remaining > 0) {
            session = "connecting"
            desktopRequested()
        }
    }
    function launchFailed() {
        if (session === "connecting" && !deadline) {
            session = "failed"
        }
    }

    Timer { id: loadTimer; interval: 450; onTriggered: pilot.finishLoad() }
    Timer {
        interval: 250
        repeat: true
        running: pilot.deadline > 0 && pilot.session !== "expired"
        onTriggered: pilot.tick(Date.now())
    }

    ColumnLayout {
        anchors.centerIn: parent
        spacing: 12
        Button {
            visible: pilot.catalog === "signedOut"
            text: qsTr("Đăng nhập Discord")
            onClicked: pilot.serverBacked ? pilot.discordRequested() : pilot.login()
        }
        Button {
            visible: pilot.catalog === "authenticating"
            text: qsTr("Đang chờ Discord · Hủy")
            onClicked: pilot.discordCancelled()
        }
        Label {
            visible: pilot.catalog !== "signedOut"
            text: qsTr("PC đang cho thuê")
            font.bold: true
        }
        Label {
            visible: pilot.catalog === "loading" || pilot.catalog === "empty" || pilot.catalog === "error"
            text: pilot.catalog === "loading" ? qsTr("Đang tải…") :
                  pilot.catalog === "error" ? qsTr("Không tải được danh sách PC.") : qsTr("Chưa có PC trống.")
        }
        Button { visible: pilot.catalog === "error"; text: qsTr("Thử lại"); onClicked: pilot.reload() }
        RowLayout {
            visible: !pilot.serverBacked && pilot.catalog === "ready" && pilot.available
            Label { text: pilot.serverBacked ? pilot.pcName : pilot.pcName + qsTr(" · Lượt thử 10 phút") }
            Button { text: qsTr("Thử ngay"); enabled: pilot.hasGrant; onClicked: pilot.startTrial() }
        }
        RowLayout {
            visible: pilot.serverBacked && pilot.catalog === "ready" && pilot.offers.length > 0
            ComboBox {
                id: offerPicker
                model: pilot.offers
                textRole: "name"
                Accessible.name: qsTr("PC được cấp lượt")
            }
            Label { text: offerPicker.currentIndex >= 0 && offerPicker.currentIndex < pilot.offers.length ?
                              qsTr("%1 VND/giờ").arg(pilot.offers[offerPicker.currentIndex].price) : "" }
            Label { text: offerPicker.currentIndex >= 0 && offerPicker.currentIndex < pilot.offers.length ?
                              (pilot.offers[offerPicker.currentIndex].minutes > 0 ? qsTr("%1 phút").arg(pilot.offers[offerPicker.currentIndex].minutes) : qsTr("Chưa có lượt thử")) : "" }
            Button {
                text: qsTr("Thử ngay")
                enabled: offerPicker.currentIndex >= 0 && offerPicker.currentIndex < pilot.offers.length && pilot.offers[offerPicker.currentIndex].minutes > 0 && (pilot.session === "none" || pilot.session === "expired")
                onClicked: pilot.reserveOffer(offerPicker.currentIndex)
            }
        }
        Label {
            visible: pilot.serverBacked && pilot.catalog === "ready" && pilot.offers.length === 0 && pilot.session === "none"
            text: qsTr("Chưa có PC trống với lượt thử khả dụng.")
        }
        Button {
            visible: pilot.serverBacked && (pilot.catalog === "ready" || pilot.catalog === "empty")
            text: qsTr("Làm mới")
            onClicked: pilot.reload()
        }
        Label { visible: !pilot.serverBacked && pilot.catalog === "ready"; text: qsTr("PC Studio 02 · Bạn chưa được cấp lượt thử.") }
        Label { visible: pilot.notice.length > 0; text: pilot.notice }
        Label { visible: pilot.session !== "none"; text: qsTr("Phiên của bạn") + " · " + pilot.pcName; font.bold: true }
        Label {
            visible: pilot.session !== "none"
            text: {
                switch (pilot.session) {
                case "arming": return qsTr("Host đang cài hạn chờ kết nối…")
                case "committing": return qsTr("Host đang xác nhận hạn phiên…")
                case "cleanup": return qsTr("PC đang chờ bàn giao.")
                case "pending": return qsTr("Đang chờ khung hình đầu.")
                case "connecting": return qsTr("Đang kết nối Desktop…")
                case "expired": return qsTr("Phiên đã hết hạn.")
                case "failed": return qsTr("Mở Desktop thất bại. Lượt thử được giữ lại, PC đang chờ dọn.")
                case "disconnected": return qsTr("Mất kết nối · Còn %1 giây").arg(pilot.remaining)
                default: return ""
                }
            }
        }
        Button { visible: pilot.catalog === "ready" && (pilot.session === "disconnected" || pilot.session === "pending"); text: qsTr("Kết nối lại"); onClicked: pilot.reconnect(Date.now()) }
    }
}

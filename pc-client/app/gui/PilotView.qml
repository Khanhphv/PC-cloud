import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

Page {
    id: pilot
    objectName: qsTr("PC Cloud")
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
    signal logoutRequested()
    signal endRequested()

    // Hiển thị thẻ PC (hàm thuần để test).
    function pingText(rtt) {
        return rtt === null || rtt === undefined || rtt < 0 ? "" : qsTr("Độ trễ ~%1 ms").arg(Math.round(rtt))
    }
    function priceText(price) {
        return price > 0 ? qsTr("%1 đ/giờ").arg(Number(price).toLocaleString(Qt.locale("vi_VN"), "f", 0)) : qsTr("Miễn phí")
    }
    function trialText(minutes) {
        return minutes > 0 ? qsTr("Lượt thử %1 phút").arg(minutes) : qsTr("Đã dùng hết lượt thử")
    }
    function canPlay(index) {
        return catalog === "ready" && index >= 0 && index < offers.length && offers[index].minutes > 0 &&
               (session === "none" || session === "expired")
    }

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
    function remainingText(seconds) {
        var m = Math.floor(seconds / 60), s = seconds % 60
        return m > 0 ? qsTr("%1 phút %2 giây").arg(m).arg(s) : qsTr("%1 giây").arg(s)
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
    // Danh sách PC tự làm mới khi đang chọn máy.
    Timer {
        interval: 15000
        repeat: true
        running: pilot.serverBacked && pilot.visible && pilot.catalog === "ready" &&
                 (pilot.session === "none" || pilot.session === "expired" || pilot.session === "cleanup")
        // Làm mới ngầm (không về "Đang tải…") để thẻ PC không nháy.
        onTriggered: pilot.lookupRequested()
    }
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
            text: qsTr("Đăng nhập bằng Discord")
            highlighted: true
            Layout.alignment: Qt.AlignHCenter
            onClicked: pilot.serverBacked ? pilot.discordRequested() : pilot.login()
        }
        Button {
            visible: pilot.catalog === "authenticating"
            text: qsTr("Đang chờ đăng nhập trên trình duyệt · Hủy")
            Layout.alignment: Qt.AlignHCenter
            onClicked: pilot.discordCancelled()
        }
        Label {
            visible: pilot.catalog === "signedOut" || pilot.catalog === "authenticating"
            text: qsTr("Thuê PC chơi game từ xa")
            font.pointSize: 18
            font.bold: true
            Layout.alignment: Qt.AlignHCenter
        }
        Label {
            visible: pilot.catalog !== "signedOut" && pilot.catalog !== "authenticating"
            text: qsTr("Chọn PC để chơi")
            font.pointSize: 16
            font.bold: true
        }
        Label {
            visible: pilot.catalog === "loading" || pilot.catalog === "empty" || pilot.catalog === "error"
            text: pilot.catalog === "loading" ? qsTr("Đang tải…") :
                  pilot.catalog === "error" ? qsTr("Không tải được danh sách PC. Kiểm tra mạng rồi thử lại.") : qsTr("Hiện chưa có PC trống.")
        }
        Button { visible: pilot.catalog === "error"; text: qsTr("Thử lại"); onClicked: pilot.reload() }
        RowLayout {
            visible: !pilot.serverBacked && pilot.catalog === "ready" && pilot.available
            Label { text: pilot.serverBacked ? pilot.pcName : pilot.pcName + qsTr(" · Lượt thử 10 phút") }
            Button { text: qsTr("Thử ngay"); enabled: pilot.hasGrant; onClicked: pilot.startTrial() }
        }
        Flow {
            id: offerCards
            visible: pilot.serverBacked && pilot.catalog === "ready" && pilot.offers.length > 0
            Layout.maximumWidth: Math.min(pilot.width - 40, 3 * 280 + 2 * spacing)
            Layout.preferredWidth: Layout.maximumWidth
            spacing: 12
            Repeater {
                model: pilot.offers
                delegate: Frame {
                    required property var modelData
                    required property int index
                    width: 280
                    ColumnLayout {
                        anchors.fill: parent
                        spacing: 6
                        Label { text: modelData.name; font.bold: true; font.pointSize: 13; elide: Text.ElideRight; Layout.fillWidth: true }
                        Label { text: modelData.gpu || qsTr("GPU chưa rõ"); opacity: 0.8; elide: Text.ElideRight; Layout.fillWidth: true }
                        Label { visible: text.length > 0; text: pilot.pingText(modelData.rtt_ms); opacity: 0.8 }
                        Label { text: pilot.priceText(modelData.price) + " · " + pilot.trialText(modelData.minutes) }
                        Button {
                            Layout.fillWidth: true
                            highlighted: true
                            text: qsTr("Chơi ngay")
                            enabled: pilot.canPlay(index)
                            onClicked: pilot.reserveOffer(index)
                        }
                    }
                }
            }
        }
        Label {
            visible: pilot.serverBacked && pilot.catalog === "ready" && pilot.offers.length === 0 && pilot.session === "none"
            text: qsTr("Hiện chưa có PC trống. Danh sách tự làm mới mỗi 15 giây.")
        }
        RowLayout {
            visible: pilot.serverBacked && pilot.catalog !== "signedOut" && pilot.catalog !== "authenticating"
            Button {
                visible: pilot.catalog === "ready" || pilot.catalog === "empty"
                text: qsTr("Làm mới")
                onClicked: pilot.reload()
            }
            Button {
                text: qsTr("Đăng xuất")
                flat: true
                onClicked: pilot.logoutRequested()
            }
        }
        Label { visible: !pilot.serverBacked && pilot.catalog === "ready"; text: qsTr("PC Studio 02 · Bạn chưa được cấp lượt thử.") }
        Label { visible: pilot.notice.length > 0; text: pilot.notice; wrapMode: Text.Wrap; Layout.maximumWidth: 560 }
        Label { visible: pilot.session !== "none"; text: qsTr("Phiên của bạn") + " · " + pilot.pcName; font.bold: true }
        Label {
            visible: pilot.session !== "none"
            text: {
                switch (pilot.session) {
                case "arming": return qsTr("Đang chuẩn bị PC…")
                case "committing": return qsTr("Đang bắt đầu tính giờ…")
                case "cleanup": return qsTr("Phiên đã kết thúc. PC đang được dọn cho người sau.")
                case "pending": return qsTr("PC đã sẵn sàng, đang chờ hình đầu tiên.")
                case "connecting": return qsTr("Đang kết nối tới PC…")
                case "expired": return qsTr("Hết giờ thuê. Cảm ơn bạn đã dùng PC Cloud!")
                case "failed": return qsTr("Không mở được màn hình PC. Lượt thử vẫn được giữ, hãy thử lại sau ít phút.")
                case "disconnected": return qsTr("Đã thoát stream · Còn %1").arg(pilot.remainingText(pilot.remaining))
                default: return ""
                }
            }
        }
        RowLayout {
            visible: pilot.catalog === "ready" && (pilot.session === "disconnected" || pilot.session === "pending")
            Button { text: qsTr("Tiếp tục chơi"); highlighted: true; onClicked: pilot.reconnect(Date.now()) }
            Button { visible: pilot.serverBacked; text: qsTr("Kết thúc phiên"); onClicked: endDialog.open() }
        }
        Label {
            visible: pilot.serverBacked && pilot.session !== "none"
            text: qsTr("Trong lúc chơi: Ctrl+Alt+Shift+T xem giờ còn lại, Ctrl+Alt+Shift+Q thoát stream.")
            opacity: 0.7
            font.pointSize: 9
        }
    }

    Dialog {
        id: endDialog
        anchors.centerIn: parent
        modal: true
        title: qsTr("Kết thúc phiên?")
        standardButtons: Dialog.Yes | Dialog.No
        Label { text: qsTr("PC sẽ được trả ngay, thời gian còn lại không giữ được.") }
        onAccepted: pilot.endRequested()
    }
}

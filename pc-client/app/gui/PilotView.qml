import QtQuick 2.15
import QtQuick.Controls 2.15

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
    // pcName là mã agent (dùng gọi API); pcTitle là tên hiển thị.
    property string pcName: "PC Studio 01"
    property string pcTitle: pcName
    property int minutes: 0
    // Lượt thử tự động server báo: "" (server cũ) | closed | available | reserved | cleanup | used.
    property string trial: ""
    // Kết quả kiểm tra máy ở màn chào: [{label, value, ok, optional}], PilotStreamView điền.
    property var checks: []
    property string version: ""
    // Bước kết nối đang làm: reserve | network | pair | frame.
    property string connectStage: "reserve"
    property string sortKey: "ping"
    property string errorDetail: ""
    // Lần kết nối app thấy còn sống: hết giờ thì hiện màn "Hết giờ thuê".
    // Lượt đã hết từ lần mở app trước thì không hiện lại.
    property string liveAttempt: ""

    // Màn đang hiện, suy ra từ trạng thái (không lưu riêng để khỏi lệch).
    readonly property string view: {
        if (catalog === "signedOut" || catalog === "authenticating")
            return "welcome"
        if (session === "connecting" || session === "arming" || session === "committing")
            return "connect"
        if (session === "pending" || session === "disconnected")
            return "session"
        if (session === "expired" && attempt !== "" && attempt === liveAttempt)
            return "ended"
        return "offers"
    }
    readonly property var order: sortedOrder(offers, sortKey)
    // Cam của web (theme.ts, signal.4), bậc sáng hơn cho chữ trên nền tối. Nút chính theo palette ở main.qml.
    readonly property color accent: "#ff7d47"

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
    signal cancelRequested()

    // Hiển thị thẻ PC (hàm thuần để test).
    function pingText(rtt) {
        return rtt === null || rtt === undefined || rtt < 0 ? "" : qsTr("~%1 ms").arg(Math.round(rtt))
    }
    function pingColor(rtt) {
        return rtt < 30 ? "#6ccb5f" : rtt <= 60 ? "#fce100" : "#ff99a4"
    }
    function ramText(mb) {
        return mb > 0 ? qsTr("%1 GB RAM").arg(Math.round(mb / 1024)) : ""
    }
    // Thứ tự hiện thẻ (chỉ số trong offers). PC chưa đo được độ trễ xếp cuối.
    function sortedOrder(list, key) {
        function value(offer) {
            if (key === "price")
                return offer.price || 0
            return offer.rtt_ms === null || offer.rtt_ms === undefined || offer.rtt_ms < 0 ? Infinity : offer.rtt_ms
        }
        var result = []
        for (var i = 0; i < list.length; i++)
            result.push(i)
        return result.sort(function(a, b) {
            var x = value(list[a]), y = value(list[b])
            return x === y ? a - b : x < y ? -1 : 1
        })
    }
    function clockText(seconds) {
        function two(n) { return n < 10 ? "0" + n : String(n) }
        var h = Math.floor(seconds / 3600), m = Math.floor(seconds / 60) % 60
        return (h ? h + ":" + two(m) : String(m)) + ":" + two(seconds % 60)
    }
    function connectStep(session, stage) {
        if (session === "arming")
            return 0
        if (session === "committing")
            return 3
        return Math.max(0, ["reserve", "network", "pair", "frame"].indexOf(stage))
    }
    // Phải giữ được máy rồi (có mã lần kết nối) mới có gì để hủy.
    function canCancel(session, attempt) {
        return (session === "arming" || session === "connecting") && attempt !== ""
    }
    function sessionDetails(deadline, minutes, attempt) {
        function time(ms) { return Qt.formatTime(new Date(ms), "HH:mm") }
        var list = []
        if (deadline > 0) {
            if (minutes > 0)
                list.push({label: qsTr("Bắt đầu tính giờ"), value: time(deadline - minutes * 60000)})
            list.push({label: qsTr("Hết hạn"), value: time(deadline)})
        }
        if (minutes > 0)
            list.push({label: qsTr("Thời lượng"), value: qsTr("%1 phút").arg(minutes)})
        if (attempt)
            list.push({label: qsTr("Mã lần kết nối"), value: attempt.slice(0, 12)})
        return list
    }
    function copyText(value) {
        clipboard.text = value
        clipboard.selectAll()
        clipboard.copy()
    }
    function offerName(agent) {
        for (var i = 0; i < offers.length; i++)
            if (offers[i].agent === agent && offers[i].name)
                return offers[i].name
        return agent
    }
    function priceText(price) {
        return price > 0 ? qsTr("%1 đ/giờ").arg(Number(price).toLocaleString(Qt.locale("vi_VN"), "f", 0)) : qsTr("Miễn phí")
    }
    // 0 phút có nhiều lý do: chỉ nói "hết lượt" khi server báo đã dùng (hoặc server cũ không báo).
    function trialText(minutes, trial) {
        if (minutes > 0)
            return qsTr("Lượt thử %1 phút").arg(minutes)
        if (trial === "cleanup" || trial === "reserved")
            return qsTr("Lượt thử chờ dọn máy trước")
        return trial === "closed" || trial === "available" ? qsTr("Không có lượt ở máy này") : qsTr("Đã dùng hết lượt thử")
    }
    function canPlay(index) {
        return catalog === "ready" && index >= 0 && index < offers.length && offers[index].minutes > 0 &&
               (session === "none" || session === "expired")
    }

    function applyRemote(state, now) {
        if (state.offers !== undefined)
            offers = state.offers
        if (state.trial !== undefined)
            trial = state.trial
        // Hết giờ thì giữ màn "Hết giờ thuê" tới khi người thuê bấm chọn máy khác, kể cả khi
        // server đã chuyển sang lượt còn lại ở PC khác.
        if (attempt !== "" && attempt === liveAttempt && deadline > 0 && deadline <= now &&
                (state.status === "empty" || state.status === "available")) {
            session = "expired"
            catalog = "ready"
            return true
        }
        if (state.status === "empty") {
            session = "none"
            attempt = ""
            liveAttempt = ""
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
        // Server cũ không gửi name: giữ tên đã biết của PC đang theo dõi.
        pcTitle = state.name || (state.agent === pcName && pcTitle ? pcTitle : offerName(state.agent))
        pcName = state.agent
        minutes = state.minutes || 0
        attempt = state.attempt || ""
        if (["pending", "active", "arming", "committing"].indexOf(state.status) >= 0)
            liveAttempt = attempt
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

    // Đóng màn "Hết giờ thuê" để về danh sách.
    function leaveEnded() {
        liveAttempt = ""
        reload()
    }
    function confirmEnd() {
        endDialog.open()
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
        pcTitle = offers[index].name || pcName
        minutes = offers[index].minutes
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
    // Danh sách PC tự làm mới khi đang chọn máy.
    Timer {
        interval: 15000
        repeat: true
        running: pilot.serverBacked && pilot.visible && (pilot.catalog === "ready" || pilot.catalog === "empty") &&
                 (pilot.session === "none" || pilot.session === "expired" || pilot.session === "cleanup" || pilot.session === "failed")
        // Làm mới ngầm (không về "Đang tải…") để thẻ PC không nháy.
        onTriggered: pilot.lookupRequested()
    }
    // Mất mạng: tự thử lại, không bắt người thuê bấm.
    Timer {
        interval: 30000
        repeat: true
        running: pilot.serverBacked && pilot.visible && pilot.catalog === "error"
        onTriggered: pilot.reload()
    }
    Timer {
        interval: 250
        repeat: true
        running: pilot.deadline > 0 && pilot.session !== "expired"
        onTriggered: pilot.tick(Date.now())
    }

    // QML chỉ ghi clipboard được qua một ô chữ.
    TextEdit { id: clipboard; visible: false }

    PilotWelcome { app: pilot; anchors.fill: parent; visible: pilot.view === "welcome" }
    PilotOffers { app: pilot; anchors.fill: parent; visible: pilot.view === "offers" }
    PilotConnect { app: pilot; anchors.fill: parent; visible: pilot.view === "connect" }
    PilotSession { app: pilot; anchors.fill: parent; visible: pilot.view === "session" || pilot.view === "ended" }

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

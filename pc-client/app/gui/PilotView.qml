import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Window 2.15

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
    // Đang hỏi hoặc cài Tailscale trước khi giữ máy: chưa có mã lần kết nối nhưng hủy được.
    property bool installFirst: false
    property string sortKey: "ping"
    property string errorDetail: ""
    // Lần kết nối app thấy còn sống: hết giờ thì hiện màn "Hết giờ thuê".
    // Lượt đã hết từ lần mở app trước thì không hiện lại.
    property string liveAttempt: ""

    // Màn đang hiện, suy ra từ trạng thái (không lưu riêng để khỏi lệch).
    readonly property string view: {
        if (catalog === "signedOut" || catalog === "authenticating")
            return "welcome"
        if (receiptAttempt !== "")
            return "ended"
        if (session === "connecting" || session === "arming" || session === "committing")
            return "connect"
        if (session === "pending" || session === "disconnected")
            return "session"
        if (session === "expired" && attempt !== "" && attempt === liveAttempt)
            return "ended"
        return "offers"
    }
    readonly property var order: sortedOrder(offers, sortKey)
    // Lượt miễn phí chưa chuyển sang máy khác được vì máy trước chưa dọn xong. Việc dọn là của chủ máy nên chỉ nói
    // với khách về lượt của họ. Vừa hủy thì server chưa gửi lại trial, phải xét cả session.
    readonly property bool freeTurnHeld: trial === "cleanup" || (session === "cleanup" && rental === null && trial !== "used")
    readonly property bool canRentAny: offers.some(function(offer) { return canRent(offer) })
    // Cam của web (theme.ts, signal.4), bậc sáng hơn cho chữ trên nền tối. Nút chính theo palette ở main.qml.
    readonly property color accent: "#ff7d47"

    // ---- Thuê trả tiền ----
    // Ví server gửi {balance, held, available}; null: server cũ hoặc đang tắt thanh toán.
    property var wallet: null
    // Phần tiền của phiên đang theo dõi; null: lượt miễn phí.
    property var rental: null
    // Lần giữ máy sắp gửi: 0 phút là lượt miễn phí. rentPrice là giá khách đã thấy khi bấm thuê.
    property int rentMinutes: 0
    property double rentPrice: 0
    // Tiền giữ của gói đã chọn, để biết ví đủ lại chưa sau khi bị từ chối vì thiếu tiền.
    property double rentHold: 0
    readonly property bool paying: rental !== null || rentMinutes > 0
    readonly property bool holding: rental !== null && !!rental.holding
    // Phiên trả tiền vừa dừng, đang hiện tiền đã trừ. receipt null hoặc status "held": server chưa chốt xong.
    property string receiptAttempt: ""
    property string receiptTitle: ""
    property var receipt: null
    property var topup: null
    property string topupError: ""
    property string qrSource: ""
    property bool qrLoading: false
    signal holdRequested()
    signal walletRequested()
    signal topupRequested()
    signal qrRequested(double amount)

    // ---- Điều khoản sử dụng ----
    // Server gửi {version, effective, url, markdown}; null: chưa tải được. termsStatus: -1 đang tải/chưa có kết quả,
    // 0 lỗi mạng hoặc dữ liệu sai, còn lại là mã HTTP. termsAccepted: phiên bản đã đồng ý trên máy này (QSettings).
    property var terms: null
    property int termsStatus: -1
    property string termsAccepted: ""
    // Phải đồng ý lại khi server có phiên bản khác bản đã đồng ý. Chưa tải được điều khoản thì không chặn:
    // màn chào đã ghi "khi đăng nhập là đồng ý", và lỗi mạng của riêng trang điều khoản không được khóa người
    // đã trả tiền.
    readonly property bool needsTerms: serverBacked && terms !== null && !!terms.version && terms.version !== termsAccepted &&
                                       (termsLatest === "" || termsLatest === terms.version || termsTriedFor === termsLatest)
    signal termsRequested()
    signal termsAgreed(string version)

    // Phiên bản server đang áp dụng, gửi kèm danh sách máy ("": server cũ). Đang giữ bản khác thì tải lại.
    property string termsLatest: ""
    // Đã tải lại xong vì phiên bản này: server lệch với chính nó thì không tải lại mãi.
    property string termsTriedFor: ""
    // termsLatest lúc gửi yêu cầu đang chờ: server đổi phiên bản giữa chừng thì lần đọc sau tải lại.
    property string termsAskedFor: ""

    // ---- Chu kỳ làm mới ----
    // Server gửi kèm danh sách máy (src/pilot/refresh-hints.ts). Giới hạn lại ở đây để số sai không làm app gọi dồn dập
    // hoặc ngừng hỏi; thiếu thì dùng số mặc định.
    property var hints: ({})
    function hint(key, fallback, min, max) {
        var value = Number(hints ? hints[key] : undefined)
        return value > 0 ? Math.max(min, Math.min(max, value)) : fallback
    }
    // active: đang dùng app; background: đang ở cửa sổ khác; hidden: thu nhỏ. Test gán thẳng.
    property string windowState: !Window.window ? "active" :
                                 Window.visibility === Window.Minimized || Window.visibility === Window.Hidden ? "hidden" :
                                 Window.active ? "active" : "background"
    function listPeriod(state) {
        return state === "active" ? hint("active", 15, 5, 300) : hint("background", 60, 15, 1800)
    }
    // Danh sách máy chỉ tự làm mới khi đang chọn máy.
    readonly property bool listWatching: serverBacked && visible && (catalog === "ready" || catalog === "empty") &&
                                         ["none", "expired", "cleanup", "failed"].indexOf(session) >= 0
    property double askedAt: 0
    onLookupRequested: askedAt = Date.now()
    // Mất mạng thì giãn dần 30, 60, 120 giây. Bấm Thử lại hoặc nối lại được thì đếm lại từ đầu.
    property int failures: 0
    readonly property int retryDelay: Math.min(120, 30 * Math.pow(2, Math.max(0, failures - 1)))
    function retry() {
        failures = 0
        reload()
    }
    // Quay lại app mà dữ liệu đã cũ: hỏi ngay, không đợi hết chu kỳ.
    onWindowStateChanged: {
        if (windowState === "hidden")
            return
        var age = Date.now() - askedAt
        if (listWatching && age >= listPeriod(windowState) * 1000)
            lookupRequested()
        else if (windowState === "active" && serverBacked && visible && catalog === "error" && age >= 30000)
            retry()
    }

    property bool serverBacked: false
    property var offers: []
    property string attempt: ""
    // Thiết bị khác cùng tài khoản đang giữ phiên: phải chuyển sang đây mới chơi hoặc kết thúc được.
    property bool otherDevice: false
    property string credential: ""
    signal discordRequested()
    signal discordCancelled()
    signal lookupRequested()
    signal desktopRequested()
    signal logoutRequested()
    signal endRequested()
    // thenEnd: nhận phiên về chỉ để kết thúc nó.
    signal takeoverRequested(bool thenEnd)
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
    function moneyText(amount) {
        return qsTr("%1 đ").arg(Number(amount).toLocaleString(Qt.locale("vi_VN"), "f", 0))
    }
    function durationText(minutes) {
        var h = Math.floor(minutes / 60), m = minutes % 60
        return h && m ? qsTr("%1 giờ %2 phút").arg(h).arg(m) : h ? qsTr("%1 giờ").arg(h) : qsTr("%1 phút").arg(m)
    }
    // Số tiền gõ hoặc dán: dấu chấm và phẩy chỉ để ngăn hàng nghìn. Không đọc chắc được thì 0.
    function parseAmount(text) {
        var value = text.replace(/\s|đ|vnd/gi, "")
        return /^(\d+|\d{1,3}(\.\d{3})+|\d{1,3}(,\d{3})+)$/.test(value) ? Number(value.replace(/[.,]/g, "")) : 0
    }
    // Chưa lên hình thì khách không mất gì: lượt miễn phí còn nguyên, thuê trả tiền thì không trừ.
    function nothingLost() {
        return paying ? qsTr("Chưa lên hình nên không trừ tiền.") : qsTr("Chưa lên hình nên lượt của bạn vẫn còn.")
    }
    function endedTitle(rental) {
        switch (rental ? rental.end_reason : "") {
        case "end": return qsTr("Đã kết thúc phiên")
        case "stop": case "revoke": return qsTr("Quản trị đã ngắt phiên")
        case "lost": return qsTr("Phiên đã tự kết thúc")
        case "expired": return qsTr("Hết giờ thuê")
        }
        return qsTr("Phiên đã kết thúc")
    }
    function endedText(rental) {
        if (!rental || rental.status === "held")
            return qsTr("Đang chốt tiền…")
        if (rental.status === "unknown")
            return qsTr("Chưa đọc được số tiền đã trừ. Xem ở mục Thuê máy trên web PC Cloud.")
        if (rental.status === "released")
            return qsTr("Không trừ tiền. %1 đã về ví.").arg(moneyText(rental.hold))
        var text = qsTr("Đã trừ %1 cho %2 phút.").arg(moneyText(rental.charged)).arg(rental.used_minutes)
        if (rental.hold > rental.charged)
            text += " " + qsTr("%1 chưa dùng đã về ví.").arg(moneyText(rental.hold - rental.charged))
        if (rental.end_reason === "lost")
            text += " " + qsTr("Không thấy bạn chơi trong 10 phút nên phiên tự đóng, tiền chỉ tính tới lúc bạn rời máy.")
        return text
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
    function sessionDetails(deadline, minutes, attempt, rental) {
        function time(ms) { return Qt.formatTime(new Date(ms), "HH:mm") }
        var list = []
        if (deadline > 0) {
            if (minutes > 0)
                list.push({label: qsTr("Bắt đầu tính giờ"), value: time(deadline - minutes * 60000)})
            list.push({label: qsTr("Hết hạn"), value: time(deadline)})
        }
        if (minutes > 0)
            list.push({label: qsTr("Thời lượng"), value: qsTr("%1 phút").arg(minutes)})
        if (rental) {
            if (rental.price > 0)
                list.push({label: qsTr("Giá"), value: priceText(rental.price)})
            if (rental.status === "held")
                list.push({label: qsTr("Đang giữ"), value: moneyText(rental.hold)})
        }
        if (attempt)
            list.push({label: qsTr("Mã lần kết nối"), value: attempt.slice(0, 12)})
        return list
    }
    function copyText(value) {
        clipboard.text = value
        clipboard.selectAll()
        clipboard.copy()
    }
    function offerOf(agent) {
        for (var i = 0; i < offers.length; i++)
            if (offers[i].agent === agent)
                return offers[i]
        return null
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
    // Server nói khách làm được gì với máy này (offer.mode) và vì sao không (offer.reason). Lý do mới mà app chưa biết
    // thì nói chung chung.
    function offerText(offer) {
        if (offer.minutes > 0)
            return qsTr("Lượt thử %1 phút").arg(offer.minutes)
        if (offer.mode === "rent")
            return qsTr("Tính theo phút đã dùng")
        switch (offer.reason) {
        case "trial_waiting": return qsTr("Lượt thử chờ dọn máy trước")
        case "trial_used": return qsTr("Đã dùng hết lượt thử")
        case "no_trial": return qsTr("Không có lượt ở máy này")
        case "own_pc": return qsTr("PC của bạn")
        case "cleanup_limit": return qsTr("Chờ dọn 2 máy vừa giữ")
        }
        return qsTr("Chưa chơi được máy này")
    }
    function canPlay(index) {
        return catalog === "ready" && index >= 0 && index < offers.length && offers[index].minutes > 0 &&
               (session === "none" || session === "expired")
    }
    // Các gói {minutes, hold} server tính sẵn; app không tự tính tiền.
    function packagesOf(offer) {
        return offer && offer.packages ? offer.packages : []
    }
    function packageOf(offer, minutes) {
        return packagesOf(offer).filter(function(item) { return item.minutes === minutes })[0] || null
    }
    // Máy trước còn chờ dọn không cản thuê máy khác bằng tiền.
    function canRent(offer) {
        return catalog === "ready" && !!wallet && offer.mode === "rent" && packagesOf(offer).length > 0 &&
               ["none", "expired", "cleanup", "failed"].indexOf(session) >= 0
    }

    // Tên máy và GPU do bên cho thuê đặt. Label hiểu thẻ HTML (tự tải ảnh từ địa chỉ lạ) nên bỏ dấu của thẻ.
    function plain(text) {
        return String(text || "").replace(/[<>]/g, "")
    }
    function applyRemote(state, now) {
        if (state.offers !== undefined) {
            offers = state.offers.map(function(offer) {
                return Object.assign({}, offer, {name: plain(offer.name), gpu: plain(offer.gpu)})
            })
            wallet = state.wallet || null
        }
        if (state.refresh)
            hints = state.refresh
        // Phiên trả tiền đang theo dõi vừa dừng (hết giờ, tự kết thúc, quản trị ngắt): hiện tiền đã trừ.
        // Trả lời không đọc được thì chưa biết gì về phiên.
        if (state.status && rental !== null && deadline > 0 && attempt === liveAttempt && attempt !== "" &&
                (state.attempt !== attempt || ["active", "committing"].indexOf(state.status) < 0))
            showReceipt(attempt, state.attempt === attempt && state.rental ? state.rental : null)
        if (state.trial !== undefined)
            trial = state.trial
        otherDevice = false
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
            rental = null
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
        pcTitle = plain(state.name) || (state.agent === pcName && pcTitle ? pcTitle : offerName(state.agent))
        pcName = state.agent
        minutes = state.minutes || 0
        attempt = state.attempt || ""
        rental = state.rental || null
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
        // Phiên ở thiết bị khác luôn dừng ở màn phiên: "arming" hay "committing" sẽ tự hỏi server mỗi giây.
        if (state.other_device && ["arming", "pending", "committing", "disconnected"].indexOf(session) >= 0) {
            otherDevice = true
            session = "disconnected"
        }
        return true
    }

    function showReceipt(id, money) {
        receiptAttempt = id
        receiptTitle = pcTitle
        receipt = money
        liveAttempt = ""
    }
    // Đóng màn "Hết giờ thuê" để về danh sách.
    function leaveEnded() {
        liveAttempt = ""
        receiptAttempt = ""
        receipt = null
        reload()
    }
    // Đổi tài khoản: không để hộp đang mở (mã nạp, giá thuê) lại cho người sau.
    function closeDialogs() {
        rentDialog.close()
        topupDialog.close()
        endDialog.close()
        termsDialog.close()
    }
    // Đang hỏi có kết thúc không thì đừng mở stream đè lên.
    readonly property bool confirmingEnd: endDialog.visible
    onAttemptChanged: endDialog.close()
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
        rentMinutes = 0
        startReserve()
    }
    function rentOffer(agent, duration) {
        var offer = offerOf(agent), chosen = packageOf(offer, duration)
        if (!chosen || !canRent(offer))
            return
        pcName = agent
        pcTitle = offer.name || agent
        minutes = duration
        rentMinutes = duration
        rentPrice = offer.price
        rentHold = chosen.hold
        startReserve()
    }
    function startReserve() {
        attempt = ""
        rental = null
        deadline = 0
        session = "connecting"
        desktopRequested()
    }
    function openRent(agent) {
        rentDialog.show(agent)
    }
    function requestTerms() {
        termsStatus = -1
        termsAskedFor = termsLatest
        termsRequested()
    }
    // Sau mỗi lần đọc danh sách: chưa có điều khoản, hoặc server đã sang phiên bản khác thì tải lại. termsStatus -1 là
    // đang tải; tải hỏng thì lần đọc sau thử tiếp.
    function syncTerms(latest) {
        termsLatest = latest || ""
        if (termsStatus !== -1 && (terms === null || (termsLatest !== "" && terms.version !== termsLatest && termsTriedFor !== termsLatest)))
            requestTerms()
    }
    // Xem tự do (từ màn chào), không bắt đồng ý.
    function openTerms() {
        if (terms === null)
            requestTerms()
        termsDialog.show(false)
    }
    function acceptTerms() {
        if (terms === null || !terms.version)
            return
        termsAccepted = terms.version
        termsAgreed(terms.version)
        termsDialog.close()
    }
    // Đã đăng nhập và đang ở danh sách máy mà điều khoản mới chưa đồng ý: hỏi ngay, trước khi chọn máy. Không đè
    // lên phiên đang chạy hay đang kết nối (modal che mất nút Kết thúc/Vào lại trong khi tiền vẫn chạy): hỏi khi
    // quay về danh sách máy.
    function checkTerms() {
        if (needsTerms && view === "offers" && (catalog === "ready" || catalog === "empty") && !termsDialog.visible)
            termsDialog.show(true)
    }
    onNeedsTermsChanged: checkTerms()
    onCatalogChanged: {
        if (catalog === "error")
            failures++
        else if (catalog !== "loading")
            failures = 0
        checkTerms()
    }
    onViewChanged: checkTerms()
    function openTopup(suggested) {
        rentDialog.close()
        topupDialog.show(suggested || 0)
    }
    function tick(now) {
        remaining = Math.max(0, Math.ceil((deadline - now) / 1000))
        if (remaining === 0) {
            session = "expired"
            if (rental !== null && attempt !== "" && attempt === liveAttempt)
                showReceipt(attempt, null)
        }
    }
    // Vừa rời stream. Nhớ hạn chốt lúc lên hình trước khi hỏi server, để server không trả lời thì vẫn
    // còn màn phiên mà bấm Kết thúc hoặc chơi tiếp.
    // playReported: PC Cloud đã nhận nhịp chơi của lần stream này.
    function streamClosed(end, playReported) {
        if (end > 0) {
            liveAttempt = attempt
            // Biết khách chơi lại thì server thôi coi là đang giữ máy. Chưa báo được thì nó vẫn đang giữ.
            if (rental !== null && playReported)
                rental = Object.assign({}, rental, {holding: false})
            streamEnded(end, Date.now())
        }
        reload()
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
        objectName: "listTimer"
        interval: pilot.listPeriod(pilot.windowState) * 1000
        repeat: true
        running: pilot.listWatching && pilot.windowState !== "hidden"
        // Làm mới ngầm (không về "Đang tải…") để thẻ PC không nháy.
        onTriggered: pilot.lookupRequested()
    }
    // Mất mạng: tự thử lại, không bắt người thuê bấm.
    Timer {
        objectName: "retryTimer"
        interval: pilot.retryDelay * 1000
        repeat: true
        running: pilot.serverBacked && pilot.visible && pilot.catalog === "error" && pilot.windowState !== "hidden"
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
    PilotRent { id: rentDialog; app: pilot }
    PilotWallet { id: topupDialog; app: pilot }
    // Đóng xong mới mở lại được (đang chạy hiệu ứng đóng thì open() bị bỏ qua): bản mới tới đúng lúc vừa đồng ý.
    PilotTerms { id: termsDialog; app: pilot; onClosed: pilot.checkTerms() }
    PilotSession { app: pilot; anchors.fill: parent; visible: pilot.view === "session" || pilot.view === "ended" }

    Dialog {
        id: endDialog
        objectName: "endDialog"
        anchors.centerIn: parent
        modal: true
        width: 440
        title: qsTr("Kết thúc phiên?")
        standardButtons: Dialog.Yes | Dialog.No
        Label {
            width: parent.width
            wrapMode: Text.Wrap
            text: (pilot.otherDevice ? qsTr("Thiết bị đang chơi sẽ bị ngắt.") + " " : "") +
                  (pilot.rental ? qsTr("PC sẽ được trả ngay. Bạn chỉ trả tiền cho số phút đã dùng, phần còn lại về ví.") :
                                  qsTr("PC sẽ được trả ngay, thời gian còn lại không giữ được."))
        }
        onAccepted: pilot.otherDevice ? pilot.takeoverRequested(true) : pilot.endRequested()
    }
}

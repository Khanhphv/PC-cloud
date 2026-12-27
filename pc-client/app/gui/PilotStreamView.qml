import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Window 2.15
import PilotApi 1.0
import AutoUpdateChecker 1.0
import ComputerManager 1.0
import ComputerModel 1.0
import SdlGamepadKeyNavigation 1.0
import SystemProperties 1.0

PilotView {
    id: page
    serverBacked: true
    version: AutoUpdateChecker.version

    // Tay cầm đi qua các nút bằng D-pad như màn Cài đặt (Tab/Space).
    StackView.onActivated: {
        SdlGamepadKeyNavigation.setUiNavMode(true)
        refreshChecks()
    }
    StackView.onDeactivating: SdlGamepadKeyNavigation.setUiNavMode(false)

    // Chỉ hiện số đo thật: giải mã và màn hình có sau khi SystemProperties đo xong.
    property bool systemMeasured: false
    function refreshChecks() {
        var list = []
        if (systemMeasured) {
            list.push({label: qsTr("Giải mã video phần cứng"), ok: SystemProperties.hasHardwareAcceleration,
                       value: SystemProperties.hasHardwareAcceleration ? qsTr("Có") : qsTr("Không có, hình có thể giật")})
            var screen = SystemProperties.getNativeResolution(0), hz = SystemProperties.getRefreshRate(0)
            if (screen.width > 0)
                list.push({label: qsTr("Màn hình"), ok: true,
                           value: screen.width + "×" + screen.height + (hz > 0 ? " · " + hz + " Hz" : "")})
        }
        var pads = SdlGamepadKeyNavigation.getConnectedGamepads()
        list.push({label: qsTr("Tay cầm"), ok: pads > 0, optional: true,
                   value: pads > 0 ? qsTr("Đã cắm") : qsTr("Chưa cắm · không bắt buộc")})
        if (JSON.stringify(list) !== JSON.stringify(checks))
            checks = list
    }
    Connections {
        target: SystemProperties
        function onMaximumResolutionChanged() {
            page.systemMeasured = true
            page.refreshChecks()
        }
    }
    Timer {
        interval: 2000
        repeat: true
        running: page.visible && page.view === "welcome"
        onTriggered: page.refreshChecks()
    }
    onDiscordRequested: {
        notice = ""
        catalog = "authenticating"
        api.loginDiscord()
    }
    onDiscordCancelled: api.cancelDiscord()
    onLogoutRequested: {
        api.logout(credential, pendingEnd)
        signOut(pendingEnd ? qsTr("Chưa chắc PC Cloud đã nhận yêu cầu kết thúc phiên của bạn. Đăng nhập lại khi có mạng để app gửi tiếp.") : "")
    }
    // Không để lại gì của tài khoản này cho người đăng nhập sau.
    function signOut(message) {
        closeDialogs()
        stopConnecting()
        awaiting = ""
        lookupValid = false
        endWanted = ""
        pendingEnd = ""
        foreignEnds = []
        launchError = ""
        credential = ""
        offers = []
        session = "none"
        attempt = ""
        otherDevice = false
        liveAttempt = ""
        trial = ""
        wallet = null
        rental = null
        topup = null
        receiptAttempt = ""
        receipt = null
        deadline = 0
        catalog = "signedOut"
        notice = message
    }
    // Phiên đã bấm Kết thúc hoặc Hủy mà server chưa nhận: gửi lại tới khi được, kể cả ở lần mở app sau. Trong lúc
    // đó không hỏi trạng thái, để màn phiên không hiện lại như chưa bấm gì.
    property string pendingEnd: ""
    // Mã của tài khoản khác từng đăng nhập trên máy này: để dành, không gửi bằng tài khoản đang dùng.
    property var foreignEnds: []
    function nextEnd() {
        var list = api.pendingEnds()
        for (var i = 0; i < list.length; i++)
            if (foreignEnds.indexOf(list[i]) < 0)
                return list[i]
        return ""
    }
    onEndRequested: {
        if (attempt === "")
            return
        api.addPendingEnd(attempt)
        pendingEnd = attempt
        catalog = "loading"
        stopConnecting()
        flushEnd()
    }
    function flushEnd() {
        if (awaiting === "end")
            return
        awaiting = "end"
        lookupValid = false
        api.request("end", credential, pendingEnd, "")
    }
    Timer {
        interval: 10000
        repeat: true
        running: page.pendingEnd !== "" && page.credential !== "" && page.awaiting !== "end"
        onTriggered: page.flushEnd()
    }
    onHoldRequested: api.hold(credential, attempt)
    // Đang ở màn phiên: hỏi lại server để biết phiên bị đóng hay chưa, và để nối lại sau khi mất mạng.
    Timer {
        interval: 30000
        repeat: true
        running: page.visible && page.view === "session" && page.catalog === "ready"
        onTriggered: page.lookupRequested()
    }
    // Server chốt tiền khi máy xác nhận đã ngắt, thường vài giây.
    Timer {
        interval: 3000
        repeat: true
        triggeredOnStart: true
        running: page.receiptAttempt !== "" && page.credential !== "" && (!page.receipt || page.receipt.status === "held")
        onTriggered: api.loadReceipt(page.credential, page.receiptAttempt)
    }
    property int receiptMisses: 0
    onReceiptAttemptChanged: receiptMisses = 0
    onWalletRequested: api.loadWallet(credential)
    onTermsRequested: api.loadTerms()
    onTermsAgreed: function(version) { api.rememberTerms(version) }
    // Lần thuê vừa bị từ chối vì thiếu tiền: ví đủ rồi thì bỏ lời báo.
    property double shortOf: 0
    onWalletChanged: {
        if (shortOf > 0 && wallet && wallet.available >= shortOf) {
            shortOf = 0
            notice = launchError = ""
        }
    }
    onTopupRequested: {
        topupError = ""
        api.loadTopup(credential)
    }
    property double qrAmount: 0
    onQrRequested: function(amount) {
        qrAmount = amount
        qrSource = ""
        qrLoading = true
        api.loadTopupQr(credential, amount)
    }
    // Mở app: dùng lại đăng nhập đã nhớ (server giữ 30 ngày), khỏi bấm Discord mỗi lần.
    Component.onCompleted: {
        termsAccepted = api.acceptedTerms()
        // Bản lưu trên máy dùng được ngay; quá 24 giờ thì vẫn hiện trong lúc tải bản mới.
        var kept = api.cachedTerms()
        if (kept.version)
            terms = kept
        if (kept.fresh)
            termsStatus = 200
        else
            api.loadTerms()
        if (ComputerManager.crashPending())
            crashDialog.open()
        var saved = api.savedLogin()
        if (saved) {
            credential = saved
            pendingEnd = nextEnd()
            login()
        }
    }
    onLookupRequested: {
        if (pendingEnd) {
            flushEnd()
            return
        }
        lookupValid = true
        api.request("", credential, "")
    }
    onDesktopRequested: {
        shortOf = 0
        launchError = ""
        networkReadyFor = ""
        connectStage = "reserve"
        notice = ""
        if (!attempt && needsInstall()) {
            installFirst = true
            // Trả lời của lần đọc trạng thái gửi trước khi bấm Chơi sẽ đổi pcName và kéo màn về danh sách.
            lookupValid = false
            askInstall()
            return
        }
        catalog = "loading"
        send(attempt ? "resume" : "reserve")
    }
    // Cài Tailscale (tải, hỏi quyền Windows) mất khoảng 1 phút: làm trước khi giữ máy, nếu không thời gian cài ăn vào
    // 120 giây chờ hình. Server cũ không gửi connect_mode thì vẫn hỏi sau khi giữ máy như trước (prepareHost).
    function needsInstall() {
        var offer = offerOf(pcName)
        return !!offer && offer.connect_mode === "tailscale" && ComputerManager.cloudTailscaleSetupAvailable &&
                !ComputerManager.cloudTailscaleInstalled()
    }
    // Bỏ lúc đang hỏi hoặc đang cài. Chưa giữ máy nên không có gì phải hủy ở server.
    function abandonInstall(message) {
        stopConnecting()
        session = "none"
        launchError = notice = message
        reload()
    }
    // Nhận phiên từ thiết bị khác rồi vào luồng kết nối thường, hoặc kết thúc nó.
    // endWanted: mã phiên nhận về chỉ để kết thúc. Nhớ tới khi biết chắc, vì trả lời của takeover có thể bị mất.
    property string endWanted: ""
    // Đang kết thúc hộ thiết bị khác: thiết bị đó chưa chắc đã ngừng chơi.
    property string endingElsewhere: ""
    // Phiên vừa nhận về: host chỉ ngắt thiết bị cũ khi máy này ghép nối, nên phải ghép nối dù app nhớ là đã ghép.
    property string repairFor: ""
    onTakeoverRequested: function(thenEnd) {
        endWanted = thenEnd ? attempt : ""
        repairFor = attempt
        launchError = notice = ""
        catalog = "loading"
        send("takeover")
    }
    function tookOver() {
        otherDevice = false
        if (endWanted === attempt) {
            endWanted = ""
            endingElsewhere = attempt
            endRequested()
            return
        }
        session = "connecting"
        desktopRequested()
    }
    // Thao tác đang chờ trả lời. Các yêu cầu chạy song song, trả lời có thể về sai thứ tự: chỉ nhận
    // trả lời của thao tác mới nhất, nếu không app vẫn mở stream sau khi người thuê đã bấm Hủy.
    property string awaiting: ""
    // Lần đọc trạng thái gần nhất gửi sau thao tác gần nhất. Đọc từ trước thì trả lời đã cũ, không dùng.
    property bool lookupValid: false
    function send(action) {
        awaiting = action
        lookupValid = false
        installFirst = false
        // Hủy mà server không nhận được thì sau đó gửi lại như Kết thúc, không để app tự nối lại phiên đã hủy.
        if (action === "cancel")
            api.addPendingEnd(attempt)
        if (action === "reserve" && rentMinutes > 0)
            api.request(action, credential, attempt, pcName, rentMinutes, rentPrice)
        else
            api.request(action, credential, attempt, pcName)
    }
    // Hết giờ thì việc kết nối đang dở không được chạy tiếp: nó sẽ hủy nhầm lần giữ máy sau.
    onSessionChanged: if (session === "expired") stopConnecting()
    // Bỏ lần kết nối đang dở.
    function stopConnecting() {
        installFirst = false
        installAsking = false
        networkHost = null
        networkQueued = false
        discovery.stop()
        discoveryLimit = 0
        pilotHost = null
        launching.stop()
        launchLimit = 0
        if (pairing) {
            pairing = false
            ComputerManager.setPilotPair("", "")
        }
        installDialog.close()
        switchDialog.close()
    }
    onCancelRequested: {
        if (installFirst) {
            abandonInstall(qsTr("Đã hủy."))
            return
        }
        awaiting = ""
        stopConnecting()
        failLaunch(deadline ? qsTr("Đã hủy kết nối. Giờ thuê vẫn đang chạy.") :
                              qsTr("Đã hủy.") + " " + nothingLost())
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
                page.foreignEnds = []   // có thể chính người đó vừa đăng nhập lại
                page.pendingEnd = page.nextEnd()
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
        onHeld: function(attempt, status) {
            if (attempt !== page.attempt)
                return
            if (status === 200) {
                page.rental = Object.assign({}, page.rental, {holding: true})
                page.notice = page.launchError = ""
            } else
                page.notice = page.launchError = status === 0 || status >= 500 ?
                            qsTr("Chưa báo được với PC Cloud là bạn muốn giữ máy. Kiểm tra mạng rồi bấm lại.") : ""
            if (status >= 400 && status < 500)
                page.reload()
        }
        onReceiptLoaded: function(attempt, rental, status) {
            if (attempt !== page.receiptAttempt)
                return
            // Server đang nói về phiên khác: có thể chưa kịp chốt, hỏi thêm vài lần.
            page.receiptMisses = status === 200 && !rental.status ? page.receiptMisses + 1 : 0
            if (status === 200 && rental.status)
                page.receipt = rental
            else if (page.receiptMisses >= 5 || (status >= 400 && status < 500 && status !== 429))
                page.receipt = {status: "unknown", end_reason: ""}
            if (page.receipt && page.receipt.status === "settled")
                api.loadWallet(page.credential)
        }
        onWalletLoaded: function(wallet) { page.wallet = wallet }
        onTermsLoaded: function(terms, status) {
            page.termsStatus = status
            if (status === 200) {
                // terms trước: đổi ngược lại thì có lúc bản cũ bị coi là bản mới nhất và hộp đồng ý bật nhầm.
                page.terms = terms
                page.termsTriedFor = page.termsAskedFor
            }
        }
        onTopupLoaded: function(topup, status) {
            page.topup = status === 200 ? topup : null
            page.topupError = status === 200 ? "" : status === 404 ? qsTr("PC Cloud đang tạm ngừng nạp tiền.") :
                              qsTr("Chưa tải được thông tin chuyển khoản. Kiểm tra mạng rồi thử lại.")
        }
        onTopupQrLoaded: function(amount, source) {
            if (amount !== page.qrAmount)
                return
            page.qrSource = source
            page.qrLoading = false
        }
        onCompleted: function(action, state, status) {
            if (action === "end") {
                page.endCompleted(state, status)
                return
            }
            if (action) {
                if (action !== page.awaiting || (action === "resume" && state.attempt && state.attempt !== page.attempt))
                    return
                page.awaiting = ""
            } else if (!page.lookupValid) {
                return
            }
            // Mở app lúc mất mạng thì lần tải điều khoản đầu hỏng còn danh sách máy tự thử lại được: tải lại cùng lúc,
            // không thì người thuê dùng cả phiên app mà chưa thấy điều khoản.
            if (action === "" && status === 200 && state.status)
                page.syncTerms(state.terms_version)
            if (action === "cancel") {
                if (status === 200 || status === 409 || status === 410)
                    api.removePendingEnd(page.attempt)
                page.pendingEnd = page.nextEnd()
            }
            // Không có câu trả lời rõ ràng mà phiên vẫn còn giờ: giữ màn phiên để chơi tiếp hoặc kết thúc được.
            var unclear = status === 200 ? !state.status : [401, 402, 403, 409, 410].indexOf(status) < 0
            if (unclear && page.attempt && page.deadline > Date.now() &&
                    (action === "" || action === "resume" || action === "takeover")) {
                page.session = "disconnected"
                page.catalog = "ready"
                page.notice = qsTr("Mất kết nối tới PC Cloud, app đang thử lại. Phiên của bạn vẫn còn.")
                return
            }
            if (status === 401) {
                // Token hết hạn/bị thu hồi: quên bản lưu, mời đăng nhập lại.
                api.forgetLogin()
                page.signOut(qsTr("Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại."))
                page.errorDetail = (action || "session") + " HTTP 401"
                return
            }
            // Lỗi có mã thì câu kèm theo đã là tiếng Việt cho khách đọc: hiện nguyên câu, có lý do mới không cần đổi app.
            if (action === "reserve" && (status === 402 || ((status === 400 || status === 409) && state.code))) {
                page.launchError = page.notice = state.code ? page.plain(state.error) : qsTr("Ví không đủ tiền cho thời lượng này. Nạp thêm hoặc chọn ngắn hơn.")
                page.shortOf = status === 402 ? page.rentHold : 0
                page.session = "none"
                page.reload()
                return
            }
            if (action && status === 409) {
                page.notice = qsTr("PC hoặc phiên vừa thay đổi. Đang làm mới danh sách.")
                page.reload()
                return
            }
            if (action && status === 410) {
                // Server trả 410 cả khi hết giờ thuê lẫn khi quá hạn chờ hình (chưa lên hình, lượt còn nguyên).
                if (page.deadline > 0)
                    page.deadline = Math.min(page.deadline, Date.now())
                else if (!page.launchError)
                    page.launchError = action === "reserve" ? qsTr("Lượt ở máy này không còn dùng được. Hãy chọn máy khác.") :
                                                             qsTr("PC chưa sẵn sàng kịp.") + " " + page.nothingLost()
                page.notice = page.launchError
                page.reload()
                return
            }
            if (status !== 200 || !page.applyRemote(state, Date.now())) {
                page.session = "none"
                page.deadline = 0
                page.attempt = ""
                page.rental = null
                page.notice = status === 403 ? qsTr("Tài khoản chưa được cấp lượt thuê. Liên hệ quản trị PC Cloud.") :
                              qsTr("Không kết nối được tới PC Cloud. Kiểm tra mạng rồi bấm Thử lại.")
                page.errorDetail = (action || "session") + " HTTP " + status
                page.catalog = status === 403 ? "signedOut" : "error"
                return
            }
            if (action === "takeover") {
                page.tookOver()
                return
            }
            if (page.endWanted !== "") {
                var mine = page.endWanted === page.attempt && !page.otherDevice &&
                        ["arming", "pending", "committing", "disconnected"].indexOf(page.session) >= 0
                if (mine) {
                    page.tookOver()
                    return
                }
                page.endWanted = ""
            }
            // Màn phiên đã nói phiên đang ở thiết bị khác: câu báo của thao tác vừa bị từ chối không còn đúng.
            if (page.otherDevice)
                page.launchError = ""
            // Lần tải trước có thể đã ghi đè bằng "Không kết nối được": trả lại kết quả của thao tác (hoặc xoá).
            page.notice = page.launchError
            if (action && state.host && (page.session === "pending" || page.session === "disconnected") &&
                    !page.confirmingEnd)
                page.prepareHost(state.host)
        }
    }
    function endCompleted(state, status) {
        if (awaiting !== "end")
            return
        awaiting = ""
        // Chỉ 200 và 4xx mới là câu trả lời của server; 3xx là trang đăng nhập của mạng công cộng.
        if (status < 200 || (status >= 300 && status < 400) || status === 429 || status >= 500) {
            var ended = rental, text = qsTr("Đã ghi nhận bạn kết thúc phiên nhưng chưa báo được tới PC Cloud. App sẽ tự gửi lại khi có mạng.")
            if (ended !== null)
                text += " " + (endingElsewhere === pendingEnd ? qsTr("Thiết bị kia có thể vẫn đang chơi nên tiền vẫn tính tới lúc gửi được.") :
                               ended.holding ? qsTr("Bạn đang giữ máy nên tiền vẫn tính tới lúc gửi được.") : qsTr("Tiền chỉ tính tới lúc bạn thoát stream."))
            notice = text
            session = "none"
            liveAttempt = ""
            deadline = 0
            errorDetail = "end HTTP " + status
            catalog = "error"
            return
        }
        if (status === 401) {
            // Giữ lại yêu cầu, đăng nhập xong thì gửi tiếp.
            api.forgetLogin()
            signOut(qsTr("Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại."))
            return
        }
        // So thêm chữ cũ: server quay lại bản trước thì không gửi mã.
        if (status === 403 && (state.code === "session_other_account" || state.error === "session of another account")) {
            // Của tài khoản đăng nhập trước trên máy này: vẫn lưu, người đó đăng nhập lại thì gửi.
            foreignEnds = foreignEnds.concat([pendingEnd])
            pendingEnd = nextEnd()
            reload()
            return
        }
        if (status === 409 && (state.code === "session_elsewhere" || state.error === "session on another device")) {
            // Phiên đã chuyển đi trước khi yêu cầu này tới nơi: không đóng phiên của thiết bị kia.
            api.removePendingEnd(pendingEnd)
            pendingEnd = nextEnd()
            launchError = notice = ""
            reload()
            return
        }
        var id = pendingEnd, paid = rental !== null || !!state.rental
        api.removePendingEnd(id)
        pendingEnd = nextEnd()
        launchError = notice = ""
        // 4xx: phiên đã dừng từ trước (hết giờ, tự kết thúc).
        pcTitle = plain(state.name) || pcTitle
        if (paid)
            showReceipt(id, status === 200 && state.rental ? state.rental : null)
        else if (status === 200)
            launchError = notice = qsTr("Đã kết thúc phiên và trả PC. Cảm ơn bạn!")
        liveAttempt = ""
        attempt = ""
        rental = null
        deadline = 0
        session = "none"
        reload()
    }
    property var networkHost: null
    // App chỉ thiết lập Tailscale được từng lượt, và lượt đã bỏ vẫn chạy nốt. Lượt sau xếp hàng đợi nó xong.
    // Còn đang hỏi cài (installAsking) thì lượt mới chưa bắt đầu, nên kết quả về lúc đó là của lượt đã bỏ.
    property bool networkBusy: false
    property bool networkQueued: false
    // Không dùng installDialog.visible: bấm xong hộp còn hiện vài trăm ms, mà Tailscale đã có sẵn thì báo xong ngay lúc đó.
    property bool installAsking: false
    function askInstall() {
        installAsking = true
        installDialog.open()
    }
    // Một lượt vừa xong. Trả true nếu đó là lượt đã bỏ và lượt đang đợi được chạy thay.
    function networkIdle() {
        networkBusy = false
        if (!networkQueued) return false
        startNetworkSetup(false)
        return true
    }
    Connections {
        target: ComputerManager
        function onCloudTailscaleSwitchNeeded(agent) {
            if (page.networkIdle() || installAsking) return
            if (!page.networkHost || agent !== page.networkHost.agent_id)
                return
            switchDialog.open()
        }
        function onCloudTailscaleSetupFinished(agent, error) {
            if (page.networkIdle() || installAsking) return
            if (page.installFirst) {
                if (error) {
                    page.abandonInstall(error)
                    return
                }
                page.catalog = "loading"
                page.send("reserve")
                return
            }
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
            page.send("resume")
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
                askInstall()
                return
            }
            startNetworkSetup(false)
            return
        }
        pilotHost = host
        ComputerManager.loadPilotHost(host)
        openDesktop()
    }

    function startNetworkSetup(allowSwitch) {
        installAsking = false
        if (!installFirst) connectStage = "network"
        networkQueued = networkBusy
        if (networkQueued) return
        networkBusy = true
        if (installFirst) ComputerManager.installPilotTailscale(pcName)
        else ComputerManager.setupPilotTailscale(pcName, credential, attempt, allowSwitch)
    }
    function cancelNetworkSetup(message) {
        installAsking = false
        networkHost = null
        failLaunch(message)
    }
    CrashDialog {
        id: crashDialog
        onAnswered: function(send) { ComputerManager.answerCrash(send) }
    }
    Dialog {
        id: installDialog
        objectName: "installDialog"
        anchors.centerIn: parent
        modal: true
        title: qsTr("Cài thành phần kết nối")
        footer: DialogButtonBox {
            Button { text: qsTr("Cài và tiếp tục"); highlighted: true; DialogButtonBox.buttonRole: DialogButtonBox.AcceptRole }
            Button { text: qsTr("Để sau"); DialogButtonBox.buttonRole: DialogButtonBox.RejectRole }
        }
        Label {
            width: 420
            wrapMode: Text.Wrap
            text: qsTr("PC này cần Tailscale để kết nối trực tiếp. PC Cloud sẽ tự tải và cài (khoảng 1 phút). Khi Windows hỏi quyền, hãy bấm Yes.")
        }
        onAccepted: page.startNetworkSetup(false)
        onRejected: {
            var message = qsTr("Chưa cài Tailscale nên chưa kết nối được PC này.")
            if (page.installFirst) page.abandonInstall(message)
            else page.cancelNetworkSetup(message)
        }
    }
    Dialog {
        id: switchDialog
        objectName: "switchDialog"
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

    // PC đang tìm, và thời gian tìm tối đa. Còn phải chừa chỗ cho ghép nối và mở hình trong 120 giây chờ hình.
    property var pilotHost: null
    property int discoveryMs: 45000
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
        running: page.catalog === "ready" && !page.confirmingEnd && (page.session === "arming" || page.session === "committing")
        onTriggered: {
            page.catalog = "loading"
            page.send("resume")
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
            page.repairFor = ""
            page.launchDesktop()
        }
    }
    function openDesktop() {
        connectStage = "pair"
        var row = computers.indexOfAgent(pcName)
        if (row >= 0) {
            if (deadline && repairFor !== attempt && computers.isPaired(row)) {
                discoveryLimit = 0
                launchDesktop()
                return
            }
            ComputerManager.setPilotPair(credential, attempt)
            pairing = computers.pairComputerViaPcCloud(row, computers.generatePinString())
            if (pairing) {
                discoveryLimit = 0
                session = "connecting"
                return
            }
            ComputerManager.setPilotPair("", "")
        }
        // Chưa thấy PC, hoặc PC app nhớ từ trước chưa lên mạng ở địa chỉ mới. Vừa vào mạng thì vài giây đầu chưa thông: dò tiếp.
        if (!discoveryLimit) discoveryLimit = Date.now() + discoveryMs
        if (Date.now() < discoveryLimit) {
            if (pilotHost) ComputerManager.loadPilotHost(pilotHost)
            discovery.restart()
            return
        }
        discoveryLimit = 0
        notice = qsTr("Không kết nối được tới PC. Hãy thử lại sau ít phút.")
        failLaunch()
    }
    // Ghép nối xong (hoặc vừa thấy PC) thì phải đợi lần hỏi máy kế tiếp, khoảng 3 giây một lần, app mới biết là
    // đã ghép nối và có mục Desktop. Báo lỗi ngay sẽ hủy luôn phiên chưa lên hình.
    property double launchLimit: 0
    Timer {
        id: launching
        interval: 500
        onTriggered: {
            // Hết giờ hoặc đã sang lần giữ máy khác thì thôi.
            if (page.session === "connecting") page.launchDesktop()
            else page.launchLimit = 0
        }
    }
    property string launchError: ""
    function failLaunch(message) {
        launchError = message || notice
        notice = launchError
        if (!deadline) { catalog = "loading"; send("cancel") }
        else reload()
    }
    function launchDesktop() {
        var desktop = computers.createPilotDesktop(pcName, deadline)
        if (!desktop) {
            if (!launchLimit) launchLimit = Date.now() + 15000
            if (Date.now() < launchLimit) { session = "connecting"; launching.restart(); return }
            launchLimit = 0
            notice = qsTr("Không mở được màn hình của PC. Hãy thử lại hoặc chọn PC khác.")
            failLaunch()
            return
        }
        launchLimit = 0
        session = "connecting"
        connectStage = "frame"
        desktop.setPilotAttempt(credential, attempt)
        stackView.push("qrc:/gui/StreamSegue.qml", {
            session: desktop, appName: "Desktop", pilotPage: page
        })
    }
}

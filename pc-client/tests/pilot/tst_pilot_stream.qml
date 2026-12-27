import QtQuick 2.15
import QtQuick.Controls 2.15
import QtTest 1.2
import ComputerManager 1.0
import SystemProperties 1.0
import "../../app/gui" as Gui

// Luồng giữ máy → kết nối → hủy của PilotStreamView với module giả trong stubs/
// (server, Tailscale, pairing). Chạy được không cần mạng.
Item {
    id: root
    width: 1280
    height: 600
    property var pushed: []
    // PilotStreamView gọi stackView.push(...) của main.qml.
    QtObject {
        id: stackView
        function push(url, properties) { root.pushed = root.pushed.concat([properties]) }
    }
    Component { id: fixture; Gui.PilotStreamView { anchors.fill: parent } }

    TestCase {
        name: "PilotStream"
        when: windowShown
        property var page
        property var api
        readonly property var offers: [{agent: "a", name: "Máy A", minutes: 30, price: 15000, gpu: "RTX 3080", ram_mb: 32768, rtt_ms: 18}]

        function init() {
            root.pushed = []
            ComputerManager.reset()
            page = createTemporaryObject(fixture, root)
            verify(page !== null)
            api = ComputerManager.api
            page.credential = "token"
            page.login()
            answer("", {status: "available", agent: "a", name: "Máy A", minutes: 30, offers: offers, trial: "available"}, 200)
            compare(page.view, "offers")
        }
        // Trả lời yêu cầu gần nhất mà app đã gửi.
        function answer(action, state, status) {
            compare(api.last().action, action)
            api.completed(action, state, status)
        }
        // Vòng hỏi 1 giây/lần khi server đang chuẩn bị máy.
        function answerPoll(state, status) {
            tryVerify(function() { return api.last().action === "resume" })
            api.completed("resume", state, status)
        }
        function host() {
            return {agent_id: "a", connect_mode: "tailscale"}
        }
        function click(name) {
            var button = findChild(page, name)
            verify(button !== null, name)
            tryVerify(function() { return button.visible && button.enabled })
            mouseClick(button)
        }
        function test_asksOnceToSendCrashReport_data() {
            return [{tag: "gửi", button: "sendCrash", send: true}, {tag: "không gửi", button: "skipCrash", send: false}]
        }
        function test_asksOnceToSendCrashReport(data) {
            ComputerManager.crashed = true
            page = createTemporaryObject(fixture, root)
            click(data.button)
            compare(ComputerManager.crashAnswers, [data.send])
            page = createTemporaryObject(fixture, root)
            compare(findChild(page, data.button).visible, false)
        }
        function reserve() {
            click("play0")
            compare(page.view, "connect")
            verify(!findChild(page, "cancelConnect").enabled, "chưa giữ được máy thì chưa có gì để hủy")
            answer("reserve", {status: "arming", agent: "a", name: "Máy A", minutes: 30, attempt: "id1", deadline: 0}, 200)
            compare(page.view, "connect")
            compare(page.connectStep(page.session, page.connectStage), 0)
        }

        function test_reserveConnectsThroughTailscaleAndPairing() {
            reserve()
            answerPoll({status: "pending", agent: "a", name: "Máy A", minutes: 30, attempt: "id1", deadline: 0, host: host()}, 200)
            compare(page.connectStep(page.session, page.connectStage), 1)
            compare(ComputerManager.setups, 1)
            ComputerManager.cloudTailscaleSetupFinished("a", "")
            answer("resume", {status: "pending", agent: "a", name: "Máy A", minutes: 30, attempt: "id1", deadline: 0, host: host()}, 200)
            compare(page.connectStep(page.session, page.connectStage), 2)
            ComputerManager.model.cloudPairCompleted("a", "")
            compare(page.connectStep(page.session, page.connectStage), 3)
            compare(root.pushed.length, 1)
            compare(page.view, "connect")
        }

        // Vừa vào mạng thì lần dò đầu hay hết giờ. Phải dò lại, và chờ được cả PC app đã biết nhưng chưa thấy lên mạng.
        function test_keepsLookingForTheRentedPc_data() {
            return [{tag: "app chưa biết PC", row: -1, pairable: true}, {tag: "PC cũ chưa lên mạng", row: 0, pairable: false}]
        }
        function test_keepsLookingForTheRentedPc(data) {
            ComputerManager.model.row = data.row
            ComputerManager.model.pairable = data.pairable
            reserve()
            answerPoll({status: "pending", agent: "a", attempt: "id1", deadline: 0, host: {agent_id: "a", connect_mode: "public"}}, 200)
            tryVerify(function() { return ComputerManager.probes.length >= 3 }, 4000, "chỉ dò " + ComputerManager.probes.length + " lần")
            compare(api.requests.filter(function(r) { return r.action === "cancel" }).length, 0, "còn thời gian thì chưa được hủy phiên")
            compare(ComputerManager.probes.filter(function(agent) { return agent !== "a" }).length, 0)
            ComputerManager.model.row = 0
            ComputerManager.model.pairable = true
            tryVerify(function() { return page.pairing }, 2000)
            var probes = ComputerManager.probes.length
            wait(1200)
            compare(ComputerManager.probes.length, probes, "thấy PC rồi thì thôi dò")
            ComputerManager.model.cloudPairCompleted("a", "")
            compare(root.pushed.length, 1)
        }
        function test_givesUpWhenTheRentedPcNeverAnswers() {
            ComputerManager.model.row = -1
            reserve()
            page.discoveryMs = 1200
            answerPoll({status: "pending", agent: "a", attempt: "id1", deadline: 0, host: {agent_id: "a", connect_mode: "public"}}, 200)
            tryVerify(function() { return api.last().action === "cancel" }, 5000)
            var probes = ComputerManager.probes.length
            answer("cancel", {status: "cleanup", agent: "a", name: "Máy A", attempt: "id1", deadline: 0}, 200)
            wait(1200)
            compare(ComputerManager.probes.length, probes, "hủy rồi thì không dò nữa")
        }

        function test_cancelIgnoresLateReplies() {
            reserve()
            // Vòng hỏi "arming" đã gửi resume, người thuê bấm Hủy trước khi có trả lời.
            tryVerify(function() { return api.last().action === "resume" })
            click("cancelConnect")
            compare(api.last().action, "cancel")
            compare(api.last().attempt, "id1")
            api.completed("resume", {status: "pending", agent: "a", attempt: "id1", deadline: 0, host: host()}, 200)
            compare(ComputerManager.setups, 0, "trả lời muộn không được mở kết nối")
            compare(root.pushed.length, 0)
            answer("cancel", {status: "cleanup", agent: "a", name: "Máy A", attempt: "id1", deadline: 0}, 200)
            compare(page.view, "offers")
            var notice = findChild(page, "offersNotice").text
            verify(notice.indexOf("Đã hủy") === 0, notice)
            verify(notice.indexOf("dọn") < 0, "dọn máy là việc của chủ máy: " + notice)
            verify(notice.indexOf("Lượt miễn phí tạm chưa dùng được") > 0, notice)
            verify(notice.indexOf("thuê được máy khác") < 0, "không có ví thì không thuê trả tiền được: " + notice)
            verify(!findChild(page, "trialBanner").visible, "không mời dùng lượt đang bị giữ")
            // Trả lời của resume về sau cả trả lời của cancel.
            api.completed("resume", {status: "pending", agent: "a", attempt: "id1", deadline: 0, host: host()}, 200)
            compare(ComputerManager.setups, 0)
            compare(page.view, "offers")
            // Hủy xong thì lần sau hoạt động bình thường.
            page.reload()
            answer("", {status: "available", agent: "a", offers: offers, trial: "available"}, 200)
            reserve()
        }

        function test_cancelDuringPairing() {
            reserve()
            answerPoll({status: "pending", agent: "a", attempt: "id1", deadline: 0, host: {agent_id: "a", connect_mode: "public"}}, 200)
            compare(page.connectStep(page.session, page.connectStage), 2)
            click("cancelConnect")
            ComputerManager.model.cloudPairCompleted("a", "")
            compare(root.pushed.length, 0, "ghép đôi xong sau khi hủy thì không mở stream")
        }

        function test_desktopOpensOnceTheHostListsIt_data() {
            return [{tag: "lần đầu", deadline: 0}, {tag: "đang tính giờ", deadline: Date.now() + 600000}]
        }
        function test_desktopOpensOnceTheHostListsIt(data) {
            reserve()
            answerPoll({status: data.deadline ? "active" : "pending", agent: "a", attempt: "id1", deadline: data.deadline, host: {agent_id: "a", connect_mode: "public"}}, 200)
            ComputerManager.model.notReady = 2
            ComputerManager.model.cloudPairCompleted("a", "")
            compare(api.last().action, "resume", "chưa mở được ngay thì chờ, không hủy phiên")
            compare(page.view, "connect")
            tryVerify(function() { return root.pushed.length === 1 })
        }
        function test_cancelWhileWaitingForDesktop() {
            reserve()
            answerPoll({status: "pending", agent: "a", attempt: "id1", deadline: 0, host: {agent_id: "a", connect_mode: "public"}}, 200)
            ComputerManager.model.notReady = 2
            ComputerManager.model.cloudPairCompleted("a", "")
            click("cancelConnect")
            wait(1200)
            compare(root.pushed.length, 0)
        }

        // Hết giờ trong lúc chờ desktop: dừng chờ, không mở stream cho phiên đã hết hạn và không đụng tới lần giữ máy sau.
        function test_expiryStopsWaitingForDesktop() {
            var end = Date.now() + 1500
            var active = {status: "active", agent: "a", name: "Máy A", minutes: 30, attempt: "id1", deadline: end, offers: [], trial: "used"}
            page.reload()
            answer("", active, 200)
            click("resumeSession")
            answer("resume", {status: "active", agent: "a", attempt: "id1", deadline: end, host: {agent_id: "a", connect_mode: "public"}}, 200)
            ComputerManager.model.notReady = 1000
            ComputerManager.model.cloudPairCompleted("a", "")
            compare(page.session, "connecting")
            tryCompare(page, "session", "expired", 4000)
            ComputerManager.model.notReady = 0
            wait(700)
            compare(page.session, "expired")
            compare(root.pushed.length, 0)
        }
        function test_waitingForDesktopDoesNotTouchTheNextRental() {
            reserve()
            answerPoll({status: "pending", agent: "a", attempt: "id1", deadline: 0, host: {agent_id: "a", connect_mode: "public"}}, 200)
            ComputerManager.model.notReady = 1000
            ComputerManager.model.cloudPairCompleted("a", "")
            // Phiên này đã xong, khách giữ máy khác trước lần thử mở desktop kế tiếp.
            page.attempt = "id2"
            page.session = "arming"
            wait(700)
            compare(page.session, "arming", "vẫn hỏi trạng thái của lần giữ máy mới")
            compare(page.launchLimit, 0)
            ComputerManager.model.notReady = 0
        }

        // Phiên A còn 1 giây thì khách bấm Tiếp tục chơi; mode: public hoặc tailscale.
        function resumeWithOneSecondLeft(mode) {
            var end = Date.now() + 1000
            page.reload()
            answer("", {status: "active", agent: "a", name: "Máy A", minutes: 30, attempt: "id1", deadline: end, offers: [], trial: "used"}, 200)
            click("resumeSession")
            answer("resume", {status: "active", agent: "a", attempt: "id1", deadline: end, host: {agent_id: "a", connect_mode: mode}}, 200)
        }
        function reserveB() {
            click("play0")
            answer("reserve", {status: "arming", agent: "b", name: "Máy B", minutes: 30, attempt: "id2", deadline: 0}, 200)
            compare(page.session, "arming")
        }
        readonly property var stateB: ({status: "available", agent: "b", name: "Máy B", minutes: 30, trial: "available",
                                        offers: [{agent: "b", name: "Máy B", minutes: 30, price: 15000, gpu: "RTX", ram_mb: 32768, rtt_ms: 18}]})
        function test_lateWorkOfAnExpiredSessionDoesNotCancelTheNext_data() {
            return [{tag: "Tailscale báo lỗi", mode: "tailscale"}, {tag: "đang tìm PC", mode: "public"}]
        }
        function test_lateWorkOfAnExpiredSessionDoesNotCancelTheNext(data) {
            ComputerManager.model.row = -1
            resumeWithOneSecondLeft(data.mode)
            tryCompare(page, "session", "expired", 4000)
            click("leaveEnded")
            answer("", stateB, 200)
            reserveB()
            ComputerManager.model.row = 0
            ComputerManager.model.pairable = false
            if (data.mode === "tailscale")
                ComputerManager.cloudTailscaleSetupFinished("a", "Tailscale lỗi")
            wait(700)
            compare(api.requests.filter(function(r) { return r.action === "cancel" }).length, 0)
            compare(page.session, "arming")
        }
        function test_latePairingOfAnExpiredSessionOpensNothing() {
            resumeWithOneSecondLeft("public")
            tryCompare(page, "session", "expired", 4000)
            ComputerManager.model.cloudPairCompleted("a", "")
            compare(root.pushed.length, 0)
            compare(page.view, "ended")
        }
        // Hủy lúc đang thiết lập Tailscale thì lượt đó vẫn chạy nốt: máy giữ sau phải đợi, không được báo lỗi rồi hủy.
        function test_nextRentalWaitsForTheRunningNetworkSetup_data() {
            return [{tag: "xong", error: ""}, {tag: "lỗi", error: "Không lấy được khóa"}, {tag: "hỏi chuyển mạng", ask: true}]
        }
        function test_nextRentalWaitsForTheRunningNetworkSetup(data) {
            reserve()
            answerPoll({status: "pending", agent: "a", attempt: "id1", deadline: 0, host: host()}, 200)
            compare(ComputerManager.setups, 1)
            click("cancelConnect")
            answer("cancel", {status: "cleanup", agent: "a", name: "Máy A", attempt: "id1", deadline: 0}, 200)
            page.reload()
            answer("", stateB, 200)
            reserveB()
            answerPoll({status: "pending", agent: "b", attempt: "id2", deadline: 0, host: {agent_id: "b", connect_mode: "tailscale"}}, 200)
            compare(ComputerManager.setups, 1, "lượt trước chưa xong thì chờ")
            if (data.ask) ComputerManager.cloudTailscaleSwitchNeeded("a")
            else ComputerManager.cloudTailscaleSetupFinished("a", data.error)
            compare(ComputerManager.setups, 2, "lượt trước xong thì chạy lượt của máy mới")
            ComputerManager.cloudTailscaleSetupFinished("b", "")
            compare(api.last().action, "resume")
            compare(api.last().attempt, "id2")
        }

        // Lượt cài đã hủy xong lúc app đang hỏi lại "Cài và tiếp tục" cho cùng PC: chưa trả lời thì chưa làm gì.
        function test_oldNetworkSetupDoesNotAnswerTheInstallDialog_data() {
            return [{tag: "xong", error: ""}, {tag: "lỗi", error: "Cài lỗi"}, {tag: "hỏi chuyển mạng", ask: true}]
        }
        function test_oldNetworkSetupDoesNotAnswerTheInstallDialog(data) {
            ComputerManager.tailscaleInstalled = false
            var active = {status: "active", agent: "a", name: "Máy A", minutes: 30, attempt: "id1", deadline: Date.now() + 600000, offers: [], trial: "used"}
            page.reload()
            answer("", active, 200)
            for (var i = 0; i < 2; i++) {
                page.reconnect(Date.now()) // không bấm chuột: hộp hỏi cài đang đóng còn chắn nút
                answer("resume", Object.assign({}, active, {host: host()}), 200)
                if (i === 0) {
                    page.startNetworkSetup(false) // như bấm "Cài và tiếp tục"
                    page.cancelRequested()
                    answer("", active, 200)
                }
            }
            var sent = api.requests.length
            if (data.ask) ComputerManager.cloudTailscaleSwitchNeeded("a")
            else ComputerManager.cloudTailscaleSetupFinished("a", data.error)
            compare(api.requests.length, sent)
            verify(page.networkHost !== null, "lần kết nối mới vẫn chờ người dùng trả lời")
            compare(findChild(page, "switchDialog").visible, false)
            page.startNetworkSetup(false)
            compare(ComputerManager.setups, 2)
        }

        // Khách mới: cài Tailscale xong mới giữ máy, để thời gian cài không ăn vào hạn chờ hình.
        function listTailscalePc() {
            ComputerManager.tailscaleInstalled = false
            page.reload()
            answer("", {status: "available", agent: "a", name: "Máy A", minutes: 30, trial: "available",
                        offers: [Object.assign({}, offers[0], {connect_mode: "tailscale"})]}, 200)
        }
        function sent(action) { return api.requests.filter(function(r) { return r.action === action }).length }
        function test_installsTailscaleBeforeReserving() {
            listTailscalePc()
            click("play0")
            var dialog = findChild(page, "installDialog")
            tryVerify(function() { return dialog.opened })
            compare(sent("reserve"), 0, "đang hỏi thì chưa giữ máy")
            dialog.accept()
            compare(ComputerManager.installs, 1)
            compare(sent("reserve"), 0, "đang cài thì chưa giữ máy")
            compare(page.view, "connect")
            ComputerManager.tailscaleInstalled = true
            ComputerManager.cloudTailscaleSetupFinished("a", "")
            answer("reserve", {status: "arming", agent: "a", name: "Máy A", minutes: 30, attempt: "id1", deadline: 0}, 200)
            compare(page.installFirst, false)
            answerPoll({status: "pending", agent: "a", attempt: "id1", deadline: 0, host: host()}, 200)
            compare(dialog.visible, false, "không hỏi cài lần hai")
            compare(ComputerManager.setups, 1, "giữ máy rồi mới lấy khóa vào mạng")
        }
        function test_stoppingTheInstallHoldsNothing_data() {
            return [{tag: "để sau"}, {tag: "hủy", accept: true}, {tag: "cài lỗi", accept: true, error: "Không tải được bộ cài"}]
        }
        function test_stoppingTheInstallHoldsNothing(data) {
            listTailscalePc()
            click("play0")
            var dialog = findChild(page, "installDialog")
            tryVerify(function() { return dialog.opened })
            if (data.accept) dialog.accept()
            else dialog.reject()
            tryVerify(function() { return !dialog.visible })
            if (data.error) ComputerManager.cloudTailscaleSetupFinished("a", data.error)
            else if (data.accept) click("cancelConnect")
            compare(page.installFirst, false)
            answer("", {status: "available", agent: "a", offers: offers, trial: "available"}, 200)
            compare(page.view, "offers")
            verify(findChild(page, "offersNotice").text.length > 0)
            if (data.error) compare(findChild(page, "offersNotice").text, data.error)
            compare(sent("reserve"), 0)
            compare(sent("cancel"), 0, "chưa giữ máy thì không có gì để hủy")
            // Lượt cài đã bỏ xong muộn thì không tự giữ máy.
            ComputerManager.cloudTailscaleSetupFinished("a", "")
            compare(sent("reserve"), 0)
        }
        // Lượt cài đã bỏ xong ngay lúc app hỏi lại: bấm cài thì báo xong tức thì, không được đứng chờ.
        function test_installFinishingWhileAskedAgain() {
            listTailscalePc()
            click("play0")
            var dialog = findChild(page, "installDialog")
            tryVerify(function() { return dialog.opened })
            dialog.accept()
            page.cancelRequested()
            tryVerify(function() { return !dialog.visible })
            listTailscalePc()
            click("play0")
            tryVerify(function() { return dialog.opened })
            ComputerManager.cloudTailscaleSetupFinished("a", "")
            compare(sent("reserve"), 0, "chưa trả lời thì chưa làm gì")
            dialog.accept()
            verify(dialog.visible, "hộp hỏi còn đang đóng")
            ComputerManager.cloudTailscaleSetupFinished("a", "")
            compare(sent("reserve"), 1)
        }
        // Lần đọc danh sách gửi ngay trước khi bấm Chơi, trả lời về lúc đang cài: không được đổi sang máy khác.
        function test_lateLookupDoesNotChangeThePcBeingInstalledFor() {
            listTailscalePc()
            page.reload()
            page.catalog = "ready"
            page.pcName = "b"
            page.offers = [{agent: "b", name: "Máy B", minutes: 30, price: 0, connect_mode: "tailscale"}]
            page.reserveOffer(0)
            verify(page.installFirst)
            var dialog = findChild(page, "installDialog")
            tryVerify(function() { return dialog.opened })
            api.completed("", {status: "available", agent: "a", name: "Máy A", minutes: 30, offers: offers, trial: "available"}, 200)
            compare(page.view, "connect")
            dialog.accept()
            // Hộp modal còn đang đóng thì chặn cú bấm Hủy ở dưới.
            tryVerify(function() { return !dialog.visible })
            ComputerManager.tailscaleInstalled = true
            ComputerManager.cloudTailscaleSetupFinished("b", "")
            compare(api.last().action, "reserve")
            compare(page.pcName, "b")
            answer("reserve", {status: "arming", agent: "b", name: "Máy B", minutes: 30, attempt: "id2", deadline: 0}, 200)
            click("cancelConnect")
            compare(api.last().action, "cancel", "giữ máy rồi thì Hủy phải báo server")
        }
        function test_publicPcNeedsNoInstall() {
            ComputerManager.tailscaleInstalled = false
            page.reload()
            answer("", {status: "available", agent: "a", trial: "available", offers: [Object.assign({}, offers[0], {connect_mode: "public"})]}, 200)
            click("play0")
            compare(api.last().action, "reserve")
        }

        function test_cancelReconnectKeepsRunningSession() {
            var end = Date.now() + 600000
            var active = {status: "active", agent: "a", name: "Máy A", minutes: 30, attempt: "id1", deadline: end, offers: [], trial: "used"}
            page.reload()
            answer("", active, 200)
            compare(page.view, "session")
            click("resumeSession")
            compare(api.last().action, "resume")
            click("cancelConnect")
            compare(api.last().action, "", "phiên đang tính giờ: chỉ đọc lại trạng thái, không gửi cancel")
            answer("", active, 200)
            compare(page.view, "session")
            compare(page.deadline, end)
        }

        function test_waitTimeoutKeepsTrial() {
            reserve()
            answerPoll({}, 410)
            answer("", {status: "cleanup", agent: "a", name: "Máy A", attempt: "id1", deadline: 0,
                        offers: [{agent: "b", name: "Máy B", minutes: 0}], trial: "cleanup"}, 200)
            compare(page.view, "offers")
            compare(page.catalog, "ready", "không hiện thẻ lỗi tải danh sách")
            var notice = findChild(page, "offersNotice").text
            verify(notice.indexOf("lượt của bạn vẫn còn") > 0, notice)
            verify(notice.indexOf("Hết giờ") < 0, notice)
            verify(findChild(page, "pilotPriceNote").visible)
        }

        function test_noticeRecoversAfterFailedReload() {
            reserve()
            answerPoll({}, 410)
            answer("", {}, 0)
            compare(page.catalog, "error")
            click("retryOffers")
            answer("", {status: "cleanup", agent: "a", name: "Máy A", attempt: "id1", deadline: 0, offers: offers, trial: "cleanup"}, 200)
            verify(page.notice.indexOf("PC chưa sẵn sàng kịp") === 0, page.notice)
        }

        function test_expiredResumeShowsEnded() {
            page.reload()
            answer("", {status: "active", agent: "a", name: "Máy A", minutes: 30, attempt: "id1", deadline: Date.now() + 600000, offers: []}, 200)
            click("resumeSession")
            answer("resume", {}, 410)
            answer("", {status: "expired", agent: "a", name: "Máy A", attempt: "id1", deadline: Date.now() - 1, offers: offers}, 200)
            compare(page.view, "ended")
        }

        function test_endSession() {
            page.reload()
            answer("", {status: "active", agent: "a", name: "Máy A", minutes: 30, attempt: "id1", deadline: Date.now() + 600000, offers: []}, 200)
            page.endRequested()
            answer("end", {status: "expired", agent: "a", attempt: "id1", deadline: Date.now() - 1}, 200)
            answer("", {status: "expired", agent: "a", attempt: "id1", deadline: Date.now() - 1, offers: offers}, 200)
            compare(page.view, "offers", "tự kết thúc thì về danh sách, không hiện Hết giờ")
            verify(findChild(page, "offersNotice").text.indexOf("Đã kết thúc phiên") === 0)
        }

        function test_emptyListRefreshesItself() {
            page.windowState = "active"
            page.reload()
            // Chu kỳ lấy từ server; 5 giây là mức thấp nhất app chấp nhận.
            answer("", {status: "empty", offers: [], trial: "closed", refresh: {active: 5}}, 200)
            compare(page.catalog, "empty")
            var sent = api.requests.length
            tryVerify(function() { return api.requests.length > sent }, 7000)
            compare(api.last().action, "")
        }

        // Ở cửa sổ khác thì hỏi thưa, thu nhỏ thì ngừng, quay lại mà dữ liệu đã cũ thì hỏi ngay.
        function test_listFollowsTheWindow() {
            var timer = findChild(page, "listTimer"), sent = api.requests.length
            page.windowState = "active"
            compare([timer.running, timer.interval], [true, 15000])
            page.windowState = "background"
            compare([timer.running, timer.interval], [true, 60000])
            page.windowState = "hidden"
            verify(!timer.running)
            page.windowState = "active"
            verify(timer.running)
            compare(api.requests.length, sent, "vừa hỏi xong thì không hỏi lại")
            page.windowState = "hidden"
            page.askedAt = Date.now() - 16000
            page.windowState = "background"
            compare(api.requests.length, sent, "16 giây chưa cũ với app ở nền")
            page.windowState = "active"
            compare(api.requests.length, sent + 1)
            compare(api.last().action, "")
            // Đang giữ máy: việc của danh sách không chen vào.
            click("play0")
            sent = api.requests.length
            page.askedAt = 0
            page.windowState = "background"
            page.windowState = "active"
            compare(api.requests.length, sent)
        }

        // Màn phiên và việc gửi lại yêu cầu kết thúc không theo cửa sổ: thu nhỏ vẫn chạy.
        function test_minimizedStillSendsTheEnd() {
            openSession()
            page.windowState = "hidden"
            page.endRequested()
            answer("end", {}, 0)
            compare(page.catalog, "error")
            verify(!findChild(page, "retryTimer").running)
            var sent = api.requests.length
            tryVerify(function() { return api.requests.length > sent }, 11500)
            compare(api.last().action, "end")
        }

        function test_backFromBreakRetriesAtOnce() {
            page.windowState = "active"
            page.reload()
            answer("", {}, 0)
            page.reload()
            answer("", {}, 0)
            var timer = findChild(page, "retryTimer")
            compare([timer.running, timer.interval], [true, 60000], "lần hỏng thứ hai thì đợi lâu hơn")
            page.windowState = "hidden"
            verify(!timer.running)
            page.askedAt = Date.now() - 31000
            var sent = api.requests.length
            page.windowState = "active"
            compare(api.requests.length, sent + 1)
            compare(page.catalog, "loading")
        }

        function test_networkErrorKeepsDetail() {
            page.reload()
            answer("", {}, 0)
            compare(page.catalog, "error")
            compare(page.errorDetail, "session HTTP 0")
            click("retryOffers")
            compare(page.catalog, "loading")
        }

        // ---- Thuê trả tiền ----
        function packages(price) { return [30, 60, 90, 120].map(function(m) { return {minutes: m, hold: price * m / 60} }) }
        readonly property var paidOffers: [{agent: "a", name: "Máy A", minutes: 0, price: 12000, paid: true, mode: "rent", reason: "", packages: packages(12000), gpu: "RTX 5070", ram_mb: 32768, rtt_ms: 18}]
        function money(available, held) { return {balance: available + (held || 0), held: held || 0, available: available} }
        function rental(extra) {
            return Object.assign({agent: "a", status: "held", price: 12000, minutes: 60, hold: 12000, charged: 0, refunded: 0,
                                  used_minutes: 0, started_at: 1, ended_at: 0, end_reason: "", holding: false}, extra || {})
        }
        function paidList(available) {
            page.reload()
            answer("", {status: "empty", offers: paidOffers, trial: "used", wallet: money(available)}, 200)
        }
        function playing(extra) {
            return Object.assign({status: "active", agent: "a", name: "Máy A", minutes: 60, attempt: "id1", deadline: Date.now() + 3000000,
                                  offers: [], trial: "used", wallet: money(8000, 12000), rental: rental()}, extra || {})
        }
        function openSession(extra) {
            page.reload()
            answer("", playing(extra), 200)
            compare(page.view, "session")
        }
        // Hộp thoại nằm ở lớp phủ của cửa sổ, findChild(page) không thấy: tìm từ chính hộp thoại.
        function inDialog(dialog, name) {
            var item = findChild(findChild(page, dialog).contentItem.parent, name)
            verify(item !== null, name)
            return item
        }

        function test_oldServerOrPaymentsOffLooksTheSame() {
            verify(!findChild(page, "walletBar").visible)
            verify(findChild(page, "pilotPriceNote").visible)
            compare(findChild(page, "play0").text, "Chơi ngay")
            click("play0")
            compare(api.last().minutes, 0, "lượt miễn phí không gửi thời lượng")
        }

        function test_rentChoosesDurationAndHoldsMoney() {
            paidList(20000)
            verify(findChild(page, "walletBar").visible)
            verify(!findChild(page, "pilotPriceNote").visible)
            compare(findChild(page, "play0").text, "Thuê máy")
            click("play0")
            var dialog = findChild(page, "rentDialog")
            tryVerify(function() { return dialog.opened })
            compare(dialog.cost, 12000)
            verify(dialog.ready)
            inDialog("rentDialog", "rent90").clicked()
            compare(dialog.cost, 18000)
            verify(dialog.ready)
            inDialog("rentDialog", "rent120").clicked()
            compare(dialog.missing, 4000)
            verify(!inDialog("rentDialog", "confirmRent").enabled, "thiếu tiền thì không giữ máy")
            // Giá đổi trong lúc hộp đang mở: tính lại theo giá mới.
            page.lookupRequested()
            answer("", {status: "empty", offers: [Object.assign({}, paidOffers[0], {price: 10000, packages: packages(10000)})], trial: "used", wallet: money(20000)}, 200)
            compare(dialog.cost, 20000)
            verify(dialog.ready)
            inDialog("rentDialog", "confirmRent").clicked()
            compare([api.last().action, api.last().agent, api.last().minutes, api.last().price], ["reserve", "a", 120, 10000])
            compare(page.view, "connect")
            answer("reserve", {status: "arming", agent: "a", name: "Máy A", minutes: 120, attempt: "id1", deadline: 0,
                               rental: rental({minutes: 120, hold: 20000, started_at: 0})}, 200)
            tryVerify(function() { return !dialog.visible })
            click("cancelConnect")
            answer("cancel", {status: "cleanup", agent: "a", name: "Máy A", attempt: "id1", deadline: 0,
                              rental: rental({status: "released", started_at: 0, end_reason: "cancel"})}, 200)
            compare(page.view, "offers")
            verify(page.notice.indexOf("không trừ tiền") > 0, page.notice)
            compare(findChild(page, "offersNotice").text, page.notice, "thuê trả tiền thì máy chờ dọn không liên quan tới khách")
        }
        // App hiện đúng gói và số tiền server gửi, không tự tính theo giá.
        function test_rentShowsOnlyServerPackages() {
            page.reload()
            var odd = Object.assign({}, paidOffers[0], {packages: [{minutes: 45, hold: 7777}, {minutes: 300, hold: 50000}]})
            answer("", {status: "empty", offers: [odd], trial: "used", wallet: money(20000)}, 200)
            page.openRent("a")
            var dialog = findChild(page, "rentDialog")
            tryVerify(function() { return dialog.opened })
            compare([dialog.minutes, dialog.cost, dialog.ready], [45, 7777, true], "không có gói 1 giờ thì chọn gói đầu")
            inDialog("rentDialog", "rent300").clicked()
            compare(dialog.missing, 30000)
            // Gói đang chọn biến mất, hoặc server nói không thuê được nữa: không cho bấm thuê.
            inDialog("rentDialog", "rent45").clicked()
            page.lookupRequested()
            answer("", {status: "empty", offers: [Object.assign({}, odd, {packages: [{minutes: 300, hold: 50000}]})], trial: "used", wallet: money(90000)}, 200)
            verify(!dialog.ready)
            var sent = api.requests.length
            page.rentOffer("a", 45)
            compare(api.requests.length, sent)
            page.lookupRequested()
            answer("", {status: "empty", offers: [Object.assign({}, odd, {mode: "none", reason: "cleanup_limit"})], trial: "used", wallet: money(90000)}, 200)
            verify(!dialog.ready)
            verify(!findChild(page, "play0").enabled)
            dialog.close()
        }

        // Lượt miễn phí chờ máy trước nhưng có ví: nói rõ vẫn thuê được máy khác.
        function test_heldFreeTurnStillRents() {
            page.reload()
            answer("", {status: "cleanup", agent: "z", name: "Máy Z", attempt: "id0", deadline: 0,
                        offers: paidOffers, trial: "cleanup", wallet: money(20000)}, 200)
            var notice = findChild(page, "offersNotice")
            verify(notice.text.indexOf("Lượt miễn phí tạm chưa dùng được") === 0, notice.text)
            verify(notice.text.indexOf("Bạn vẫn thuê được máy khác.") > 0, notice.text)
            verify(findChild(page, "play0").enabled)
            page.reload()
            answer("", {status: "empty", offers: paidOffers, trial: "available", wallet: money(20000)}, 200)
            compare(notice.text, "")
            verify(findChild(page, "trialBanner").visible)
        }

        function test_rentRefusalsExplainWhy_data() {
            return [
                {tag: "thiếu tiền", status: 402, code: "balance_low", error: "Ví không đủ tiền (câu của server)", text: "câu của server", left: 5000},
                {tag: "thiếu tiền, server cũ", status: 402, code: "", error: "insufficient balance", text: "Ví không đủ tiền cho", left: 5000},
                {tag: "giá đổi", status: 409, code: "price_changed", error: "Giá của máy vừa đổi.", text: "Giá của máy vừa đổi"},
                {tag: "lý do mới", status: 409, code: "chưa_từng_thấy", error: "Lý do <b>mới</b>", text: "Lý do bmới/b"},
                {tag: "gói vừa bị bỏ", status: 400, code: "minutes_invalid", error: "Thời lượng này không còn.", text: "Thời lượng này không còn"},
                {tag: "không mã", status: 409, code: "", error: "something new", text: ""}
            ]
        }
        function test_rentRefusalsExplainWhy(data) {
            paidList(20000)
            page.rentOffer("a", 60)
            answer("reserve", {error: data.error, code: data.code}, data.status)
            if (!data.code && data.status === 409)
                compare(page.notice, "PC hoặc phiên vừa thay đổi. Đang làm mới danh sách.", "chữ tiếng Anh không lọt ra màn")
            answer("", {status: "empty", offers: paidOffers, trial: "used", wallet: money(data.left || 20000)}, 200)
            compare(page.view, "offers")
            var shown = findChild(page, "offersNotice").text
            verify(data.text ? shown.indexOf(data.text) >= 0 : shown === "", shown)
            verify(findChild(page, "play0").enabled)
            // Nạp đủ rồi thì lời báo thiếu tiền hết đúng.
            api.walletLoaded(money(50000))
            compare(page.notice === "", data.status === 402 || !data.code)
        }

        function test_topupShowsArrivedMoney() {
            paidList(5000)
            page.openRent("a")
            inDialog("rentDialog", "rentTopup").clicked()
            var dialog = findChild(page, "topupDialog")
            tryVerify(function() { return dialog.opened })
            compare(api.count("topup"), 1)
            verify(!inDialog("topupDialog", "showQr").enabled)
            api.topupLoaded({bank: "MB", account: "0123", account_name: "PC CLOUD", code: "PCCABCDEFGH", min: 10000, max: 20000000, suggested: [30000, 70000]}, 200)
            compare(dialog.amount, 10000, "thiếu 7.000 đ nhưng mức nạp tối thiểu là 10.000 đ")
            verify(dialog.valid)
            inDialog("topupDialog", "topupAmount").text = "7000"
            verify(!dialog.valid)
            inDialog("topupDialog", "topupAmount").text = "50,000"
            verify(dialog.valid)
            inDialog("topupDialog", "showQr").clicked()
            compare(api.extras[api.extras.length - 1], ["qr", 50000])
            verify(page.qrLoading)
            api.topupQrLoaded(20000, "data:cũ")
            compare(page.qrSource, "", "ảnh của số tiền đã đổi thì bỏ")
            api.topupQrLoaded(50000, "")
            verify(!page.qrLoading, "không có ảnh thì vẫn chép tay được")
            tryVerify(function() { return api.count("wallet") > 0 }, 6000)
            api.walletLoaded(money(55000))
            compare(dialog.received, 50000)
            verify(inDialog("topupDialog", "topupReceived").visible)
            api.walletLoaded(money(55000))
            compare(dialog.received, 50000)
            dialog.close()
        }

        // Khách hay mở web ngân hàng: app ở nền vẫn hỏi số dư, thu nhỏ thì ngừng, quay lại thì hỏi ngay.
        function test_topupPollingFollowsTheWindow() {
            page.windowState = "active"
            paidList(5000)
            page.openTopup(0)
            var dialog = findChild(page, "topupDialog"), timer = findChild(dialog, "walletTimer")
            tryVerify(function() { return dialog.opened })
            api.topupLoaded({bank: "MB", account: "0123", account_name: "PC CLOUD", code: "PCCABCDEFGH", min: 10000, max: 20000000}, 200)
            verify(!timer.running, "chưa tạo mã thì chưa chờ tiền")
            dialog.chosen = 50000
            compare([timer.running, timer.interval], [true, 5000])
            page.windowState = "background"
            compare([timer.running, timer.interval], [true, 5000])
            page.windowState = "hidden"
            verify(!timer.running)
            var asked = api.count("wallet")
            page.windowState = "active"
            compare(api.count("wallet"), asked + 1)
            dialog.eager = false
            compare(timer.interval, 15000)
            dialog.chosen = 0
            dialog.chosen = 70000
            compare(timer.interval, 5000, "tạo mã mới thì hỏi nhanh lại")
            dialog.close()
        }

        function test_leavingStreamOffersHoldOrEnd() {
            openSession()
            verify(findChild(page, "sessionText").text.indexOf("tự kết thúc sau khoảng 10 phút") > 0)
            click("holdSession")
            compare(api.extras, [["hold", "id1"]])
            api.held("id1", 0)
            verify(page.notice.indexOf("Chưa báo được") === 0)
            verify(findChild(page, "holdSession").visible, "server chưa nhận thì chưa coi là đang giữ")
            api.held("id1", 200)
            verify(!findChild(page, "holdSession").visible)
            verify(findChild(page, "sessionText").text.indexOf("vẫn tính tiền") > 0)
        }

        function test_endShowsWhatWasCharged() {
            openSession()
            page.endRequested()
            compare(ComputerManager.pendingEnd, "id1")
            answer("end", {status: "expired", agent: "a", attempt: "id1", deadline: 1, rental: rental({end_reason: "end", ended_at: 2})}, 200)
            compare(ComputerManager.pendingEnd, "")
            compare(page.view, "ended")
            compare(findChild(page, "sessionTitle").text, "Đã kết thúc phiên")
            verify(findChild(page, "sessionText").text.indexOf("Đang chốt tiền") > 0)
            answer("", {status: "empty", offers: paidOffers, trial: "used", wallet: money(8000, 12000)}, 200)
            compare(page.view, "ended", "danh sách tải xong không được che mất biên nhận")
            tryVerify(function() { return api.count("receipt") > 0 })
            api.receiptLoaded("id1", rental({status: "settled", charged: 4200, used_minutes: 21, end_reason: "end"}), 200)
            verify(findChild(page, "sessionText").text.indexOf("Đã trừ 4.200 đ cho 21 phút") > 0)
            compare(api.count("wallet"), 1)
            click("leaveEnded")
            answer("", {status: "empty", offers: paidOffers, trial: "used", wallet: money(15800)}, 200)
            compare(page.view, "offers")
        }

        function test_sessionClosedByServerShowsReceipt() {
            openSession()
            page.lookupRequested()
            answer("", {status: "empty", offers: paidOffers, trial: "used", wallet: money(15800)}, 200)
            compare(page.view, "ended")
            api.receiptLoaded("id1", rental({status: "settled", charged: 4200, used_minutes: 21, end_reason: "lost"}), 200)
            compare(findChild(page, "sessionTitle").text, "Phiên đã tự kết thúc")
            compare(findChild(page, "copyAttempt").copied, "id1")
            page.leaveEnded()
            answer("", {status: "expired", agent: "a", attempt: "id1", deadline: 1, offers: paidOffers, wallet: money(15800),
                        rental: rental({status: "settled"})}, 200)
            compare(page.view, "offers", "đã xem rồi thì không hiện lại")
        }

        function test_timeUpShowsReceipt() {
            openSession()
            page.tick(page.deadline)
            compare(page.view, "ended")
            compare(page.receiptAttempt, "id1")
            api.receiptLoaded("id1", {}, 403)
            compare(page.receipt.status, "unknown", "không đọc được thì nói rõ, không quay mãi")
        }

        // Hình đầu đã báo nhưng host mất mạng trước khi xác nhận hạn: không hủy được nữa, phải kết thúc được.
        // ---- Phiên đang ở thiết bị khác cùng tài khoản ----
        readonly property var elsewhere: ({error: "session on another device"})
        function openElsewhere(extra) {
            page.reload()
            answer("", playing(Object.assign({other_device: true}, extra || {})), 200)
            compare(page.view, "session")
            verify(findChild(page, "takeOver").visible)
            verify(!findChild(page, "resumeSession").visible)
            verify(!findChild(page, "holdSession").visible)
        }

        function test_takeOverPairsAgainThenStreams() {
            ComputerManager.model.paired = true   // máy này từng ghép nối, host đã xóa mà app chưa biết
            openElsewhere()
            verify(findChild(page, "sessionText").text.indexOf("thiết bị khác") > 0)
            click("takeOver")
            compare([api.last().action, api.last().attempt], ["takeover", "id1"])
            answer("takeover", playing(), 200)
            compare([api.last().action, api.last().attempt], ["resume", "id1"])
            compare(page.view, "connect")
            answer("resume", playing({host: {agent_id: "a", connect_mode: "public"}}), 200)
            compare(ComputerManager.model.pairs, 1, "phải ghép nối lại để host ngắt thiết bị cũ")
            compare(root.pushed.length, 0)
            ComputerManager.model.cloudPairCompleted("a", "")
            compare(root.pushed.length, 1)
            // Thoát stream rồi chơi tiếp: đã ghép nối ở lần này, không ghép lại.
            page.streamClosed(page.deadline, true)
            answer("", playing(), 200)
            click("resumeSession")
            answer("resume", playing({host: {agent_id: "a", connect_mode: "public"}}), 200)
            compare(ComputerManager.model.pairs, 1)
            compare(root.pushed.length, 2)
        }

        function test_waitingSessionElsewhereDoesNotPoll_data() {
            return [{tag: "arming"}, {tag: "committing"}, {tag: "pending"}]
        }
        function test_waitingSessionElsewhereDoesNotPoll(data) {
            openElsewhere({status: data.tag, deadline: 0, rental: null})
            var sent = api.requests.length
            wait(1200)
            compare(api.requests.length, sent, "không hỏi liên tục vào lời từ chối")
        }

        function test_endFromAnotherDevice() {
            openElsewhere()
            click("endSession")
            tryVerify(function() { return findChild(page, "endDialog").opened })
            findChild(page, "endDialog").accept()
            compare(api.last().action, "takeover")
            compare(ComputerManager.pendingEnd, "", "chưa nhận được phiên thì chưa có gì để gửi lại")
            answer("takeover", playing(), 200)
            compare([api.last().action, api.last().attempt], ["end", "id1"])
            answer("end", {status: "expired", agent: "a", attempt: "id1", deadline: 1, rental: rental({status: "settled", end_reason: "end"})}, 200)
            compare(page.view, "ended")
        }

        function test_streamTakenByAnotherDevice() {
            openSession()
            page.streamClosed(page.deadline, true)
            answer("", playing({other_device: true}), 200)
            compare(page.view, "session")
            verify(findChild(page, "takeOver").visible)
            compare(page.notice, "")
        }

        function test_actionsRefusedAfterTheSessionMoved() {
            // Bấm Tiếp tục chơi đúng lúc phiên vừa chuyển đi.
            openSession()
            click("resumeSession")
            answer("resume", elsewhere, 409)
            answer("", playing({other_device: true}), 200)
            verify(findChild(page, "takeOver").visible)
            compare(page.notice, "", "màn phiên đã nói rõ lý do")
            // Kết thúc bấm lúc mất mạng, gửi lại khi phiên đã ở thiết bị khác: không đóng phiên của thiết bị đó.
            openSession()
            page.endRequested()
            answer("end", {}, 0)
            page.reload()
            answer("end", elsewhere, 409)
            compare(ComputerManager.pendingEnd, "")
            compare(page.receiptAttempt, "", "phiên vẫn chạy nên chưa có biên nhận")
            answer("", playing({other_device: true}), 200)
            verify(findChild(page, "takeOver").visible)
        }

        function test_lostTakeoverReplyStillPairsAgain() {
            ComputerManager.model.paired = true
            openElsewhere()
            click("takeOver")
            answer("takeover", {}, 0)
            // Server đã chuyển phiên, chỉ mất câu trả lời.
            page.lookupRequested()
            answer("", playing(), 200)
            click("resumeSession")
            answer("resume", playing({host: {agent_id: "a", connect_mode: "public"}}), 200)
            compare(ComputerManager.model.pairs, 1)
            compare(root.pushed.length, 0)
        }

        function test_lostTakeoverReplyStillEnds_data() {
            return [{tag: "đang chơi", state: {}}, {tag: "chờ hình", state: {status: "arming", deadline: 0, rental: null}}]
        }
        function test_lostTakeoverReplyStillEnds(data) {
            openElsewhere(data.state)
            page.takeoverRequested(true)
            answer("takeover", {}, 0)
            page.reload()
            answer("", playing(data.state), 200)
            compare([api.last().action, api.last().attempt], ["end", "id1"])
        }

        // Yêu cầu chưa tới nơi thì phiên vẫn của thiết bị kia: không tự giành.
        function test_lostTakeoverRequestDoesNotEnd_data() { return test_lostTakeoverReplyStillEnds_data() }
        function test_lostTakeoverRequestDoesNotEnd(data) {
            openElsewhere(data.state)
            page.takeoverRequested(true)
            answer("takeover", {}, 0)
            page.reload()
            answer("", playing(Object.assign({other_device: true}, data.state)), 200)
            compare(api.last().action, "")
            verify(findChild(page, "takeOver").visible)
        }

        function test_messagesMatchTheOtherDevice() {
            // Bấm Hủy sau khi phiên đã chuyển đi: phiên vẫn chạy, không được nói là đã hủy.
            reserve()
            click("cancelConnect")
            answer("cancel", elsewhere, 409)
            answer("", playing({other_device: true}), 200)
            verify(findChild(page, "takeOver").visible)
            compare(page.notice, "")
            // Kết thúc hộ mà mất mạng: thiết bị kia có thể vẫn đang chơi.
            page.takeoverRequested(true)
            answer("takeover", playing(), 200)
            answer("end", {}, 0)
            verify(page.notice.indexOf("Thiết bị kia") > 0, page.notice)
        }

        function test_takeOverWithoutNetworkKeepsTheScreen() {
            openElsewhere()
            click("takeOver")
            answer("takeover", {}, 0)
            compare(page.view, "session")
            verify(findChild(page, "takeOver").enabled)
            verify(page.notice.length > 0)
        }

        function test_committingCanBeEnded() {
            paidList(20000)
            page.rentOffer("a", 60)
            answer("reserve", {status: "arming", agent: "a", name: "Máy A", minutes: 60, attempt: "id1", deadline: 0, rental: rental({started_at: 0})}, 200)
            verify(!findChild(page, "endConnect").visible)
            page.session = "connecting"
            page.streamClosed(0)
            answer("", playing({status: "committing", deadline: 0}), 200)
            compare(page.view, "connect")
            verify(findChild(page, "endConnect").enabled)
            click("endConnect")
            tryVerify(function() { return findChild(page, "endDialog").opened })
            findChild(page, "endDialog").accept()
            compare([api.last().action, api.last().attempt], ["end", "id1"])
            wait(1200)
            compare(api.last().action, "end", "vòng hỏi mỗi giây không được chen vào")
            answer("end", {status: "cleanup", agent: "a", attempt: "id1", deadline: 1, rental: rental({ended_at: 2, end_reason: "end"})}, 200)
            compare(page.view, "ended")
        }

        function test_lateLookupDoesNotInterruptConnecting_data() {
            return [{tag: "đang chạy", status: 200}, {tag: "mất mạng", status: 0}, {tag: "server lỗi", status: 503}]
        }
        function test_lateLookupDoesNotInterruptConnecting(data) {
            openSession()
            page.lookupRequested()
            click("resumeSession")
            api.completed("", data.status === 200 ? playing() : {}, data.status)
            compare(page.view, "connect")
            api.completed("resume", playing({host: {agent_id: "a", connect_mode: "public"}}), 200)
            api.completed("", data.status === 200 ? playing() : {}, data.status)
            compare(page.view, "connect")
            // Kết nối hỏng thì đọc lại trạng thái như thường.
            ComputerManager.model.cloudPairCompleted("a", "hỏng")
            answer("", playing(), 200)
            compare(page.view, "session")
        }

        function test_endStopsAnUnfinishedConnection() {
            openSession()
            click("resumeSession")
            answer("resume", playing({host: host()}), 200)
            page.endRequested()
            ComputerManager.cloudTailscaleSetupFinished("a", "")
            compare(api.last().action, "end")
            answer("end", {status: "expired", agent: "a", attempt: "id1", deadline: 1, rental: rental({status: "settled", end_reason: "end"})}, 200)
            compare(page.view, "ended")
            page.leaveEnded()
            answer("", playing(), 200)
            click("resumeSession")
            answer("resume", playing({host: {agent_id: "a", connect_mode: "public"}}), 200)
            page.endRequested()
            ComputerManager.model.cloudPairCompleted("a", "")
            compare(root.pushed.length, 0, "đã Kết thúc thì không mở stream")
        }

        function test_endOfAnotherAccountIsKept() {
            openSession({rental: rental({holding: true})})
            page.topup = {code: "PCCAAAAAAAA"}
            page.endRequested()
            answer("end", {}, 0)
            click("logout")
            compare(api.extras[api.extras.length - 1], ["logout", "id1"], "gửi Kết thúc trước khi bỏ đăng nhập")
            verify(page.notice.indexOf("Đăng nhập lại") > 0, page.notice)
            api.discordFinished("tokenB", "")
            compare(api.last().action, "end")
            answer("end", {error: "session of another account"}, 403)
            compare(ComputerManager.pendingEnd, "id1", "yêu cầu của A phải còn")
            answer("", {status: "empty", offers: paidOffers, trial: "used", wallet: money(0)}, 200)
            compare(page.view, "offers", "B dùng app bình thường")
            compare(page.topup, null, "không được hiện mã nạp của A")
            click("logout")
            api.discordFinished("tokenA2", "")
            compare([api.last().action, api.last().attempt], ["end", "id1"])
            answer("end", {status: "expired", agent: "a", attempt: "id1", deadline: 1, rental: rental({status: "settled"})}, 200)
            compare(ComputerManager.pendingEnd, "")
        }

        function test_expiredLoginLeavesNothingForTheNextAccount() {
            openSession()
            page.topup = {code: "PCCAAAAAAAA"}
            page.openTopup(0)
            page.lookupRequested()
            answer("", {error: "unauthorized"}, 401)
            compare(page.view, "welcome")
            tryVerify(function() { return !findChild(page, "topupDialog").visible })
            compare([page.credential, page.attempt, page.receiptAttempt, page.offers.length], ["", "", "", 0])
            compare([page.wallet, page.rental, page.topup, page.receipt], [null, null, null, null])
            verify(page.notice.indexOf("hết hạn") > 0)
            // Hết hạn đúng lúc Kết thúc: đăng nhập lại thì gửi tiếp.
            page.credential = "token"
            openSession()
            page.endRequested()
            answer("end", {}, 401)
            compare([page.view, page.rental, ComputerManager.pendingEnd], ["welcome", null, "id1"])
            api.discordFinished("token2", "")
            compare([api.last().action, api.last().attempt], ["end", "id1"])
        }

        function test_redirectIsNotAnEnd() {
            openSession()
            page.endRequested()
            answer("end", {}, 302)
            compare(ComputerManager.pendingEnd, "id1")
        }

        function test_playingAgainStopsHolding() {
            openSession({rental: rental({holding: true})})
            var end = page.deadline
            click("resumeSession")
            answer("resume", playing({rental: rental({holding: true}), host: {agent_id: "a", connect_mode: "public"}}), 200)
            page.streamClosed(end, true)
            answer("", {}, 0)
            verify(!page.holding)
            click("holdSession")
            api.held("id1", 0)
            verify(page.notice !== "")
            api.held("id1", 200)
            compare(page.notice, "", "đã giữ được thì bỏ lời báo lỗi cũ")
        }

        function test_receiptWaitsAndNamesThePc() {
            openSession()
            page.endRequested()
            answer("end", {error: "stale attempt"}, 409)
            compare(findChild(page, "sessionTitle").text, "Phiên đã kết thúc", "chưa biết lý do thì không đoán")
            for (var i = 0; i < 4; i++)
                api.receiptLoaded("id1", {}, 200)
            verify(findChild(page, "sessionText").text.indexOf("Đang chốt tiền") > 0)
            api.receiptLoaded("id1", {}, 200)
            compare(page.receipt.status, "unknown")
            // Mở lại app: chưa từng thấy phiên này, tên PC lấy từ trả lời.
            ComputerManager.savedLogin = "token"
            ComputerManager.pendingEnd = "id2"
            var reopened = createTemporaryObject(fixture, root)
            ComputerManager.api.completed("end", {status: "expired", agent: "b", attempt: "id2", deadline: 1, name: "Máy B",
                                                  rental: rental({status: "settled", charged: 200, used_minutes: 1, end_reason: "end"})}, 200)
            compare(reopened.receiptTitle, "Máy B")
        }

        function test_namesAreNeverMarkup() {
            var name = "<b>Máy</b><img src='http://x/y.png'>"
            page.reload()
            answer("", {status: "empty", offers: [Object.assign({}, paidOffers[0], {name: name, gpu: name})], trial: "used", wallet: money(20000)}, 200)
            verify(!/[<>]/.test(page.offers[0].name + page.offers[0].gpu))
            openSession({name: name})
            verify(!/[<>]/.test(page.pcTitle))
        }

        function beginRent() {
            paidList(20000)
            page.rentOffer("a", 60)
            answer("reserve", {status: "arming", agent: "a", name: "Máy A", minutes: 60, attempt: "id1", deadline: 0, rental: rental({started_at: 0})}, 200)
            compare(page.view, "connect")
        }
        // Hủy mà server không nhận được: bấm Thử lại thì app tự mở stream.
        function test_lostCancelIsSentAgain() {
            beginRent()
            click("cancelConnect")
            answer("cancel", {}, 0)
            compare(page.catalog, "error")
            compare(ComputerManager.pendingEnd, "id1")
            click("retryOffers")
            compare([api.last().action, api.last().attempt], ["end", "id1"], "không hỏi trạng thái để rồi nối lại phiên đã hủy")
            answer("end", {status: "cleanup", agent: "a", name: "Máy A", attempt: "id1", deadline: 0,
                           rental: rental({status: "released", started_at: 0, end_reason: "end"})}, 200)
            compare(ComputerManager.pendingEnd, "")
            verify(findChild(page, "sessionText").text.indexOf("Không trừ tiền") > 0)
            // Hủy tới nơi thì không gửi gì thêm.
            page.leaveEnded()
            beginRent()
            click("cancelConnect")
            answer("cancel", {status: "cleanup", agent: "a", name: "Máy A", attempt: "id1", deadline: 0}, 200)
            compare(ComputerManager.pendingEnd, "")
        }
        // A bấm Kết thúc lúc mất mạng, B đăng nhập rồi Kết thúc phiên của B: yêu cầu của A mất.
        function test_secondAccountEndDropsFirst() {
            openSession({rental: rental({holding: true})})
            page.endRequested()
            answer("end", {}, 0)
            page.logoutRequested()
            api.discordFinished("tokenB", "")
            answer("end", {error: "session of another account"}, 403)
            compare(ComputerManager.pendingEnd, "id1")
            answer("", playing({attempt: "idB", agent: "b", name: "Máy B"}), 200)
            page.endRequested()
            answer("end", {status: "expired", agent: "b", attempt: "idB", deadline: 1, rental: rental({status: "settled"})}, 200)
            compare(ComputerManager.pendingEnd, "id1", "yêu cầu Kết thúc của A bị mất")
        }
        // Yêu cầu của B bị để dành khi A dùng máy: B đăng nhập lại thì phải gửi, dù A không bấm Đăng xuất.
        function test_waitingEndIsSentWhenItsOwnerIsBack() {
            page.logoutRequested()
            ComputerManager.pendingEnd = "idB"
            api.discordFinished("tokenA", "")
            answer("end", {error: "session of another account"}, 403)
            answer("", {error: "no grant"}, 403)
            compare(page.view, "welcome")
            api.discordFinished("tokenB", "")
            compare([api.last().action, api.last().attempt], ["end", "idB"])
        }
        // Biên nhận không đọc được ghi giá "Miễn phí".
        function test_unknownReceiptPrice() {
            openSession()
            page.tick(page.deadline)
            api.receiptLoaded("id1", {}, 403)
            var list = page.sessionDetails(0, 0, page.receiptAttempt, page.receipt)
            verify(JSON.stringify(list).indexOf("Miễn phí") < 0, JSON.stringify(list))
        }
        // Hộp nạp mở trước khi phiên vừa xong chốt tiền.
        function test_topupAmountWhenChargeSettlesMeanwhile() {
            paidList(20000)
            page.openTopup(0)
            api.walletLoaded(money(15800))   // chốt 4.200 đ
            api.walletLoaded(money(65800))   // nạp 50.000 đ
            compare(findChild(page, "topupDialog").received, 50000)
            findChild(page, "topupDialog").close()
        }
        // Hộp Kết thúc đang mở thì phiên bị server đóng.
        function test_endDialogAfterSessionClosed() {
            openSession()
            ComputerManager.pendingEnd = "idKhac"
            page.confirmEnd()
            page.lookupRequested()
            answer("", {status: "empty", offers: paidOffers, trial: "used", wallet: money(15800)}, 200)
            tryVerify(function() { return !findChild(page, "endDialog").visible })
            page.endRequested()
            compare(ComputerManager.pendingEnd, "idKhac")
        }
        // Trả lời lạ (429/404) khi đọc trạng thái phiên đang chạy.
        function test_oddLookupKeepsSession_data() { return [{tag: "429", s: 429}, {tag: "404", s: 404}, {tag: "302", s: 302}, {tag:"200 rác", s: 200}] }
        function test_oddLookupKeepsSession(data) {
            openSession()
            page.lookupRequested()
            answer("", {}, data.s)
            compare(page.view, "session")
        }
        // Giữ máy, chơi tiếp nhưng không vào được, server không tới được: màn nói tiền dừng trong khi vẫn đang giữ.
        function test_holdLostLocally() {
            openSession({rental: rental({holding: true})})
            var end = page.deadline
            click("resumeSession")
            answer("resume", playing({rental: rental({holding: true}), host: {agent_id: "a", connect_mode: "public"}}), 200)
            page.streamClosed(end)      // stream không lên được
            answer("", {}, 0)
            page.endRequested()
            answer("end", {}, 0)
            verify(page.notice.indexOf("vẫn tính") > 0, page.notice)
        }
        // Hộp Kết thúc đang mở ở màn "chờ hình" thì PC xác nhận xong.
        function test_streamOpensOverEndDialog() {
            beginRent()
            page.session = "connecting"
            page.streamClosed(0)
            answer("", playing({status: "committing", deadline: 0}), 200)
            click("endConnect")
            tryVerify(function() { return findChild(page, "endDialog").opened })
            var sent = api.requests.length
            wait(1200)
            compare(api.requests.length, sent, "đang hỏi thì thôi tự nối lại")
            // Trả lời của vòng hỏi đã gửi trước khi mở hộp.
            page.awaiting = "resume"
            api.completed("resume", playing({host: {agent_id: "a", connect_mode: "public"}}), 200)
            ComputerManager.model.cloudPairCompleted("a", "")
            compare(root.pushed.length, 0, "stream mở đè lên hộp hỏi Kết thúc")
        }

        function test_topupCountsMoneyOnce() {
            paidList(20000)
            page.openTopup(0)
            page.lookupRequested()
            api.walletLoaded(money(70000))
            answer("", {status: "empty", offers: paidOffers, trial: "used", wallet: money(20000)}, 200) // đọc trước khi tiền về
            api.walletLoaded(money(70000))
            compare(findChild(page, "topupDialog").received, 50000)
            findChild(page, "topupDialog").close()
        }

        function test_serverUnreachableKeepsSession() {
            openSession()
            root.pushed = []
            page.streamClosed(page.deadline)
            answer("", {}, 0)
            compare(page.view, "session")
            verify(findChild(page, "endSession").enabled, "mất mạng vẫn bấm Kết thúc được")
            verify(page.notice.indexOf("Mất kết nối") === 0)
            click("resumeSession")
            answer("resume", {}, 503)
            compare(page.view, "session")
            // Lần thuê đầu: app chỉ biết hạn từ stream, chưa kịp hỏi server.
            page.deadline = 0
            page.session = "connecting"
            page.streamClosed(Date.now() + 60000)
            answer("", {}, 0)
            compare(page.view, "session")
        }

        function test_endWhileOfflineIsSentLater() {
            openSession()
            page.endRequested()
            answer("end", {}, 0)
            compare(ComputerManager.pendingEnd, "id1")
            compare(page.view, "offers")
            verify(page.notice.indexOf("Tiền chỉ tính tới lúc bạn thoát stream") > 0, page.notice)
            // Bấm Thử lại cũng gửi Kết thúc trước, không hiện lại phiên.
            click("retryOffers")
            compare([api.last().action, api.last().attempt], ["end", "id1"])
            answer("end", {}, 503)
            // Mở lại app: gửi tiếp.
            ComputerManager.savedLogin = "token"
            var reopened = createTemporaryObject(fixture, root)
            var second = ComputerManager.api
            compare([second.last().action, second.last().attempt], ["end", "id1"])
            second.completed("end", {status: "expired", agent: "a", attempt: "id1", deadline: 1, name: "Máy A",
                                     rental: rental({status: "settled", charged: 200, used_minutes: 1, end_reason: "end"})}, 200)
            compare(ComputerManager.pendingEnd, "")
            compare(second.last().action, "")
            compare(reopened.view, "ended")
        }

        function test_endAlreadyClosedIsNotRetried() {
            openSession()
            page.endRequested()
            answer("end", {error: "stale attempt"}, 409)
            compare(ComputerManager.pendingEnd, "")
            compare(page.view, "ended")
        }

        // Phiên bản hiện cho khách là của PC Cloud, không phải của Moonlight gốc.
        function test_showsPcCloudVersion() {
            var label = findChild(page, "appVersion")
            verify(label !== null)
            verify(label.visible)
            compare(label.text, "PC Cloud 1.2.3")
            page.catalog = "signedOut"
            compare(page.view, "welcome")
            label = findChild(page, "welcomeVersion")
            verify(label.visible)
            verify(label.text.indexOf("PC Cloud 1.2.3 · ") === 0, label.text)
        }

        function test_readinessShowsOnlyMeasuredValues() {
            page.logoutRequested()
            compare(page.view, "welcome")
            page.refreshChecks()
            compare(page.checks.length, 1)
            SystemProperties.maximumResolutionChanged()
            compare(page.checks.map(function(c) { return c.value }), ["Có", "1920×1080 · 144 Hz", "Chưa cắm · không bắt buộc"])
        }

        // Điều khoản đổi phiên bản: phải bấm Đồng ý mới dùng tiếp; đã đồng ý thì không hỏi lại.
        function test_termsMustBeAcceptedWhenVersionChanges() {
            compare(api.termsLoads, 1, "mở app là tải điều khoản")
            var dialog = findChild(page, "termsDialog")
            verify(!dialog.opened, "chưa có điều khoản thì không chặn")
            api.termsLoaded({version: "1.0", effective: "2026-12-23", url: "/terms", markdown: "# Điều khoản\n\nNội dung."}, 200)
            tryVerify(function() { return dialog.opened })
            verify(dialog.mustAccept)
            verify(inDialog("termsDialog", "termsText").text.indexOf("Nội dung") >= 0)
            inDialog("termsDialog", "termsAccept").clicked()
            compare(ComputerManager.termsAccepted, "1.0", "ghi nhớ phiên bản đã đồng ý")
            tryVerify(function() { return !dialog.opened })
            api.termsLoaded({version: "1.0", markdown: "x"}, 200)
            verify(!page.needsTerms)
            wait(20)
            verify(!dialog.opened, "cùng phiên bản thì không hỏi lại")
            api.termsLoaded({version: "1.1", markdown: "y"}, 200)
            tryVerify(function() { return dialog.opened }, 2000, "phiên bản mới thì hỏi lại")
            inDialog("termsDialog", "termsLogout").clicked()
            compare(api.extras[api.extras.length - 1][0], "logout")
            compare(page.view, "welcome")
            tryVerify(function() { return !dialog.opened })
        }

        function test_termsAcceptedBeforeOrUnavailableDoNotBlock() {
            ComputerManager.reset()
            ComputerManager.termsAccepted = "1.0"
            page = createTemporaryObject(fixture, root)
            api = ComputerManager.api
            page.credential = "token"
            page.login()
            answer("", {status: "available", agent: "a", name: "Máy A", minutes: 30, offers: offers, trial: "available"}, 200)
            var dialog = findChild(page, "termsDialog")
            api.termsLoaded({}, 0)
            verify(!page.needsTerms)
            wait(20)
            verify(!dialog.opened, "lỗi mạng của trang điều khoản không khóa người thuê")
            compare(page.view, "offers")
            compare(api.termsLoads, 1)
            page.reload()
            answer("", {status: "available", agent: "a", name: "Máy A", minutes: 30, offers: offers, trial: "available"}, 200)
            compare(api.termsLoads, 2, "danh sách máy về được thì tải lại điều khoản")
            api.termsLoaded({version: "1.0", markdown: "x"}, 200)
            verify(!page.needsTerms, "đã đồng ý bản này từ trước")
            wait(20)
            verify(!dialog.opened)
            page.reload()
            answer("", {status: "available", agent: "a", name: "Máy A", minutes: 30, offers: offers, trial: "available"}, 200)
            compare(api.termsLoads, 2, "đã có điều khoản thì không tải lại mỗi lần làm mới")
        }

        // Điều khoản mới tới khi đang có phiên: không đè hộp thoại lên màn phiên, hỏi khi quay về danh sách máy.
        function test_termsWaitUntilBackOnOfferList() {
            ComputerManager.reset()
            page = createTemporaryObject(fixture, root)
            api = ComputerManager.api
            page.credential = "token"
            page.login()
            answer("", {status: "active", agent: "a", name: "Máy A", minutes: 30, attempt: "id1", deadline: Date.now() + 600000, offers: []}, 200)
            compare(page.view, "session")
            var dialog = findChild(page, "termsDialog")
            api.termsLoaded({version: "1.0", markdown: "x"}, 200)
            verify(page.needsTerms)
            wait(20)
            verify(!dialog.opened, "màn phiên phải còn bấm được Kết thúc/Vào lại")
            page.reload()
            answer("", {status: "available", agent: "a", name: "Máy A", minutes: 30, offers: offers, trial: "available"}, 200)
            compare(page.view, "offers")
            tryVerify(function() { return dialog.opened })
            verify(dialog.mustAccept)
            // Token hết hạn khi hộp thoại đang mở: về màn chào, hộp thoại đóng theo.
            page.reload()
            answer("", {}, 401)
            compare(page.view, "welcome")
            tryVerify(function() { return !dialog.opened })
            verify(page.notice.indexOf("hết hạn") >= 0, "giữ câu báo hết hạn đăng nhập")
        }

        // Bản lưu trên máy: còn mới thì không tải, server báo phiên bản khác mới tải, và không hỏi đồng ý bản cũ.
        function test_termsKeptOnThisMachine() {
            ComputerManager.reset()
            ComputerManager.termsAccepted = "1.0"
            ComputerManager.keptTerms = {version: "1.0", markdown: "cũ", fresh: true}
            page = createTemporaryObject(fixture, root)
            api = ComputerManager.api
            compare(api.termsLoads, 0)
            compare(page.terms.markdown, "cũ")
            page.credential = "token"
            var list = {status: "available", agent: "a", name: "Máy A", minutes: 30, offers: offers, trial: "available", terms_version: "1.0"}
            page.login()
            answer("", list, 200)
            compare(api.termsLoads, 0, "cùng phiên bản thì không tải")
            api.discordFinished("token2", "")
            answer("", list, 200)
            compare(api.termsLoads, 0, "đăng nhập lại cũng không tải")
            var dialog = findChild(page, "termsDialog")
            var next = Object.assign({}, list, {terms_version: "1.1"})
            page.reload()
            answer("", next, 200)
            compare(api.termsLoads, 1)
            page.reload()
            answer("", next, 200)
            compare(api.termsLoads, 1, "đang tải thì không gọi thêm")
            api.termsLoaded({}, 0)
            verify(!page.needsTerms, "tải hỏng thì không chặn")
            page.reload()
            answer("", next, 200)
            compare(api.termsLoads, 2, "lần đọc sau thử lại")
            api.termsLoaded({version: "1.1", markdown: "mới"}, 200)
            tryVerify(function() { return dialog.opened })
            inDialog("termsDialog", "termsAccept").clicked()
            compare(ComputerManager.termsAccepted, "1.1")
            tryVerify(function() { return !dialog.opened })
            // Server báo một đằng, trang điều khoản trả một nẻo: tải đúng một lần rồi thôi.
            var odd = Object.assign({}, list, {terms_version: "9"})
            page.reload()
            answer("", odd, 200)
            api.termsLoaded({version: "1.1", markdown: "mới"}, 200)
            page.reload()
            answer("", odd, 200)
            compare(api.termsLoads, 3)
        }

        // Bản lưu quá 24 giờ: vẫn đọc được ngay trong lúc tải bản mới; bản lưu cũ chưa đồng ý thì đợi bản mới rồi mới hỏi.
        // Bản lưu cũ hơn bản đã đồng ý (lần ghi trước hỏng): tải xong bản đã đồng ý thì không hỏi lại.
        function test_oldKeptTermsDoNotAskAgain() {
            ComputerManager.reset()
            ComputerManager.termsAccepted = "1.1"
            ComputerManager.keptTerms = {version: "1.0", markdown: "cũ", fresh: true}
            page = createTemporaryObject(fixture, root)
            api = ComputerManager.api
            page.credential = "token"
            page.login()
            answer("", {status: "available", agent: "a", name: "Máy A", minutes: 30, offers: offers, trial: "available", terms_version: "1.1"}, 200)
            api.termsLoaded({version: "1.1", markdown: "mới"}, 200)
            verify(!page.needsTerms)
            verify(!findChild(page, "termsDialog").visible)
        }

        // Điều khoản đổi đúng lúc app đang tải bản cũ: lần đọc danh sách sau phải tải lại, không hỏi đồng ý bản cũ.
        function test_termsChangingWhileLoading() {
            ComputerManager.reset()
            page = createTemporaryObject(fixture, root)
            api = ComputerManager.api
            page.credential = "token"
            var list = {status: "available", agent: "a", name: "Máy A", minutes: 30, offers: offers, trial: "available", terms_version: "1.1"}
            page.login()
            answer("", list, 200)
            compare(api.termsLoads, 1)
            api.termsLoaded({version: "1.0", markdown: "cũ"}, 200)
            verify(!page.needsTerms)
            page.reload()
            answer("", list, 200)
            compare(api.termsLoads, 2)
        }

        // Trạng thái lấy từ cửa sổ thật, không gán tay.
        function test_windowStateComesFromTheWindow() {
            var w = page.Window.window
            verify(page.windowState !== "hidden")
            w.showMinimized()
            tryCompare(page, "windowState", "hidden")
            w.showNormal()
            tryVerify(function() { return page.windowState !== "hidden" })
            w.hide()
            tryCompare(page, "windowState", "hidden")
            w.show()
            tryVerify(function() { return page.windowState !== "hidden" })
        }

        function test_staleKeptTermsWaitForTheNewOnes() {
            ComputerManager.reset()
            ComputerManager.keptTerms = {version: "1.0", markdown: "cũ", fresh: false}
            page = createTemporaryObject(fixture, root)
            api = ComputerManager.api
            compare(api.termsLoads, 1)
            compare(page.terms.version, "1.0")
            page.credential = "token"
            page.login()
            answer("", {status: "available", agent: "a", name: "Máy A", minutes: 30, offers: offers, trial: "available", terms_version: "1.1"}, 200)
            verify(!page.needsTerms, "không bắt đồng ý bản sắp thay")
            api.termsLoaded({version: "1.1", markdown: "mới"}, 200)
            verify(page.needsTerms)
        }

        function test_termsCanBeReadFromWelcomeWithoutAccepting() {
            ComputerManager.reset()
            page = createTemporaryObject(fixture, root)
            api = ComputerManager.api
            compare(page.view, "welcome")
            compare(api.termsLoads, 1)
            var dialog = findChild(page, "termsDialog")
            findChild(page, "welcomeTerms").linkActivated("terms")
            tryVerify(function() { return dialog.opened })
            verify(!dialog.mustAccept, "xem từ màn chào thì không bắt đồng ý")
            verify(!inDialog("termsDialog", "termsAccept").visible)
            verify(!inDialog("termsDialog", "termsRetry").visible, "đang tải thì chưa có Thử lại")
            api.termsLoaded({}, 0)
            tryVerify(function() { return inDialog("termsDialog", "termsRetry").visible }, 2000, "lỗi mạng phải có Thử lại")
            inDialog("termsDialog", "termsRetry").clicked()
            compare(api.termsLoads, 3, "mở xem khi chưa có (2) rồi Thử lại (3)")
            verify(!inDialog("termsDialog", "termsRetry").visible, "đang tải lại")
            api.termsLoaded({}, 503)
            tryVerify(function() { return inDialog("termsDialog", "termsRetry").visible })
            inDialog("termsDialog", "termsRetry").clicked()
            api.termsLoaded({version: "1.0", markdown: "# A"}, 200)
            verify(!inDialog("termsDialog", "termsRetry").visible)
            inDialog("termsDialog", "termsClose").clicked()
            tryVerify(function() { return !dialog.opened })
            // Đăng nhập xong mới hỏi đồng ý.
            page.credential = "token"
            page.login()
            answer("", {status: "available", agent: "a", name: "Máy A", minutes: 30, offers: offers, trial: "available"}, 200)
            tryVerify(function() { return dialog.opened })
            verify(dialog.mustAccept)
        }
    }
}

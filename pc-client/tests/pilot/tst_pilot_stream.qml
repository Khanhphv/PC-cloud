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
            verify(notice.indexOf("Máy A đang được dọn") > 0, notice)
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
            page.reload()
            answer("", {status: "empty", offers: [], trial: "closed"}, 200)
            compare(page.catalog, "empty")
            var sent = api.requests.length
            tryVerify(function() { return api.requests.length > sent }, 17000)
            compare(api.last().action, "")
        }

        function test_networkErrorKeepsDetail() {
            page.reload()
            answer("", {}, 0)
            compare(page.catalog, "error")
            compare(page.errorDetail, "session HTTP 0")
            click("retryOffers")
            compare(page.catalog, "loading")
        }

        function test_readinessShowsOnlyMeasuredValues() {
            page.logoutRequested()
            compare(page.view, "welcome")
            page.refreshChecks()
            compare(page.checks.length, 1)
            SystemProperties.maximumResolutionChanged()
            compare(page.checks.map(function(c) { return c.value }), ["Có", "1920×1080 · 144 Hz", "Chưa cắm · không bắt buộc"])
        }
    }
}

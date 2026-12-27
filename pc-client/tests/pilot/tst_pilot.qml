import QtQuick 2.15
import QtTest 1.2
import "../../app/gui" as Gui

TestCase {
    name: "PilotRental"
    Component { id: fixture; Gui.PilotView {} }
    SignalSpy { id: launches; target: page; signalName: "desktopRequested" }
    property var page

    function init() {
        page = createTemporaryObject(fixture, this)
        verify(page !== null)
        launches.clear()
        page.login()
        compare(page.catalog, "loading")
    }

    function test_trialLifecycle() {
        page.finishLoad()
        page.startTrial()
        compare(page.session, "connecting")
        verify(!page.available)
        compare(launches.count, 1)
        compare(page.deadline, 0)
        verify(page.hasGrant)
        page.streamEnded(601000, 2000)
        compare(page.remaining, 599)
        compare(page.session, "disconnected")
        verify(!page.hasGrant)
        page.reconnect(3000)
        compare(launches.count, 2)
        compare(page.session, "connecting")
        page.streamEnded(601000, 4000)
        compare(page.remaining, 597)
        page.reconnect(601000)
        compare(page.session, "expired")
        compare(launches.count, 2)
        verify(!page.available)
    }

    function test_waitForHostBeforeOpeningDesktop() {
        verify(page.applyRemote({status: "arming", agent: "a", attempt: "id", deadline: 0}, 1000))
        page.reconnect(1001)
        compare(launches.count, 0)
        verify(page.applyRemote({status: "pending", agent: "a", attempt: "id", deadline: 0}, 1001))
        page.reconnect(1002)
        compare(launches.count, 1)
        verify(page.applyRemote({status: "cleanup", agent: "a", attempt: "id", deadline: 0}, 1003))
        page.reconnect(1004)
        compare(launches.count, 1)
    }

    function test_endedScreenStaysWhenAnotherGrantIsLeft() {
        var other = {status: "available", agent: "b", minutes: 30, offers: [{agent: "b", minutes: 30}]}
        verify(page.applyRemote({status: "active", agent: "a", attempt: "id", deadline: 60000}, 1000))
        verify(page.applyRemote(other, 60001))
        compare(page.view, "ended")
        verify(page.applyRemote(other, 75000))
        compare(page.view, "ended")
        page.leaveEnded()
        verify(page.applyRemote(other, 76000))
        compare(page.view, "offers")
        compare(page.pcName, "b")
    }

    function test_visiblePcWithoutGrant() {
        verify(page.applyRemote({status: "empty", offers: [{agent: "a", minutes: 0}]}, 1000))
        compare(page.catalog, "ready")
        page.reserveOffer(0)
        compare(launches.count, 0)
    }

    function test_selectSpecificGrant() {
        var offers = [{agent: "a", minutes: 10}, {agent: "b", minutes: 15}]
        verify(page.applyRemote({status: "available", agent: "a", offers: offers}, 1000))
        page.reserveOffer(1)
        compare(page.pcName, "b")
        compare(launches.count, 1)
        verify(page.applyRemote({status: "active", agent: "a", attempt: "old", deadline: 3000, offers: [offers[1]]}, 1000))
        page.reserveOffer(0)
        compare(page.pcName, "a")
        compare(page.attempt, "old")
        compare(launches.count, 1)
        verify(page.applyRemote({status: "empty", offers: []}, 1000))
        compare(page.catalog, "empty")
        compare(page.attempt, "")
    }

    function test_restoreAfterClientRestart() {
        var saved = { agent: "host-from-server", attempt: "same-attempt", status: "active", deadline: 601000 }
        var reopened = createTemporaryObject(fixture, this)
        verify(reopened.applyRemote(saved, 600000))
        compare(reopened.session, "disconnected")
        compare(reopened.pcName, "host-from-server")
        compare(reopened.remaining, 1)
        verify(!reopened.available)
        reopened.reconnect(600999)
        compare(reopened.session, "connecting")
        compare(reopened.deadline, saved.deadline)
        compare(reopened.attempt, saved.attempt)
        verify(reopened.applyRemote(saved, 601000))
        compare(reopened.session, "expired")
        reopened.reconnect(601000)
        compare(reopened.session, "expired")
    }

    function test_restorePendingAndInvalidResponse() {
        verify(!page.applyRemote({ status: "active", agent: "a" }, 1000))
        verify(page.applyRemote({ status: "pending", agent: "a", attempt: "id", deadline: 0 }, 1000))
        compare(page.session, "pending")
        page.reconnect(1100)
        compare(page.session, "connecting")
        compare(page.deadline, 0)
    }

    function test_loadAndReservationErrors() {
        page.finishLoad("error")
        compare(page.catalog, "error")
        page.reload()
        page.finishLoad("empty")
        compare(page.catalog, "empty")
        page.reload()
        page.finishLoad()
        page.startTrial("busy")
        verify(!page.available)
        compare(page.session, "none")
    }

    function test_permissionAndFailure() {
        page.finishLoad()
        page.startTrial("denied")
        verify(!page.hasGrant)
        page.startTrial()
        compare(page.session, "none")
    }

    function test_failedLaunchKeepsGrant() {
        page.finishLoad()
        page.startTrial()
        page.streamEnded(0, 1000)
        verify(page.hasGrant)
        verify(!page.available)
        compare(page.session, "failed")
    }

    function test_offerCardText() {
        compare(page.pingText(null), "")
        compare(page.pingText(7.6), "~8 ms")
        compare(page.ramText(16384), "16 GB RAM")
        compare(page.ramText(0), "")
        compare(page.priceText(0), "Miễn phí")
        verify(page.priceText(15000).indexOf("đ/giờ") > 0)
        compare(page.offerText({minutes: 30, mode: "trial", reason: ""}), "Lượt thử 30 phút")
        compare(page.offerText({minutes: 0, mode: "rent", reason: ""}), "Tính theo phút đã dùng")
        compare(page.offerText({minutes: 0, mode: "none", reason: "trial_used"}), "Đã dùng hết lượt thử")
        compare(page.offerText({minutes: 0, mode: "none", reason: "trial_waiting"}), "Lượt thử chờ dọn máy trước")
        compare(page.offerText({minutes: 0, mode: "none", reason: "no_trial"}), "Không có lượt ở máy này")
        compare(page.offerText({minutes: 0, mode: "none", reason: "own_pc"}), "PC của bạn")
        compare(page.offerText({minutes: 0, mode: "none", reason: "cleanup_limit"}), "Chờ dọn 2 máy vừa giữ")
        compare(page.offerText({minutes: 0, mode: "none", reason: "lý do mới"}), "Chưa chơi được máy này", "app cũ gặp lý do mới")
        compare(page.clockText(125), "2:05")
        compare(page.clockText(9), "0:09")
        compare(page.clockText(3725), "1:02:05")
        verify(page.applyRemote({status: "empty", offers: [{agent: "a", minutes: 0}, {agent: "b", minutes: 10}]}, 1000))
        verify(!page.canPlay(0))
        verify(page.canPlay(1))
        verify(!page.canPlay(2))
        verify(page.applyRemote({status: "active", agent: "b", attempt: "x", deadline: 5000, offers: page.offers}, 1000))
        verify(!page.canPlay(1), "đang có phiên thì không giữ PC khác")
    }

    function test_rentalMoneyText() {
        compare(page.packageOf({packages: [{minutes: 30, hold: 5001}]}, 30).hold, 5001, "tiền giữ lấy nguyên số server gửi")
        compare(page.packageOf({packages: [{minutes: 30, hold: 5001}]}, 60), null)
        compare(page.packageOf(null, 60), null)
        compare(page.durationText(30), "30 phút")
        compare(page.durationText(60), "1 giờ")
        compare(page.durationText(90), "1 giờ 30 phút")
        compare(page.moneyText(1234567), "1.234.567 đ")
        compare(page.parseAmount("500000"), 500000)
        compare(page.parseAmount("500,000 VND"), 500000)
        compare(page.parseAmount("1.500.000 đ"), 1500000)
        compare(page.parseAmount("1,5"), 0)
        compare(page.parseAmount("-5000"), 0)
        compare(page.parseAmount(""), 0)
        var settled = {status: "settled", hold: 12000, charged: 4200, used_minutes: 21, end_reason: "end"}
        compare(page.endedText(settled), "Đã trừ 4.200 đ cho 21 phút. 7.800 đ chưa dùng đã về ví.")
        compare(page.endedText({status: "settled", hold: 12000, charged: 12000, used_minutes: 60, end_reason: "expired"}), "Đã trừ 12.000 đ cho 60 phút.")
        compare(page.endedText({status: "released", hold: 12000}), "Không trừ tiền. 12.000 đ đã về ví.")
        compare(page.endedText({status: "held"}), "Đang chốt tiền…")
        compare(page.endedText(null), "Đang chốt tiền…")
        verify(page.endedText(Object.assign({}, settled, {end_reason: "lost"})).indexOf("chỉ tính tới lúc bạn rời máy") > 0)
    }

    // Chu kỳ server gửi: dùng khi hợp lý, sai hoặc thiếu thì về mặc định, quá đà thì kẹp lại.
    function test_refreshHints() {
        compare([page.listPeriod("active"), page.listPeriod("background")], [15, 60], "server cũ không gửi")
        verify(page.applyRemote({status: "empty", offers: [], refresh: {active: 20, background: 90}}, 1000))
        compare([page.listPeriod("active"), page.listPeriod("background")], [20, 90])
        verify(page.applyRemote({status: "empty", offers: []}, 1000))
        compare(page.listPeriod("active"), 20, "trả lời không kèm chu kỳ thì giữ số cũ")
        page.hints = {active: 0.01, background: 1e9}
        compare([page.listPeriod("active"), page.listPeriod("background")], [5, 1800])
        page.hints = {active: "abc", background: -1}
        compare([page.listPeriod("active"), page.listPeriod("background")], [15, 60])
    }

    function test_retryBacksOff() {
        var delays = []
        for (var i = 0; i < 4; i++) {
            page.finishLoad("error")
            delays.push(page.retryDelay)
            page.reload()
        }
        compare(delays, [30, 60, 120, 120])
        page.finishLoad("error")
        page.retry()
        page.finishLoad("error")
        compare(page.retryDelay, 30, "khách bấm Thử lại thì đếm lại từ đầu")
        page.reload()
        page.finishLoad()
        page.reload()
        page.finishLoad("error")
        compare(page.retryDelay, 30, "nối lại được rồi thì đếm lại từ đầu")
    }

    function test_sortOffers() {
        var list = [{rtt_ms: null, price: 2}, {rtt_ms: 40, price: 3}, {rtt_ms: 12, price: 3}, {price: 1}]
        compare(page.sortedOrder(list, "ping"), [2, 1, 0, 3])
        compare(page.sortedOrder(list, "price"), [3, 0, 1, 2])
        // Thẻ đã đổi thứ tự vẫn phải giữ đúng PC của nó.
        verify(page.applyRemote({status: "empty", offers: [{agent: "far", minutes: 10, rtt_ms: 80}, {agent: "near", minutes: 10, rtt_ms: 5}]}, 1000))
        compare(findChild(page, "offerName0").text, "near")
        page.serverBacked = true
        findChild(page, "play0").clicked()
        compare(page.pcName, "near")
    }

    function test_viewFollowsState() {
        page.catalog = "signedOut"
        compare(page.view, "welcome")
        page.catalog = "authenticating"
        compare(page.view, "welcome")
        page.catalog = "error"
        compare(page.view, "offers")
        verify(page.applyRemote({status: "arming", agent: "a", attempt: "id", deadline: 0}, 1000))
        compare(page.view, "connect")
        page.catalog = "loading"
        compare(page.view, "connect", "đang hỏi lại server thì không nhảy màn")
        verify(page.applyRemote({status: "pending", agent: "a", attempt: "id", deadline: 0}, 1000))
        compare(page.view, "session")
        verify(page.applyRemote({status: "committing", agent: "a", attempt: "id", deadline: 0}, 1000))
        compare(page.view, "connect")
        compare(page.connectStep(page.session, page.connectStage), 3)
    }

    function test_endedScreenOnlyForSessionSeenAlive() {
        // Mở app lên thấy lượt cũ đã hết: vào thẳng danh sách.
        verify(page.applyRemote({status: "expired", agent: "a", attempt: "old", deadline: 500, offers: [{agent: "b", minutes: 10}]}, 1000))
        compare(page.view, "offers")
        verify(page.canPlay(0))
        verify(page.applyRemote({status: "active", agent: "a", name: "Máy A", minutes: 30, attempt: "new", deadline: 5000}, 1000))
        compare(page.view, "session")
        compare(findChild(page, "sessionTitle").text, "Máy A")
        compare(findChild(page, "sessionClock").text, "0:04")
        page.tick(5000)
        compare(page.view, "ended")
        compare(findChild(page, "sessionTitle").text, "Hết giờ thuê")
        page.leaveEnded()
        page.finishLoad()
        compare(page.view, "offers")
    }

    function test_oldServerWithoutNewFields() {
        verify(page.applyRemote({status: "available", agent: "a", offers: [{agent: "a", name: "Máy A", minutes: 10}]}, 1000))
        compare(page.trial, "")
        verify(!findChild(page, "trialBanner").visible)
        page.reserveOffer(0)
        compare(page.pcTitle, "Máy A")
        verify(page.applyRemote({status: "active", agent: "a", attempt: "id", deadline: 61000, offers: []}, 1000))
        compare(page.pcTitle, "Máy A", "server không gửi tên thì giữ tên đã biết")
        compare(page.sessionDetails(61000, 0, "id").length, 2, "không biết thời lượng thì không đoán giờ bắt đầu")
        compare(page.sessionDetails(61000, 1, "id").length, 4)
    }

    function test_cancelOnlyWhenHoldingPc() {
        verify(!page.canCancel("connecting", ""))
        verify(page.canCancel("connecting", "id"))
        verify(page.canCancel("arming", "id"))
        verify(!page.canCancel("committing", "id"))
    }

    // Không có server: mở xem điều khoản không sập và không bao giờ bắt đồng ý.
    function test_termsWithoutServer() {
        verify(!page.needsTerms)
        page.openTerms()
        var dialog = findChild(page, "termsDialog")
        tryVerify(function() { return dialog.opened })
        verify(!dialog.mustAccept)
        page.acceptTerms()
        compare(page.termsAccepted, "", "chưa có điều khoản thì không có gì để đồng ý")
        page.finishLoad()
        verify(!page.needsTerms)
        dialog.close()
    }

    function test_appStyle() {
        // Màn hình khách dùng FluentWinUI3 ở chế độ tối (appstyle.cpp)
        compare(quickStyleName, "FluentWinUI3")
        compare(Application.styleHints.colorScheme, Qt.Dark)
    }
}

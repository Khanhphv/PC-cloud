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
        compare(page.pingText(7.6), "Độ trễ ~8 ms")
        compare(page.priceText(0), "Miễn phí")
        verify(page.priceText(15000).indexOf("đ/giờ") > 0)
        compare(page.trialText(30), "Lượt thử 30 phút")
        compare(page.trialText(0), "Đã dùng hết lượt thử")
        compare(page.remainingText(125), "2 phút 5 giây")
        compare(page.remainingText(9), "9 giây")
        verify(page.applyRemote({status: "empty", offers: [{agent: "a", minutes: 0}, {agent: "b", minutes: 10}]}, 1000))
        verify(!page.canPlay(0))
        verify(page.canPlay(1))
        verify(!page.canPlay(2))
        verify(page.applyRemote({status: "active", agent: "b", attempt: "x", deadline: 5000, offers: page.offers}, 1000))
        verify(!page.canPlay(1), "đang có phiên thì không giữ PC khác")
    }

    function test_appStyle() {
        // Màn hình khách dùng FluentWinUI3 ở chế độ tối (appstyle.cpp)
        compare(quickStyleName, "FluentWinUI3")
        compare(Application.styleHints.colorScheme, Qt.Dark)
    }
}

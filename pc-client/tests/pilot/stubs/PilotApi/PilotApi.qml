import QtQuick 2.15
import ComputerManager 1.0

QtObject {
    id: api
    property var requests: []
    // Lời gọi phụ (ví, nạp tiền, giữ máy, biên nhận), tách khỏi requests để test cũ đọc last() như trước.
    property var extras: []
    signal browserRequested(url url)
    signal discordFinished(string token, string error)
    signal completed(string action, var state, int status)
    signal held(string attempt, int status)
    signal receiptLoaded(string attempt, var rental, int status)
    signal walletLoaded(var wallet)
    signal topupLoaded(var topup, int status)
    signal topupQrLoaded(double amount, string source)
    signal termsLoaded(var terms, int status)
    Component.onCompleted: ComputerManager.api = api
    function last() { return requests[requests.length - 1] }
    function count(name) { return extras.filter(function(call) { return call[0] === name }).length }
    function request(action, token, attempt, agent, minutes, price) {
        requests.push({action: action, attempt: attempt || "", agent: agent || "", minutes: minutes || 0, price: price || 0})
    }
    function hold(token, attempt) { extras.push(["hold", attempt]) }
    function loadReceipt(token, attempt) { extras.push(["receipt", attempt]) }
    function loadWallet(token) { extras.push(["wallet"]) }
    function loadTopup(token) { extras.push(["topup"]) }
    function loadTopupQr(token, amount) { extras.push(["qr", amount]) }
    // Đếm riêng, không vào extras: app tải điều khoản ngay khi mở nên test cũ đọc extras[0] vẫn đúng.
    property int termsLoads: 0
    function loadTerms() { termsLoads++ }
    function cachedTerms() { return ComputerManager.keptTerms }
    function acceptedTerms() { return ComputerManager.termsAccepted }
    function rememberTerms(version) { ComputerManager.termsAccepted = version }
    function pendingEnds() { return ComputerManager.pendingEnd ? ComputerManager.pendingEnd.split(",") : [] }
    function addPendingEnd(attempt) { removePendingEnd(attempt); ComputerManager.pendingEnd = pendingEnds().concat([attempt]).join(",") }
    function removePendingEnd(attempt) { ComputerManager.pendingEnd = pendingEnds().filter(function(id) { return id !== attempt }).join(",") }
    function savedLogin() { return ComputerManager.savedLogin }
    function rememberLogin(token) {}
    function forgetLogin() {}
    function logout(token, unsentEnd) { extras.push(["logout", unsentEnd || ""]) }
    function loginDiscord() {}
    function cancelDiscord() {}
}

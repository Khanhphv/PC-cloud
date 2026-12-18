import QtQuick 2.15
import ComputerManager 1.0

QtObject {
    id: api
    property var requests: []
    signal browserRequested(url url)
    signal discordFinished(string token, string error)
    signal completed(string action, var state, int status)
    Component.onCompleted: ComputerManager.api = api
    function last() { return requests[requests.length - 1] }
    function request(action, token, attempt, agent) { requests.push({action: action, attempt: attempt || "", agent: agent || ""}) }
    function savedLogin() { return "" }
    function rememberLogin(token) {}
    function forgetLogin() {}
    function logout(token) {}
    function loginDiscord() {}
    function cancelDiscord() {}
}

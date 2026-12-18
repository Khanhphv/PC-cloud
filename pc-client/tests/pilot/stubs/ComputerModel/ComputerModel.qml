import QtQuick 2.15
import ComputerManager 1.0

QtObject {
    id: model
    signal cloudPairCompleted(string agent, string error)
    Component.onCompleted: ComputerManager.model = model
    function initialize(manager) {}
    function indexOfAgent(agent) { return 0 }
    function isPaired(row) { return false }
    function generatePinString() { return "1234" }
    function pairComputerViaPcCloud(row, pin) { return true }
    function createPilotDesktop(agent, deadline) { return {setPilotAttempt: function() {}} }
}

import QtQuick 2.15
import ComputerManager 1.0

QtObject {
    id: model
    signal cloudPairCompleted(string agent, string error)
    Component.onCompleted: ComputerManager.model = model
    function initialize(manager) {}
    function indexOfAgent(agent) { return 0 }
    property bool paired: false
    property int pairs: 0
    function isPaired(row) { return paired }
    function generatePinString() { return "1234" }
    function pairComputerViaPcCloud(row, pin) { pairs++; return true }
    function createPilotDesktop(agent, deadline) { return {setPilotAttempt: function() {}} }
}

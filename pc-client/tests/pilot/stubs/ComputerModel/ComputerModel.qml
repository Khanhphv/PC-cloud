import QtQuick 2.15
import ComputerManager 1.0

QtObject {
    id: model
    signal cloudPairCompleted(string agent, string error)
    Component.onCompleted: ComputerManager.model = model
    function initialize(manager) {}
    property int row: 0 // -1: app chưa thấy PC
    function indexOfAgent(agent) { return row }
    property bool paired: false
    property int pairs: 0
    property bool pairable: true
    function isPaired(row) { return paired }
    function generatePinString() { return "1234" }
    function pairComputerViaPcCloud(row, pin) { pairs++; return pairable }
    // Như bản thật: app chỉ mở được desktop sau khi lần hỏi máy kế tiếp thấy đã ghép nối và có danh sách ứng dụng.
    property int notReady: 0
    function createPilotDesktop(agent, deadline) { return notReady-- > 0 ? null : {setPilotAttempt: function() {}} }
}

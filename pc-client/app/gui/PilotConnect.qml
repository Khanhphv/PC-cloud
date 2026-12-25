import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

// Các bước từ lúc bấm "Chơi ngay" tới khi có hình. Bước lấy từ trạng thái thật (connectStep),
// không hiện số giây vì app không đo. app = PilotView.
Flickable {
    id: root
    required property var app
    readonly property int step: app.connectStep(app.session, app.connectStage)
    contentHeight: card.y + card.height + 32
    clip: true
    boundsBehavior: Flickable.StopAtBounds
    ScrollBar.vertical: ScrollBar {}

    PilotCard {
        id: card
        x: (root.width - width) / 2
        y: Math.max(32, (root.height - height) / 2)
        width: Math.min(520, root.width - 48)
        padding: 28

        ColumnLayout {
            width: parent.width
            spacing: 18
            ColumnLayout {
                Layout.fillWidth: true
                spacing: 2
                Label { text: qsTr("Đang mở"); color: "#9d9d9d"; font.pixelSize: 13 }
                Label { text: root.app.pcTitle; font.pixelSize: 24; font.weight: Font.DemiBold; elide: Text.ElideRight; Layout.fillWidth: true }
            }
            ProgressBar { indeterminate: root.visible; Layout.fillWidth: true }
            ColumnLayout {
                Layout.fillWidth: true
                spacing: 14
                Label {
                    objectName: "installNote"
                    visible: root.app.installFirst
                    text: qsTr("Đang cài Tailscale, khoảng 1 phút. Cài xong app sẽ giữ máy cho bạn. Khi Windows hỏi quyền, hãy bấm Yes.")
                    wrapMode: Text.Wrap
                    Layout.fillWidth: true
                }
                Repeater {
                    model: [
                        {title: qsTr("Giữ máy"), text: qsTr("PC đang cài hạn phiên cho bạn")},
                        {title: qsTr("Thiết lập kết nối riêng"), text: qsTr("Nối thẳng máy bạn với PC qua Tailscale")},
                        {title: qsTr("Kết nối tới PC"), text: qsTr("Tìm PC và ghép đôi thiết bị")},
                        {title: qsTr("Chờ hình đầu tiên"), text: qsTr("Giờ thuê bắt đầu tính từ đây")}
                    ]
                    delegate: RowLayout {
                        id: line
                        required property var modelData
                        required property int index
                        readonly property bool done: index < root.step
                        readonly property bool current: index === root.step
                        Layout.fillWidth: true
                        spacing: 14
                        Rectangle {
                            Layout.preferredWidth: 24
                            Layout.preferredHeight: 24
                            Layout.alignment: Qt.AlignTop
                            radius: 12
                            color: line.done ? root.app.accent : "transparent"
                            border.width: line.done ? 0 : 2
                            border.color: line.current ? root.app.accent : "#9d9d9d"
                            Label {
                                anchors.centerIn: parent
                                text: line.done ? "✓" : line.index + 1
                                color: line.done ? "#000000" : line.current ? root.app.accent : "#9d9d9d"
                                font.pixelSize: 12
                                font.bold: true
                            }
                        }
                        ColumnLayout {
                            Layout.fillWidth: true
                            spacing: 2
                            Label { text: line.modelData.title; color: line.done || line.current ? "#ffffff" : "#9d9d9d"; font.weight: line.current ? Font.DemiBold : Font.Normal }
                            Label { text: line.modelData.text; color: "#9d9d9d"; font.pixelSize: 13; wrapMode: Text.Wrap; Layout.fillWidth: true }
                        }
                    }
                }
            }
            RowLayout {
                Layout.fillWidth: true
                Label {
                    text: root.app.attempt ? qsTr("Mã lần kết nối %1").arg(root.app.attempt.slice(0, 12)) : ""
                    color: "#9d9d9d"
                    font.pixelSize: 12
                    elide: Text.ElideRight
                    Layout.fillWidth: true
                }
                // Đã báo có hình mà PC chưa xác nhận (thường do PC mất mạng): không hủy được nữa, chỉ kết thúc được.
                Button {
                    objectName: "endConnect"
                    visible: root.app.session === "committing" && root.app.attempt !== ""
                    text: qsTr("Kết thúc phiên")
                    onClicked: root.app.confirmEnd()
                }
                Button {
                    objectName: "cancelConnect"
                    text: qsTr("Hủy")
                    enabled: root.app.installFirst || root.app.canCancel(root.app.session, root.app.attempt)
                    onClicked: root.app.cancelRequested()
                }
            }
        }
    }
}

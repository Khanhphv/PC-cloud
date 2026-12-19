import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

// Phiên đang giữ (đã thoát stream, hoặc mở lại app) và màn hết giờ. app = PilotView.
Flickable {
    id: root
    required property var app
    readonly property bool ended: app.view === "ended"
    readonly property bool running: app.deadline > 0
    readonly property bool wide: width >= 820
    contentHeight: body.height + 56
    clip: true
    boundsBehavior: Flickable.StopAtBounds
    ScrollBar.vertical: ScrollBar {}

    ColumnLayout {
        id: body
        x: (root.width - width) / 2
        y: 28
        width: Math.min(1120, root.width - 48)
        spacing: 16

        PilotCard {
            visible: root.app.notice.length > 0
            Layout.fillWidth: true
            padding: 12
            color: "#383838"
            Label { width: parent.width; wrapMode: Text.Wrap; text: root.app.notice }
        }

        PilotCard {
            Layout.fillWidth: true
            padding: 24
            GridLayout {
                width: parent.width
                columns: root.wide ? 3 : 1
                columnSpacing: 32
                rowSpacing: 16
                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: 8
                    Label {
                        text: root.ended ? qsTr("Phiên đã kết thúc") : root.running ? qsTr("Phiên của bạn · đã thoát stream") : qsTr("Phiên của bạn · chưa lên hình")
                        color: root.app.accent
                        font.pixelSize: 13
                        font.weight: Font.DemiBold
                    }
                    Label {
                        objectName: "sessionTitle"
                        text: root.ended ? qsTr("Hết giờ thuê") : root.app.pcTitle
                        font.pixelSize: 28
                        font.weight: Font.DemiBold
                        elide: Text.ElideRight
                        Layout.fillWidth: true
                    }
                    ProgressBar {
                        visible: !root.ended && root.running && root.app.minutes > 0
                        value: root.app.minutes > 0 ? Math.min(1, root.app.remaining / (root.app.minutes * 60)) : 0
                        Layout.fillWidth: true
                    }
                    Label {
                        text: root.ended ? qsTr("Cảm ơn bạn đã dùng PC Cloud! Phiên trên %1 đã đóng.").arg(root.app.pcTitle) :
                              root.running ? qsTr("Giờ vẫn chạy khi bạn thoát stream. Quay lại trước khi hết giờ để chơi tiếp.") :
                                             qsTr("PC đã sẵn sàng. Giờ thuê chỉ bắt đầu tính khi lên hình.")
                        color: "#c8c8c8"
                        font.pixelSize: 13
                        wrapMode: Text.Wrap
                        Layout.fillWidth: true
                    }
                }
                ColumnLayout {
                    visible: !root.ended && root.running
                    spacing: 2
                    Label {
                        objectName: "sessionClock"
                        text: root.app.clockText(root.app.remaining)
                        font.pixelSize: 48
                        font.weight: Font.DemiBold
                        Layout.alignment: root.wide ? Qt.AlignRight : Qt.AlignLeft
                    }
                    Label { text: qsTr("còn lại"); color: "#9d9d9d"; font.pixelSize: 13; Layout.alignment: root.wide ? Qt.AlignRight : Qt.AlignLeft }
                }
                ColumnLayout {
                    Layout.preferredWidth: root.wide ? 190 : -1
                    Layout.fillWidth: !root.wide
                    spacing: 8
                    Button {
                        objectName: "resumeSession"
                        visible: !root.ended
                        enabled: root.app.catalog === "ready"
                        text: qsTr("Tiếp tục chơi")
                        highlighted: true
                        Layout.fillWidth: true
                        onClicked: root.app.reconnect(Date.now())
                    }
                    Button {
                        objectName: "endSession"
                        visible: !root.ended && root.app.serverBacked
                        enabled: root.app.catalog === "ready"
                        text: qsTr("Kết thúc phiên")
                        Layout.fillWidth: true
                        onClicked: root.app.confirmEnd()
                    }
                    Button {
                        objectName: "leaveEnded"
                        visible: root.ended
                        text: qsTr("Chọn máy khác")
                        highlighted: true
                        Layout.fillWidth: true
                        onClicked: root.app.leaveEnded()
                    }
                }
            }
        }

        GridLayout {
            Layout.fillWidth: true
            columns: root.wide && !root.ended ? 2 : 1
            columnSpacing: 16
            rowSpacing: 16
            PilotCard {
                visible: !root.ended
                Layout.fillWidth: true
                Layout.fillHeight: true
                Layout.preferredWidth: 1
                padding: 20
                ColumnLayout {
                    width: parent.width
                    spacing: 10
                    Label { text: qsTr("Phím tắt trong lúc chơi"); font.pixelSize: 16; font.weight: Font.DemiBold }
                    Repeater {
                        model: [
                            {label: qsTr("Xem giờ còn lại"), key: "T"},
                            {label: qsTr("Thoát stream"), key: "Q"},
                            {label: qsTr("Thông số stream"), key: "S"}
                        ]
                        delegate: RowLayout {
                            required property var modelData
                            Layout.fillWidth: true
                            Label { text: modelData.label; elide: Text.ElideRight; Layout.fillWidth: true }
                            Label { text: "Ctrl + Alt + Shift + " + modelData.key; color: "#c8c8c8"; font.pixelSize: 13 }
                        }
                    }
                }
            }
            PilotCard {
                Layout.fillWidth: true
                Layout.fillHeight: true
                Layout.preferredWidth: 1
                padding: 20
                ColumnLayout {
                    width: parent.width
                    spacing: 10
                    Label { text: qsTr("Chi tiết phiên"); font.pixelSize: 16; font.weight: Font.DemiBold }
                    Repeater {
                        model: root.app.sessionDetails(root.app.deadline, root.app.minutes, root.app.attempt)
                        delegate: RowLayout {
                            required property var modelData
                            Layout.fillWidth: true
                            Label { text: modelData.label; color: "#9d9d9d"; elide: Text.ElideRight; Layout.fillWidth: true }
                            Label { text: modelData.value }
                        }
                    }
                    Button {
                        objectName: "copyAttempt"
                        visible: root.app.attempt !== ""
                        text: attemptCopied.running ? qsTr("Đã sao chép") : qsTr("Sao chép mã lần kết nối")
                        ToolTip.visible: hovered
                        ToolTip.text: qsTr("Gửi mã này cho quản trị khi cần hỗ trợ")
                        onClicked: {
                            root.app.copyText(root.app.attempt)
                            attemptCopied.restart()
                        }
                        Timer { id: attemptCopied; interval: 2000 }
                    }
                }
            }
        }
        Label {
            visible: !root.ended
            text: qsTr("Bạn chọn được máy khác sau khi phiên này kết thúc.")
            color: "#9d9d9d"
            font.pixelSize: 12
            wrapMode: Text.Wrap
            Layout.fillWidth: true
        }
    }
}

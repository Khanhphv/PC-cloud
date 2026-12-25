import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

// Màn chào + chờ đăng nhập Discord trên trình duyệt. app = PilotView (giữ trạng thái).
Flickable {
    id: root
    required property var app
    readonly property bool wide: width >= 900
    readonly property bool waiting: app.catalog === "authenticating"
    contentHeight: grid.y + grid.height + 32
    clip: true
    boundsBehavior: Flickable.StopAtBounds
    ScrollBar.vertical: ScrollBar {}

    GridLayout {
        id: grid
        x: (root.width - width) / 2
        y: Math.max(32, (root.height - height) / 2 - 16)
        width: Math.min(1120, root.width - 48)
        columns: root.wide ? 2 : 1
        columnSpacing: 56
        rowSpacing: 28

        ColumnLayout {
            Layout.fillWidth: true
            Layout.alignment: Qt.AlignTop
            spacing: 24
            ColumnLayout {
                Layout.fillWidth: true
                spacing: 10
                Label { text: "PC CLOUD"; color: root.app.accent; font.pixelSize: 13; font.bold: true }
                Label {
                    text: qsTr("Thuê PC chơi game từ xa")
                    font.pixelSize: root.wide ? 38 : 28
                    font.weight: Font.DemiBold
                    wrapMode: Text.Wrap
                    Layout.fillWidth: true
                }
                Label {
                    text: qsTr("Game chạy trên PC của chủ máy, hình được truyền về máy bạn. Máy bạn chỉ cần Windows và mạng ổn định.")
                    color: "#c8c8c8"
                    font.pixelSize: 15
                    wrapMode: Text.Wrap
                    Layout.fillWidth: true
                    Layout.maximumWidth: 520
                }
            }
            Repeater {
                model: [
                    {icon: "qrc:/res/desktop_windows-48px.svg", title: qsTr("Chơi game nặng trên máy yếu"),
                     text: qsTr("PC cho thuê có GPU NVIDIA. Cấu hình ghi rõ trên từng máy.")},
                    {icon: "qrc:/res/play_arrow_FILL1_wght700_GRAD200_opsz48.svg", title: qsTr("Tính giờ từ lúc lên hình"),
                     text: qsTr("Chờ kết nối không bị trừ giờ. Chưa lên hình thì lượt của bạn vẫn còn.")},
                    {icon: "qrc:/res/baseline-check_circle_outline-24px.svg", title: qsTr("Hết giờ tự ngắt"),
                     text: qsTr("App nhắc khi còn 5 phút để bạn kịp lưu game.")}
                ]
                delegate: RowLayout {
                    id: feature
                    required property var modelData
                    Layout.fillWidth: true
                    spacing: 14
                    Rectangle {
                        Layout.preferredWidth: 36
                        Layout.preferredHeight: 36
                        Layout.alignment: Qt.AlignTop
                        radius: 8
                        color: "#0dffffff"
                        border.color: "#10ffffff"
                        Image {
                            anchors.centerIn: parent
                            source: feature.modelData.icon
                            sourceSize.width: 20
                            sourceSize.height: 20
                        }
                    }
                    ColumnLayout {
                        Layout.fillWidth: true
                        spacing: 2
                        Label { text: feature.modelData.title; font.pixelSize: 15; font.weight: Font.DemiBold; wrapMode: Text.Wrap; Layout.fillWidth: true }
                        Label { text: feature.modelData.text; color: "#c8c8c8"; font.pixelSize: 13; wrapMode: Text.Wrap; Layout.fillWidth: true }
                    }
                }
            }
        }

        PilotCard {
            color: "#272727"
            padding: 28
            Layout.preferredWidth: root.wide ? 440 : -1
            Layout.fillWidth: !root.wide
            Layout.alignment: Qt.AlignTop

            ColumnLayout {
                width: parent.width
                spacing: 16

                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: 4
                    Label {
                        text: root.waiting ? qsTr("Hoàn tất đăng nhập trên trình duyệt") : qsTr("Đăng nhập để chọn máy")
                        font.pixelSize: 20
                        font.weight: Font.DemiBold
                        wrapMode: Text.Wrap
                        Layout.fillWidth: true
                    }
                    Label {
                        text: root.waiting ? qsTr("Trang Discord đã mở. Cho phép ở đó rồi quay lại đây, app tự chuyển sang danh sách máy.") :
                                             qsTr("Dùng tài khoản Discord, không cần tạo tài khoản mới.")
                        color: "#c8c8c8"
                        font.pixelSize: 13
                        wrapMode: Text.Wrap
                        Layout.fillWidth: true
                    }
                }
                Label {
                    objectName: "welcomeNotice"
                    visible: text.length > 0 && !root.waiting
                    text: root.app.notice
                    color: "#ff99a4"
                    font.pixelSize: 13
                    wrapMode: Text.Wrap
                    Layout.fillWidth: true
                }
                Button {
                    objectName: "discordLogin"
                    visible: !root.waiting
                    text: qsTr("Đăng nhập bằng Discord")
                    highlighted: true
                    Layout.fillWidth: true
                    Layout.preferredHeight: 40
                    onClicked: root.app.serverBacked ? root.app.discordRequested() : root.app.login()
                }
                Label {
                    objectName: "welcomeTerms"
                    visible: !root.waiting
                    text: qsTr("Khi đăng nhập, bạn đồng ý <a href=\"terms\">Điều khoản sử dụng</a> của PC Cloud.")
                    textFormat: Text.StyledText
                    color: "#9d9d9d"
                    linkColor: root.app.accent
                    font.pixelSize: 12
                    wrapMode: Text.Wrap
                    Layout.fillWidth: true
                    onLinkActivated: root.app.openTerms()
                }
                RowLayout {
                    visible: root.waiting
                    Layout.fillWidth: true
                    spacing: 12
                    BusyIndicator { running: root.waiting; Layout.preferredWidth: 28; Layout.preferredHeight: 28 }
                    Label { text: qsTr("Tự hủy sau 3 phút nếu chưa xong"); color: "#9d9d9d"; font.pixelSize: 12; Layout.fillWidth: true; wrapMode: Text.Wrap }
                    Button { objectName: "discordCancel"; text: qsTr("Hủy"); onClicked: root.app.discordCancelled() }
                }
                Rectangle { visible: checkList.count > 0; Layout.fillWidth: true; Layout.preferredHeight: 1; color: "#10ffffff" }
                Label {
                    visible: checkList.count > 0
                    text: qsTr("MÁY BẠN ĐÃ SẴN SÀNG CHƯA")
                    color: "#9d9d9d"
                    font.pixelSize: 12
                    font.weight: Font.DemiBold
                }
                Repeater {
                    id: checkList
                    model: root.app.checks
                    delegate: RowLayout {
                        id: check
                        required property var modelData
                        readonly property color tone: modelData.ok ? "#6ccb5f" : modelData.optional ? "#9d9d9d" : "#fce100"
                        Layout.fillWidth: true
                        spacing: 10
                        Rectangle {
                            Layout.preferredWidth: 18
                            Layout.preferredHeight: 18
                            radius: 9
                            color: Qt.rgba(check.tone.r, check.tone.g, check.tone.b, 0.15)
                            Label {
                                anchors.centerIn: parent
                                text: check.modelData.ok ? "✓" : check.modelData.optional ? "–" : "!"
                                color: check.tone
                                font.pixelSize: 11
                                font.bold: true
                            }
                        }
                        Label { text: check.modelData.label; color: "#c8c8c8"; font.pixelSize: 13; elide: Text.ElideRight; Layout.fillWidth: true }
                        Label { text: check.modelData.value; font.pixelSize: 13 }
                    }
                }
            }
        }

        Label {
            objectName: "welcomeVersion"
            Layout.columnSpan: grid.columns
            Layout.fillWidth: true
            text: (root.app.version ? "PC Cloud " + root.app.version + " · " : "") + qsTr("Cài đặt stream ở biểu tượng bánh răng phía trên")
            color: "#9d9d9d"
            font.pixelSize: 12
            wrapMode: Text.Wrap
        }
    }
}

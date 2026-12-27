import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

// Nạp tiền vào ví: chọn số tiền, quét QR hoặc chép tay thông tin chuyển khoản. app = PilotView.
Dialog {
    id: root
    required property var app
    readonly property var info: app.topup
    // Số tiền đang hiện QR; 0: còn ở bước chọn số tiền.
    property double chosen: 0
    property double received: 0
    property double opening: 0
    readonly property double amount: app.parseAmount(field.text)
    readonly property bool valid: !!info && amount >= info.min && amount <= info.max

    // Mới tạo mã thì hỏi số dư nhanh, lâu chưa thấy tiền thì hỏi thưa lại.
    property bool eager: true
    onChosenChanged: eager = true
    readonly property int walletPeriod: eager ? app.hint("topup_fast", 5, 3, 60) : app.hint("topup_slow", 15, 5, 300)
    readonly property bool waiting: visible && chosen > 0

    // suggested: số tiền còn thiếu, làm tròn lên hàng nghìn.
    function show(suggested) {
        chosen = 0
        received = 0
        opening = app.wallet ? app.wallet.balance : 0
        field.text = String(Math.max(suggested > 0 ? Math.ceil(suggested / 1000) * 1000 : 100000, info ? info.min : 10000))
        app.topupRequested()
        open()
    }

    objectName: "topupDialog"
    anchors.centerIn: parent
    width: Math.min(520, parent ? parent.width - 48 : 520)
    height: Math.min(implicitHeight, parent ? parent.height - 24 : implicitHeight)
    modal: true
    title: qsTr("Nạp tiền vào ví")

    // Tiền về thì số dư tăng: báo ngay, không bắt bấm "kiểm tra".
    Connections {
        target: root.app
        enabled: root.visible
        function onWalletChanged() {
            if (!root.app.wallet)
                return
            // So với số dư thấp nhất từ lúc mở hộp: hai lần đọc ví về sai thứ tự thì không cộng hai lần, và
            // phiên vừa xong chốt tiền giữa chừng thì không làm hụt số đã nhận.
            root.opening = Math.min(root.opening, root.app.wallet.balance)
            root.received = Math.max(root.received, root.app.wallet.balance - root.opening)
        }
    }
    // Vẫn hỏi khi app ở sau cửa sổ khác (khách đang mở web ngân hàng), chỉ dừng khi thu nhỏ.
    Timer {
        objectName: "walletTimer"
        interval: root.walletPeriod * 1000
        repeat: true
        running: root.waiting && root.app.windowState !== "hidden"
        onTriggered: root.app.walletRequested()
    }
    Timer {
        interval: root.app.hint("topup_fast_for", 120, 10, 600) * 1000
        running: root.waiting && root.eager
        onTriggered: root.eager = false
    }
    Connections {
        target: root.app
        enabled: root.waiting
        function onWindowStateChanged() {
            // Chuyển khoản xong quay lại app: xem tiền về chưa ngay.
            if (root.app.windowState === "active")
                root.app.walletRequested()
        }
    }

    footer: DialogButtonBox {
        Button { visible: root.chosen > 0; text: qsTr("Đổi số tiền"); onClicked: root.chosen = 0 }
        Button { text: root.received > 0 ? qsTr("Xong") : qsTr("Đóng"); DialogButtonBox.buttonRole: DialogButtonBox.RejectRole }
    }

    Flickable {
        id: scroller
        anchors.fill: parent
        implicitHeight: body.implicitHeight
        contentHeight: body.implicitHeight
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        ScrollBar.vertical: ScrollBar {}

        ColumnLayout {
            id: body
            width: scroller.width
            spacing: 12

            PilotCard {
                objectName: "topupReceived"
                visible: root.received > 0
                Layout.fillWidth: true
                padding: 12
                color: "#393d1b"
                Label { width: parent.width; wrapMode: Text.Wrap; text: qsTr("Đã nhận %1. Tiền đã vào ví.").arg(root.app.moneyText(root.received)) }
            }
            Label {
                visible: !root.info
                text: root.app.topupError || qsTr("Đang tải thông tin chuyển khoản…")
                wrapMode: Text.Wrap
                Layout.fillWidth: true
            }
            Button { visible: !root.info && root.app.topupError !== ""; text: qsTr("Thử lại"); onClicked: root.app.topupRequested() }

            ColumnLayout {
                visible: !!root.info && root.chosen === 0
                Layout.fillWidth: true
                spacing: 12
                Flow {
                    Layout.fillWidth: true
                    spacing: 8
                    Repeater {
                        model: root.info && root.info.suggested ? root.info.suggested : []
                        delegate: Button {
                            required property int modelData
                            text: root.app.moneyText(modelData)
                            onClicked: field.text = String(modelData)
                        }
                    }
                }
                TextField {
                    id: field
                    objectName: "topupAmount"
                    Layout.fillWidth: true
                    placeholderText: qsTr("Số tiền (đ)")
                    inputMethodHints: Qt.ImhDigitsOnly
                    maximumLength: 16
                }
                Label {
                    text: root.valid ? qsTr("Sẽ nạp %1").arg(root.app.moneyText(root.amount)) :
                          root.info ? qsTr("Từ %1 đến %2").arg(root.app.moneyText(root.info.min)).arg(root.app.moneyText(root.info.max)) : ""
                    color: root.valid ? "#c8c8c8" : "#ff99a4"
                    wrapMode: Text.Wrap
                    Layout.fillWidth: true
                }
                Label {
                    text: qsTr("Tiền trong ví chỉ dùng để thuê máy, không rút ra được.")
                    color: "#c8c8c8"
                    font.pixelSize: 13
                    wrapMode: Text.Wrap
                    Layout.fillWidth: true
                }
                Button {
                    objectName: "showQr"
                    enabled: root.valid
                    text: qsTr("Tạo mã QR")
                    highlighted: true
                    Layout.fillWidth: true
                    onClicked: {
                        root.chosen = root.amount
                        root.app.qrRequested(root.chosen)
                    }
                }
            }

            ColumnLayout {
                visible: !!root.info && root.chosen > 0
                Layout.fillWidth: true
                spacing: 10
                Rectangle {
                    objectName: "topupQr"
                    visible: root.app.qrSource !== ""
                    Layout.alignment: Qt.AlignHCenter
                    Layout.preferredWidth: 252
                    Layout.preferredHeight: 252
                    radius: 8
                    color: "#ffffff"
                    Image {
                        anchors.fill: parent
                        anchors.margins: 6
                        fillMode: Image.PreserveAspectFit
                        source: root.app.qrSource
                        Accessible.name: qsTr("Mã QR chuyển %1").arg(root.app.moneyText(root.chosen))
                    }
                }
                BusyIndicator { visible: root.app.qrLoading; running: visible; Layout.alignment: Qt.AlignHCenter }
                Label {
                    visible: !root.app.qrLoading && root.app.qrSource === ""
                    text: qsTr("Chưa tải được ảnh QR. Bạn vẫn chuyển khoản được theo thông tin bên dưới.")
                    color: "#fce100"
                    wrapMode: Text.Wrap
                    Layout.fillWidth: true
                }
                Repeater {
                    model: root.info ? [
                        {label: qsTr("Ngân hàng"), value: root.info.bank},
                        {label: qsTr("Số tài khoản"), value: root.info.account, copy: true},
                        {label: qsTr("Chủ tài khoản"), value: root.info.account_name},
                        {label: qsTr("Số tiền"), value: root.app.moneyText(root.chosen), copy: true, raw: String(root.chosen)},
                        {label: qsTr("Nội dung"), value: root.info.code, copy: true}
                    ] : []
                    delegate: RowLayout {
                        id: line
                        required property var modelData
                        Layout.fillWidth: true
                        Label { text: line.modelData.label; color: "#9d9d9d"; Layout.fillWidth: true }
                        Label { text: line.modelData.value; font.weight: Font.DemiBold }
                        Button {
                            visible: !!line.modelData.copy
                            text: copied.running ? qsTr("Đã chép") : qsTr("Chép")
                            Accessible.name: qsTr("Chép %1").arg(line.modelData.label)
                            onClicked: {
                                root.app.copyText(line.modelData.raw || line.modelData.value)
                                copied.restart()
                            }
                            Timer { id: copied; interval: 2000 }
                        }
                    }
                }
                Label {
                    text: qsTr("Giữ nguyên nội dung chuyển khoản để tiền tự vào ví. Thường mất dưới 1 phút, màn này tự cập nhật.")
                    color: "#c8c8c8"
                    font.pixelSize: 13
                    wrapMode: Text.Wrap
                    Layout.fillWidth: true
                }
            }
        }
    }
}

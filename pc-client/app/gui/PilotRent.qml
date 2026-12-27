import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

// Chọn thời lượng thuê trả tiền: tổng tiền giữ trước, so với ví. app = PilotView.
Dialog {
    id: root
    required property var app
    property string agent: ""
    property int minutes: 60
    // Đọc lại từ danh sách mỗi lần làm mới, để giá đổi hoặc máy có người thuê thì thấy ngay.
    readonly property var offer: app.offerOf(agent)
    readonly property var packages: app.packagesOf(offer)
    readonly property var chosen: app.packageOf(offer, minutes)
    // Tiền giữ do server tính.
    readonly property double cost: chosen ? chosen.hold : 0
    readonly property double missing: app.wallet ? Math.max(0, cost - app.wallet.available) : cost
    readonly property bool ready: !!offer && chosen !== null && app.canRent(offer) && missing === 0

    function show(name) {
        agent = name
        if (chosen === null && packages.length)
            minutes = packages[0].minutes
        open()
    }

    objectName: "rentDialog"
    anchors.centerIn: parent
    width: Math.min(520, parent ? parent.width - 48 : 520)
    modal: true
    title: offer ? qsTr("Thuê %1").arg(offer.name || offer.agent) : qsTr("Máy vừa có người thuê")
    footer: DialogButtonBox {
        Button { text: qsTr("Để sau"); DialogButtonBox.buttonRole: DialogButtonBox.RejectRole }
    }

    ColumnLayout {
        width: parent.width
        spacing: 14
        Label {
            visible: !root.offer
            text: qsTr("Hãy đóng hộp này và chọn máy khác.")
            wrapMode: Text.Wrap
            Layout.fillWidth: true
        }
        Label { visible: !!root.offer; text: qsTr("Chơi bao lâu?"); font.weight: Font.DemiBold }
        Flow {
            visible: !!root.offer
            Layout.fillWidth: true
            spacing: 8
            Repeater {
                // Model là số lượng (không phải mảng) để nút không bị tạo lại mỗi lần danh sách làm mới.
                model: root.packages.length
                delegate: Button {
                    required property int index
                    readonly property int duration: index < root.packages.length ? root.packages[index].minutes : 0
                    objectName: "rent" + duration
                    text: root.app.durationText(duration)
                    checkable: true
                    autoExclusive: true
                    checked: root.minutes === duration
                    onClicked: root.minutes = duration
                }
            }
        }
        RowLayout {
            visible: !!root.offer
            Layout.fillWidth: true
            Label { text: qsTr("Giữ trước"); color: "#c8c8c8"; Layout.fillWidth: true }
            Label { objectName: "rentCost"; text: root.app.moneyText(root.cost); font.pixelSize: 22; font.weight: Font.DemiBold }
        }
        RowLayout {
            visible: !!root.offer && !!root.app.wallet
            Layout.fillWidth: true
            Label { text: qsTr("Ví dùng được"); color: "#c8c8c8"; Layout.fillWidth: true }
            Label { text: root.app.wallet ? root.app.moneyText(root.app.wallet.available) : "" }
        }
        RowLayout {
            objectName: "rentMissing"
            visible: !!root.offer && root.missing > 0
            Layout.fillWidth: true
            Label { text: qsTr("Còn thiếu %1").arg(root.app.moneyText(root.missing)); color: "#ff99a4"; Layout.fillWidth: true }
            Button { objectName: "rentTopup"; text: qsTr("Nạp tiền"); onClicked: root.app.openTopup(root.missing) }
        }
        Label {
            visible: !!root.offer
            text: qsTr("Tiền tính theo phút, từ lúc lên hình. Kết thúc sớm thì phần chưa dùng trả lại ví ngay. Không lên hình thì không trừ tiền.")
            color: "#c8c8c8"
            font.pixelSize: 13
            wrapMode: Text.Wrap
            Layout.fillWidth: true
        }
        // Ở đây chứ không ở footer: DialogButtonBox của Qt bỏ màu nút chính của nút tự đặt.
        Button {
            objectName: "confirmRent"
            visible: !!root.offer
            text: qsTr("Thuê và chơi")
            highlighted: true
            enabled: root.ready
            Layout.fillWidth: true
            onClicked: {
                root.close()
                root.app.rentOffer(root.agent, root.minutes)
            }
        }
    }
}

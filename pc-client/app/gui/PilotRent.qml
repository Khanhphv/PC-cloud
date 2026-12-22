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
    readonly property double cost: offer ? app.rentalCost(offer.price, minutes) : 0
    readonly property double missing: app.wallet ? Math.max(0, cost - app.wallet.available) : cost
    readonly property bool ready: !!offer && app.canRent(offer) && missing === 0

    function show(name) {
        agent = name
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
                model: [30, 60, 90, 120, 180, 240, 360, 480]
                delegate: Button {
                    required property int modelData
                    objectName: "rent" + modelData
                    text: root.app.durationText(modelData)
                    checkable: true
                    autoExclusive: true
                    checked: root.minutes === modelData
                    onClicked: root.minutes = modelData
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

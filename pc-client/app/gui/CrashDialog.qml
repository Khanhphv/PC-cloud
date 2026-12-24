import QtQuick 2.15
import QtQuick.Controls 2.15

// Hỏi gửi báo cáo khi lần chạy trước bị crash. Đóng bằng cách nào cũng phải chọn, để không hỏi lại mãi.
Dialog {
    id: root
    signal answered(bool send)
    anchors.centerIn: parent
    modal: true
    closePolicy: Popup.NoAutoClose
    title: qsTr("Lần trước PC Cloud bị tắt đột ngột")
    footer: DialogButtonBox {
        Button { objectName: "sendCrash"; text: qsTr("Gửi báo cáo"); highlighted: true; DialogButtonBox.buttonRole: DialogButtonBox.AcceptRole }
        Button { objectName: "skipCrash"; text: qsTr("Không gửi"); DialogButtonBox.buttonRole: DialogButtonBox.RejectRole }
    }
    Label {
        width: 420
        wrapMode: Text.Wrap
        text: qsTr("Gửi báo cáo lỗi để PC Cloud sửa? Báo cáo gồm phiên bản app, vị trí lỗi và các dòng log cuối, không có hình ảnh, mật khẩu hay file của bạn.")
    }
    onAccepted: answered(true)
    onRejected: answered(false)
}

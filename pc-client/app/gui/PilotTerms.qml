import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

// Điều khoản sử dụng, Markdown tải từ server (app.terms). mustAccept: server có phiên bản khác bản đã
// đồng ý trên máy này, phải bấm Đồng ý (hoặc Đăng xuất) mới dùng tiếp. app = PilotView.
Dialog {
    id: root
    required property var app
    property bool mustAccept: false
    readonly property var terms: app.terms
    // Chưa tải được và đã có kết quả lỗi (0: mạng hoặc dữ liệu sai, khác: HTTP); -1 là đang tải.
    readonly property bool failed: terms === null && app.termsStatus !== -1

    function show(accept) {
        mustAccept = accept
        open()
    }

    objectName: "termsDialog"
    anchors.centerIn: parent
    width: Math.min(760, parent ? parent.width - 48 : 760)
    height: Math.min(implicitHeight, parent ? parent.height - 24 : implicitHeight)
    modal: true
    closePolicy: mustAccept ? Popup.NoAutoClose : (Popup.CloseOnEscape | Popup.CloseOnPressOutside)
    title: qsTr("Điều khoản sử dụng")

    footer: DialogButtonBox {
        Button {
            objectName: "termsAccept"
            visible: root.mustAccept
            enabled: root.terms !== null
            highlighted: true
            text: qsTr("Đồng ý và tiếp tục")
            onClicked: root.app.acceptTerms()
        }
        Button {
            objectName: "termsLogout"
            visible: root.mustAccept
            flat: true
            text: qsTr("Đăng xuất")
            // Đăng xuất trước rồi mới đóng: style không có hiệu ứng đóng thì onClosed chạy ngay, checkTerms
            // phải thấy đã đăng xuất để không mở lại.
            onClicked: {
                root.app.logoutRequested()
                root.close()
            }
        }
        Button {
            objectName: "termsClose"
            visible: !root.mustAccept
            text: qsTr("Đóng")
            DialogButtonBox.buttonRole: DialogButtonBox.RejectRole
        }
    }

    // Tay cầm (D-pad → phím mũi tên) và bàn phím cuộn được văn bản dài; Tab vẫn sang các nút.
    onOpened: scroller.forceActiveFocus()
    Flickable {
        id: scroller
        anchors.fill: parent
        implicitHeight: body.implicitHeight
        contentHeight: body.implicitHeight
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        ScrollBar.vertical: ScrollBar {}
        function scrollBy(delta) { contentY = Math.max(0, Math.min(contentHeight - height, contentY + delta)) }
        Keys.onUpPressed: scrollBy(-60)
        Keys.onDownPressed: scrollBy(60)
        Keys.onPressed: function(event) {
            if (event.key === Qt.Key_PageUp) { scrollBy(-height); event.accepted = true }
            else if (event.key === Qt.Key_PageDown) { scrollBy(height); event.accepted = true }
        }

        ColumnLayout {
            id: body
            width: scroller.width
            spacing: 12

            Label {
                visible: root.mustAccept && root.terms !== null
                text: root.terms && root.app.termsAccepted ? qsTr("Điều khoản đã đổi (bản %1). Đọc và bấm Đồng ý để tiếp tục thuê máy.").arg(root.terms.version)
                                                            : qsTr("Đọc và bấm Đồng ý để tiếp tục thuê máy.")
                color: root.app.accent
                font.pixelSize: 13
                wrapMode: Text.Wrap
                Layout.fillWidth: true
            }
            Label {
                visible: root.terms === null
                text: root.failed ? qsTr("Chưa tải được điều khoản. Kiểm tra mạng rồi thử lại, hoặc xem trên trang web PC Cloud (mục Điều khoản sử dụng).")
                                  : qsTr("Đang tải điều khoản…")
                color: root.failed ? "#ff99a4" : "#c8c8c8"
                font.pixelSize: 14
                wrapMode: Text.Wrap
                Layout.fillWidth: true
            }
            Button {
                objectName: "termsRetry"
                visible: root.failed
                text: qsTr("Thử lại")
                onClicked: root.app.requestTerms()
            }
            Label {
                objectName: "termsText"
                visible: root.terms !== null
                text: root.terms ? root.terms.markdown : ""
                textFormat: Text.MarkdownText
                wrapMode: Text.Wrap
                font.pixelSize: 14
                linkColor: root.app.accent
                Layout.fillWidth: true
                // Chỉ mở web/mail: openUrlExternally mở được cả file: nếu nội dung bị tráo.
                onLinkActivated: function(link) { if (/^(https?:|mailto:)/i.test(link)) Qt.openUrlExternally(link) }
            }
        }
    }
}

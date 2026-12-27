import QtQuick 2.15
import QtQuick.Controls 2.15
import QtQuick.Layouts 1.15

// Danh sách PC đang trống: đang tải, lỗi, chưa có máy, và thẻ chọn máy. app = PilotView.
Flickable {
    id: root
    required property var app
    readonly property int columnCount: Math.max(1, Math.min(3, Math.floor((body.width + 12) / 292)))
    readonly property real cardWidth: Math.floor((body.width - 12 * (columnCount - 1)) / columnCount)
    readonly property bool hasOffers: app.offers.length > 0
    readonly property bool loading: app.catalog === "loading"
    readonly property bool failed: app.catalog === "error"
    contentHeight: body.height + 48
    clip: true
    boundsBehavior: Flickable.StopAtBounds
    ScrollBar.vertical: ScrollBar {}

    // Đi bằng bàn phím/tay cầm: cuộn để thẻ đang chọn luôn thấy được.
    function reveal(item) {
        var top = item.mapToItem(contentItem, 0, 0).y
        if (top < contentY)
            contentY = Math.max(0, top - 24)
        else if (top + item.height > contentY + height)
            contentY = Math.max(0, Math.min(contentHeight - height, top + item.height + 24 - height))
    }

    ColumnLayout {
        id: body
        x: (root.width - width) / 2
        y: 24
        width: Math.min(1200, root.width - 48)
        spacing: 16

        RowLayout {
            Layout.fillWidth: true
            spacing: 8
            ColumnLayout {
                Layout.fillWidth: true
                spacing: 4
                Label { text: qsTr("Chọn máy để chơi"); font.pixelSize: 26; font.weight: Font.DemiBold; wrapMode: Text.Wrap; Layout.fillWidth: true }
                Label {
                    text: root.failed ? qsTr("Tự thử lại sau %1 giây").arg(root.app.retryDelay) :
                          root.hasOffers ? qsTr("%1 máy đang trống · danh sách tự làm mới mỗi %2 giây").arg(root.app.offers.length).arg(root.app.listPeriod("active")) :
                          root.loading ? qsTr("Đang tải danh sách…") : qsTr("Danh sách tự làm mới mỗi %1 giây").arg(root.app.listPeriod("active"))
                    color: "#c8c8c8"
                    font.pixelSize: 14
                    wrapMode: Text.Wrap
                    Layout.fillWidth: true
                }
                Label {
                    objectName: "pilotPriceNote"
                    visible: root.hasOffers && !root.failed && !root.app.wallet
                    text: qsTr("Đang chạy thử, chưa thu tiền. Giá trên thẻ chỉ để tham khảo.")
                    color: "#c8c8c8"
                    font.pixelSize: 13
                    wrapMode: Text.Wrap
                    Layout.fillWidth: true
                }
            }
            Button {
                objectName: "sortOffers"
                visible: root.hasOffers && !root.failed
                text: root.app.sortKey === "ping" ? qsTr("Sắp xếp: độ trễ") : qsTr("Sắp xếp: giá")
                onClicked: root.app.sortKey = root.app.sortKey === "ping" ? "price" : "ping"
            }
            Button {
                objectName: "refreshOffers"
                visible: !root.failed
                enabled: !root.loading
                text: qsTr("Làm mới")
                onClicked: root.app.reload()
            }
        }

        PilotCard {
            objectName: "walletBar"
            visible: !!root.app.wallet && !root.failed
            Layout.fillWidth: true
            padding: 14
            RowLayout {
                width: parent.width
                spacing: 12
                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: 2
                    Label { text: qsTr("Ví dùng được ngay"); color: "#9d9d9d"; font.pixelSize: 13; Layout.fillWidth: true }
                    Label {
                        objectName: "walletAvailable"
                        text: root.app.wallet ? root.app.moneyText(root.app.wallet.available) : ""
                        font.pixelSize: 20
                        font.weight: Font.DemiBold
                    }
                    Label {
                        visible: !!root.app.wallet && root.app.wallet.held > 0
                        text: root.app.wallet ? qsTr("Đang giữ %1 cho phiên thuê").arg(root.app.moneyText(root.app.wallet.held)) : ""
                        color: "#9d9d9d"
                        font.pixelSize: 12
                    }
                }
                Button { objectName: "topup"; text: qsTr("Nạp tiền"); onClicked: root.app.openTopup(0) }
            }
        }

        // Kết quả của thao tác vừa rồi, hoặc lượt miễn phí đang bị giữ.
        PilotCard {
            visible: !root.failed && offersNotice.text.length > 0
            Layout.fillWidth: true
            padding: 12
            color: "#383838"
            Label {
                id: offersNotice
                objectName: "offersNotice"
                width: parent.width
                wrapMode: Text.Wrap
                text: {
                    var lines = []
                    if (root.app.notice)
                        lines.push(root.app.notice)
                    if (root.app.freeTurnHeld)
                        lines.push(qsTr("Lượt miễn phí tạm chưa dùng được, sẽ mở lại sau.") +
                                   (root.app.canRentAny ? " " + qsTr("Bạn vẫn thuê được máy khác.") : ""))
                    else if (root.app.session === "failed" && !root.app.notice)
                        lines.push(qsTr("Không mở được màn hình PC.") + " " + root.app.nothingLost() + " " + qsTr("Hãy thử lại sau ít phút."))
                    return lines.join("\n")
                }
            }
        }
        PilotCard {
            objectName: "trialBanner"
            visible: root.hasOffers && !root.failed && root.app.trial === "available" && !root.app.freeTurnHeld
            Layout.fillWidth: true
            padding: 12
            color: "#393d1b"
            Label {
                width: parent.width
                wrapMode: Text.Wrap
                textFormat: Text.StyledText
                text: qsTr("<b>Bạn có 1 lượt thử miễn phí.</b> Dùng ở máy nào cũng được, chỉ tính khi đã lên hình.")
            }
        }

        PilotCard {
            objectName: "offersError"
            visible: root.failed
            Layout.fillWidth: true
            padding: 20
            color: "#442726"
            ColumnLayout {
                width: parent.width
                spacing: 12
                Label { text: qsTr("Không tải được danh sách máy"); font.pixelSize: 16; font.weight: Font.DemiBold; wrapMode: Text.Wrap; Layout.fillWidth: true }
                Label {
                    text: root.app.notice || qsTr("Máy bạn chưa kết nối được tới PC Cloud. Kiểm tra mạng hoặc VPN rồi thử lại.")
                    color: "#c8c8c8"
                    wrapMode: Text.Wrap
                    Layout.fillWidth: true
                }
                RowLayout {
                    spacing: 8
                    Button { objectName: "retryOffers"; text: qsTr("Thử lại"); highlighted: true; onClicked: root.app.retry() }
                    Button {
                        text: errorCopied.running ? qsTr("Đã sao chép") : qsTr("Sao chép thông tin lỗi")
                        onClicked: {
                            root.app.copyText("PC Cloud " + root.app.version + " · " + new Date().toISOString() + " · " +
                                              root.app.errorDetail + " · " + root.app.notice)
                            errorCopied.restart()
                        }
                        Timer { id: errorCopied; interval: 2000 }
                    }
                }
            }
        }

        PilotCard {
            objectName: "offersEmpty"
            visible: !root.hasOffers && !root.failed && !root.loading
            Layout.fillWidth: true
            padding: 40
            ColumnLayout {
                width: parent.width
                spacing: 8
                Label { text: qsTr("Chưa có máy trống"); font.pixelSize: 18; font.weight: Font.DemiBold; horizontalAlignment: Text.AlignHCenter; Layout.fillWidth: true }
                Label {
                    text: qsTr("Mọi PC đang có người chơi hoặc chủ máy đang tắt cho thuê.") +
                          (root.app.trial === "available" ? "\n" + qsTr("Lượt thử miễn phí của bạn vẫn còn.") : "")
                    color: "#c8c8c8"
                    horizontalAlignment: Text.AlignHCenter
                    wrapMode: Text.Wrap
                    Layout.fillWidth: true
                }
            }
        }

        Flow {
            visible: !root.failed && (root.hasOffers || root.loading)
            Layout.fillWidth: true
            spacing: 12

            // Khung giữ chỗ lúc tải lần đầu để màn không nhảy.
            Repeater {
                model: root.loading && !root.hasOffers ? 3 : 0
                delegate: Rectangle { width: root.cardWidth; height: 178; radius: 8; color: "#2d2d2d"; border.color: "#12ffffff"; opacity: 0.6 }
            }
            // Model là số lượng (không phải mảng) để thẻ không bị tạo lại mỗi lần làm mới,
            // giữ được nút đang chọn bằng bàn phím/tay cầm.
            Repeater {
                model: root.app.offers.length
                delegate: PilotCard {
                    id: card
                    required property int index
                    readonly property int source: index < root.app.order.length ? root.app.order[index] : -1
                    readonly property var offer: source >= 0 && source < root.app.offers.length ? root.app.offers[source] : ({})
                    width: root.cardWidth
                    ColumnLayout {
                        width: parent.width
                        spacing: 10
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 6
                            Label { objectName: "offerName" + card.index; text: card.offer.name || card.offer.agent || ""; font.pixelSize: 15; font.weight: Font.DemiBold; elide: Text.ElideRight; Layout.fillWidth: true }
                            Rectangle { visible: ping.visible; Layout.preferredWidth: 8; Layout.preferredHeight: 8; radius: 4; color: root.app.pingColor(card.offer.rtt_ms || 0) }
                            Label { id: ping; visible: text.length > 0; text: root.app.pingText(card.offer.rtt_ms); color: "#c8c8c8"; font.pixelSize: 13 }
                        }
                        Label { text: card.offer.gpu || qsTr("GPU chưa rõ"); color: "#c8c8c8"; font.pixelSize: 13; elide: Text.ElideRight; Layout.fillWidth: true }
                        // Giữ dòng trống khi chưa biết RAM để các thẻ cao bằng nhau.
                        Label { text: root.app.ramText(card.offer.ram_mb || 0) || " "; color: "#9d9d9d"; font.pixelSize: 12 }
                        RowLayout {
                            Layout.fillWidth: true
                            Label { text: root.app.priceText(card.offer.price || 0); font.pixelSize: 18; font.weight: Font.DemiBold; Layout.fillWidth: true; elide: Text.ElideRight }
                            Label { text: root.app.offerText(card.offer); color: "#9d9d9d"; font.pixelSize: 12 }
                        }
                        Button {
                            objectName: "play" + card.index
                            // Còn lượt miễn phí thì dùng trước, hết lượt mới tới thuê trả tiền.
                            readonly property bool rent: !!root.app.wallet && card.offer.mode === "rent"
                            Layout.fillWidth: true
                            highlighted: true
                            text: rent ? qsTr("Thuê máy") : qsTr("Chơi ngay")
                            enabled: rent ? root.app.canRent(card.offer) : root.app.canPlay(card.source)
                            onActiveFocusChanged: if (activeFocus) root.reveal(card)
                            onClicked: rent ? root.app.openRent(card.offer.agent) : root.app.reserveOffer(card.source)
                        }
                    }
                }
            }
        }

        RowLayout {
            Layout.fillWidth: true
            Label {
                text: root.hasOffers && !root.failed ? qsTr("Độ trễ là số ước tính: xanh dưới 30 ms, vàng 30–60 ms, đỏ trên 60 ms.") : ""
                color: "#9d9d9d"
                font.pixelSize: 12
                wrapMode: Text.Wrap
                Layout.fillWidth: true
            }
            Label { objectName: "appVersion"; visible: text.length > 0; text: root.app.version ? "PC Cloud " + root.app.version : ""; color: "#9d9d9d"; font.pixelSize: 12 }
            Button { objectName: "logout"; text: qsTr("Đăng xuất"); flat: true; onClicked: root.app.logoutRequested() }
        }
    }
}

import QtQuick 2.15

// Khung thẻ dùng chung của các màn PC Cloud (nền, viền, bo góc theo bản thiết kế).
// Đặt 1 phần tử con làm nội dung: khung cao theo chiều cao của nó.
Rectangle {
    id: frame
    default property alias content: inner.data
    property int padding: 16
    color: "#2d2d2d"
    border.color: "#12ffffff"
    radius: 8
    implicitHeight: inner.childrenRect.height + 2 * padding

    Item {
        id: inner
        x: frame.padding
        y: frame.padding
        width: frame.width - 2 * frame.padding
        height: childrenRect.height
    }
}

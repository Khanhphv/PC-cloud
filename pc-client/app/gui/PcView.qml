import QtQuick 2.9
import QtQuick.Controls 2.2
import QtQuick.Layouts 1.3

import ComputerModel 1.0

import ComputerManager 1.0
import StreamingPreferences 1.0
import SystemProperties 1.0
import SdlGamepadKeyNavigation 1.0

CenteredGridView {
    property ComputerModel computerModel : createModel()

    id: pcGrid
    focus: true
    activeFocusOnTab: true
    topMargin: 20
    bottomMargin: 5
    cellWidth: 310; cellHeight: 330;
    objectName: qsTr("Computers")
    property string selectedAgent: ""
    property bool pairingStarted: false
    property bool joiningCloudNetwork: false

    function catalogEntry(agent) {
        if (!agent) return null
        var hosts = ComputerManager.cloudCatalog
        for (var i = 0; i < hosts.length; ++i) {
            if (hosts[i].agent_id === agent) return hosts[i]
        }
        return null
    }

    function statusText(availability) {
        if (availability === "ready") return qsTr("Online")
        if (availability === "pending") return qsTr("Online · Chưa sẵn sàng")
        return qsTr("Offline")
    }

    function clearSelection() {
        selectedAgent = ""
        pairingStarted = false
        joiningCloudNetwork = false
        cloudWait.close()
        cloudDeadline.stop()
    }

    function cancelSelection() {
        ComputerManager.cancelCloudPair(selectedAgent)
        clearSelection()
    }

    function trySelection() {
        if (!selectedAgent || pairingStarted || joiningCloudNetwork) return
        var row = computerModel.indexOfAgent(selectedAgent)
        if (row >= 0) {
            if (computerModel.isPaired(row)) {
                var agent = selectedAgent
                clearSelection()
                var component = Qt.createComponent("AppView.qml")
                stackView.push(component.createObject(stackView, {"computerIndex": row, "objectName": agent}))
                return
            }
            pairingStarted = computerModel.pairComputerViaPcCloud(row, computerModel.generatePinString())
        }
    }

    function selectAgent(agent) {
        var host = catalogEntry(agent)
        if (selectedAgent || (host && host.availability !== "ready")) return
        selectedAgent = agent
        joiningCloudNetwork = host !== null && host.connect_mode === "tailscale" && ComputerManager.cloudTailscaleSetupAvailable
        cloudWait.open()
        if (joiningCloudNetwork) {
            ComputerManager.setupCloudTailscale(agent)
        } else {
            cloudDeadline.restart()
            trySelection()
        }
    }

    function cloudNetworkReady(agent, error) {
        if (agent !== selectedAgent || !joiningCloudNetwork) return
        joiningCloudNetwork = false
        if (error) {
            clearSelection()
            cloudFailure.agent = agent
            cloudFailure.text = error
            cloudFailure.open()
        } else {
            cloudDeadline.restart()
            trySelection()
        }
    }

    function cloudComplete(agent, error) {
        if (agent !== selectedAgent || !pairingStarted) return
        var row = computerModel.indexOfAgent(agent)
        clearSelection()
        if (error) {
            cloudFailure.agent = agent
            cloudFailure.text = error
            cloudFailure.open()
        } else if (row >= 0) {
            var component = Qt.createComponent("AppView.qml")
            stackView.push(component.createObject(stackView, {"computerIndex": row, "objectName": agent}))
        }
    }

    Timer {
        interval: 500
        repeat: true
        running: pcGrid.selectedAgent !== "" && !pcGrid.pairingStarted && !pcGrid.joiningCloudNetwork
        onTriggered: pcGrid.trySelection()
    }
    Timer {
        id: cloudDeadline
        interval: 60000
        onTriggered: {
            cloudFailure.agent = pcGrid.selectedAgent
            pcGrid.cancelSelection()
            cloudFailure.text = qsTr("Hết thời gian chờ ghép nối.")
            cloudFailure.open()
        }
    }
    NavigableMessageDialog {
        id: cloudWait
        showSpinner: true
        text: pcGrid.joiningCloudNetwork
              ? qsTr("Đang kết nối mạng PC Cloud… Nếu Windows yêu cầu cài Tailscale, hãy xác nhận.")
              : pcGrid.pairingStarted ? qsTr("Đang ghép nối…") : qsTr("Đang chuẩn bị kết nối…")
        standardButtons: Dialog.Cancel
        onRejected: pcGrid.cancelSelection()
    }
    NavigableMessageDialog {
        id: cloudFailure
        property string agent
        standardButtons: Dialog.Retry | Dialog.Cancel
        onAccepted: pcGrid.selectAgent(agent)
    }

    Component.onCompleted: {
        // Don't show any highlighted item until interacting with them.
        // We do this here instead of onActivated to avoid losing the user's
        // selection when backing out of a different page of the app.
        currentIndex = -1
    }

    // Note: Any initialization done here that is critical for streaming must
    // also be done in CliStartStreamSegue.qml, since this code does not run
    // for command-line initiated streams.
    StackView.onActivated: {
        // Setup signals on CM
        ComputerManager.computerAddCompleted.connect(addComplete)

        // Highlight the first item if a gamepad is connected
        if (currentIndex === -1 && SdlGamepadKeyNavigation.getConnectedGamepads() > 0) {
            currentIndex = 0
        }
    }

    StackView.onDeactivating: {
        ComputerManager.computerAddCompleted.disconnect(addComplete)
    }

    function pairingComplete(error)
    {
        // Close the PIN dialog
        pairDialog.close()

        // Display a failed dialog if we got an error
        if (error !== undefined) {
            errorDialog.text = error
            errorDialog.helpText = ""
            errorDialog.open()
        }
    }

    function addComplete(success, detectedPortBlocking)
    {
        if (!success) {
            errorDialog.text = qsTr("Unable to connect to the specified PC.")

            if (detectedPortBlocking) {
                errorDialog.text += "\n\n" + qsTr("This PC's Internet connection is blocking Moonlight. Streaming over the Internet may not work while connected to this network.")
            }
            else {
                errorDialog.helpText = qsTr("Click the Help button for possible solutions.")
            }

            errorDialog.open()
        }
    }

    function createModel()
    {
        var model = Qt.createQmlObject('import ComputerModel 1.0; ComputerModel {}', parent, '')
        model.initialize(ComputerManager)
        model.pairingCompleted.connect(pairingComplete)
        model.cloudPairCompleted.connect(cloudComplete)
        model.connectionTestCompleted.connect(testConnectionDialog.connectionTestComplete)
        return model
    }

    Row {
        anchors.centerIn: parent
        spacing: 5
        visible: pcGrid.count === 0

        BusyIndicator {
            id: searchSpinner
            visible: StreamingPreferences.enableMdns
            running: visible
        }

        Label {
            height: searchSpinner.height
            elide: Label.ElideRight
            text: StreamingPreferences.enableMdns ? qsTr("Searching for compatible hosts on your local network...")
                                                  : qsTr("Automatic PC discovery is disabled. Add your PC manually.")
            font.pointSize: 20
            verticalAlignment: Text.AlignVCenter
            wrapMode: Text.Wrap
        }
    }

    Connections {
        target: ComputerManager
        function onCloudRelayFailed(agent, error) { pcGrid.cloudComplete(agent, error) }
        function onCloudHostSelected(agent) { pcGrid.selectAgent(agent) }
        function onCloudTailscaleSetupFinished(agent, error) { pcGrid.cloudNetworkReady(agent, error) }
    }

    NavigableDialog {
        id: activityDialog
        width: Math.min(pcGrid.width * 0.92, 680)
        height: Math.min(pcGrid.height * 0.8, 480)
        title: qsTr("Nhật ký PC Cloud")
        standardButtons: Dialog.Close
        contentItem: ListView {
            clip: true
            model: ComputerManager.cloudLog
            ScrollBar.vertical: ScrollBar {}
            delegate: Label {
                width: ListView.view.width - 16
                padding: 4
                wrapMode: Text.Wrap
                textFormat: Text.PlainText
                text: modelData
            }
        }
    }

    header: Column {
        Button {
            text: qsTr("Nhật ký PC Cloud")
            onClicked: activityDialog.open()
        }
        BusyIndicator {
            visible: !ComputerManager.cloudCatalogLoaded
            running: visible
        }
        ComboBox {
            id: cloudPicker
            width: Math.min(pcGrid.width, 400)
            visible: ComputerManager.cloudCatalog.length > 0
            model: ComputerManager.cloudCatalog
            textRole: "hostname"
            displayText: qsTr("Chọn host PC Cloud")
            delegate: ItemDelegate {
                width: cloudPicker.width
                text: (modelData.hostname || modelData.agent_id) + " · " + pcGrid.statusText(modelData.availability)
                enabled: modelData.availability === "ready"
                highlighted: cloudPicker.highlightedIndex === index
            }
            onActivated: {
                var host = ComputerManager.cloudCatalog[index]
                if (host && host.availability === "ready") pcGrid.selectAgent(host.agent_id)
            }
        }
    }

    model: computerModel

    delegate: NavigableItemDelegate {
        width: 300; height: 320;
        grid: pcGrid

        readonly property var cloudHost: pcGrid.catalogEntry(model.agentId)
        readonly property bool cloudUnavailable: cloudHost !== null && cloudHost.availability !== "ready"
        readonly property string hostStatus: cloudHost ? pcGrid.statusText(cloudHost.availability)
            : model.statusUnknown ? qsTr("Đang kiểm tra…") : model.online ? qsTr("Online") : qsTr("Offline")

        property alias pcContextMenu : pcContextMenuLoader.item

        Image {
            id: pcIcon
            opacity: cloudUnavailable || (!model.statusUnknown && !model.online) ? 0.5 : 1
            anchors.horizontalCenter: parent.horizontalCenter
            source: "qrc:/res/desktop_windows-48px.svg"
            sourceSize {
                width: 200
                height: 200
            }
        }

        Image {
            // TODO: Tooltip
            id: stateIcon
            anchors.horizontalCenter: pcIcon.horizontalCenter
            anchors.verticalCenter: pcIcon.verticalCenter
            anchors.verticalCenterOffset: !model.online ? -18 : -16
            visible: !model.statusUnknown && (!model.online || !model.paired)
            source: !model.online ? "qrc:/res/warning_FILL1_wght300_GRAD200_opsz24.svg" : "qrc:/res/baseline-lock-24px.svg"
            sourceSize {
                width: !model.online ? 75 : 70
                height: !model.online ? 75 : 70
            }
        }

        BusyIndicator {
            id: statusUnknownSpinner
            anchors.horizontalCenter: pcIcon.horizontalCenter
            anchors.verticalCenter: pcIcon.verticalCenter
            anchors.verticalCenterOffset: -15
            width: 75
            height: 75
            visible: model.statusUnknown
            running: visible
        }

        Label {
            id: pcNameText
            text: model.name

            width: parent.width
            anchors.top: pcIcon.bottom
            anchors.bottom: statusLabel.top
            font.pointSize: 30
            horizontalAlignment: Text.AlignHCenter
            wrapMode: Text.Wrap
            elide: Text.ElideRight
        }

        Label {
            id: statusLabel
            anchors.horizontalCenter: parent.horizontalCenter
            anchors.bottom: parent.bottom
            anchors.bottomMargin: 8
            text: hostStatus
            font.bold: true
        }

        // Display a tooltip with the full name if it's truncated
        ToolTip.text: model.name
        ToolTip.delay: 1000
        ToolTip.timeout: 5000
        ToolTip.visible: (hovered || highlighted) && pcNameText.truncated

        Loader {
            id: pcContextMenuLoader
            asynchronous: true
            sourceComponent: NavigableMenu {
                id: pcContextMenu
                initiator: pcContextMenuLoader.parent
                MenuItem {
                    text: qsTr("PC Status: %1").arg(hostStatus)
                    font.bold: true
                    enabled: false
                }
                NavigableMenuItem {
                    text: qsTr("View All Apps")
                    onTriggered: {
                        var component = Qt.createComponent("AppView.qml")
                        var appView = component.createObject(stackView, {"computerIndex": index, "objectName": model.name, "showHiddenGames": true})
                        stackView.push(appView)
                    }
                    visible: !cloudUnavailable && model.online && model.paired
                }
                NavigableMenuItem {
                    text: qsTr("Wake PC")
                    onTriggered: computerModel.wakeComputer(index)
                    visible: !model.online && model.wakeable
                }
                NavigableMenuItem {
                    text: qsTr("Test Network")
                    onTriggered: {
                        computerModel.testConnectionForComputer(index)
                        testConnectionDialog.open()
                    }
                }

                NavigableMenuItem {
                    text: qsTr("Rename PC")
                    onTriggered: {
                        renamePcDialog.pcIndex = index
                        renamePcDialog.originalName = model.name
                        renamePcDialog.open()
                    }
                }
                NavigableMenuItem {
                    text: qsTr("Delete PC")
                    onTriggered: {
                        deletePcDialog.pcIndex = index
                        deletePcDialog.pcName = model.name
                        deletePcDialog.open()
                    }
                }
                NavigableMenuItem {
                    text: qsTr("View Details")
                    onTriggered: {
                        showPcDetailsDialog.pcDetails = model.details
                        showPcDetailsDialog.open()
                    }
                }
            }
        }

        onClicked: {
            if (cloudUnavailable) {
                if (pcContextMenu) pcContextMenu.open()
                return
            }
            if (cloudHost && cloudHost.connect_mode === "tailscale" &&
                    ComputerManager.cloudTailscaleSetupAvailable && (!model.online || model.serverSupported)) {
                pcGrid.selectAgent(model.agentId)
                return
            }
            if (model.online) {
                if (!model.serverSupported) {
                    errorDialog.text = qsTr("The version of GeForce Experience on %1 is not supported by this build of Moonlight. You must update Moonlight to stream from %1.").arg(model.name)
                    errorDialog.helpText = ""
                    errorDialog.open()
                }
                else if (model.paired) {
                    // go to game view
                    var component = Qt.createComponent("AppView.qml")
                    var appView = component.createObject(stackView, {"computerIndex": index, "objectName": model.name})
                    stackView.push(appView)
                }
                else {
                    var pin = computerModel.generatePinString()

                    if (model.agentId !== "") {
                        // Host pc-cloud: tự relay PIN xuống pc-server, không hiện
                        // dialog PIN cho người dùng (MVP giai đoạn 1).
                        pcGrid.selectAgent(model.agentId)
                    }
                    else {
                        // Host mDNS/thêm tay (hoặc pc-cloud chưa kịp gán agentId ở
                        // lượt poll đầu) — giữ nguyên luồng pair cũ, hiện PIN.
                        computerModel.pairComputer(index, pin)
                        pairDialog.pin = pin
                        pairDialog.open()
                    }
                }
            } else if (model.agentId && !model.paired) {
                pcGrid.selectAgent(model.agentId)
            } else if (!model.online) {
                // Using open() here because it may be activated by keyboard
                pcContextMenu.open()
            }
        }

        onPressAndHold: {
            // popup() ensures the menu appears under the mouse cursor
            if (pcContextMenu.popup) {
                pcContextMenu.popup()
            }
            else {
                // Qt 5.9 doesn't have popup()
                pcContextMenu.open()
            }
        }

        MouseArea {
            anchors.fill: parent
            acceptedButtons: Qt.RightButton;
            onClicked: {
                parent.pressAndHold()
            }
        }

        Keys.onMenuPressed: {
            // We must use open() here so the menu is positioned on
            // the ItemDelegate and not where the mouse cursor is
            pcContextMenu.open()
        }

        Keys.onDeletePressed: {
            deletePcDialog.pcIndex = index
            deletePcDialog.pcName = model.name
            deletePcDialog.open()
        }
    }

    ErrorMessageDialog {
        id: errorDialog

        // Using Setup-Guide here instead of Troubleshooting because it's likely that users
        // will arrive here by forgetting to enable GameStream or not forwarding ports.
        helpUrl: "https://github.com/moonlight-stream/moonlight-docs/wiki/Setup-Guide"
    }

    NavigableMessageDialog {
        id: pairDialog
        closePolicy: Popup.CloseOnEscape

        // don't allow edits to the rest of the window while open
        property string pin : "0000"
        text:qsTr("Please enter %1 on your host PC. This dialog will close when pairing is completed.").arg(pin)+"\n\n"+
             qsTr("If your host PC is running Sunshine, navigate to the Sunshine web UI to enter the PIN.")
        standardButtons: Dialog.Cancel
        onRejected: {
            // FIXME: We should interrupt pairing here
        }
    }

    NavigableMessageDialog {
        id: deletePcDialog
        // don't allow edits to the rest of the window while open
        property int pcIndex : -1
        property string pcName : ""
        text: qsTr("Are you sure you want to remove '%1'?").arg(pcName)
        standardButtons: Dialog.Yes | Dialog.No

        onAccepted: {
            computerModel.deleteComputer(pcIndex)
        }
    }

    NavigableMessageDialog {
        id: testConnectionDialog
        closePolicy: Popup.CloseOnEscape
        standardButtons: Dialog.Ok

        onAboutToShow: {
            testConnectionDialog.text = qsTr("Moonlight is testing your network connection to determine if any required ports are blocked.") + "\n\n" + qsTr("This may take a few seconds…")
            showSpinner = true
        }

        function connectionTestComplete(result, blockedPorts)
        {
            if (result === -1) {
                text = qsTr("The network test could not be performed because none of Moonlight's connection testing servers were reachable from this PC. Check your Internet connection or try again later.")
                imageSrc = "qrc:/res/baseline-warning-24px.svg"
            }
            else if (result === 0) {
                text = qsTr("This network does not appear to be blocking Moonlight. If you still have trouble connecting, check your PC's firewall settings.") + "\n\n" + qsTr("If you are trying to stream over the Internet, install the Moonlight Internet Hosting Tool on your gaming PC and run the included Internet Streaming Tester to check your gaming PC's Internet connection.")
                imageSrc = "qrc:/res/baseline-check_circle_outline-24px.svg"
            }
            else {
                text = qsTr("Your PC's current network connection seems to be blocking Moonlight. Streaming over the Internet may not work while connected to this network.") + "\n\n" + qsTr("The following network ports were blocked:") + "\n"
                text += blockedPorts
                imageSrc = "qrc:/res/baseline-error_outline-24px.svg"
            }

            // Stop showing the spinner and show the image instead
            showSpinner = false
        }
    }

    NavigableDialog {
        id: renamePcDialog
        property string label: qsTr("Enter the new name for this PC:")
        property string originalName
        property int pcIndex : -1;

        standardButtons: Dialog.Ok | Dialog.Cancel

        onOpened: {
            // Force keyboard focus on the textbox so keyboard navigation works
            editText.forceActiveFocus()
        }

        onClosed: {
            editText.clear()
        }

        onAccepted: {
            if (editText.text) {
                computerModel.renameComputer(pcIndex, editText.text)
            }
        }

        ColumnLayout {
            Label {
                text: renamePcDialog.label
                font.bold: true
            }

            TextField {
                id: editText
                placeholderText: renamePcDialog.originalName
                Layout.fillWidth: true
                focus: true

                Keys.onReturnPressed: {
                    renamePcDialog.accept()
                }

                Keys.onEnterPressed: {
                    renamePcDialog.accept()
                }
            }
        }
    }

    NavigableMessageDialog {
        id: showPcDetailsDialog
        property string pcDetails : "";
        text: showPcDetailsDialog.pcDetails
        imageSrc: "qrc:/res/baseline-help_outline-24px.svg"
        standardButtons: Dialog.Ok
    }

    ScrollBar.vertical: ScrollBar {}
}

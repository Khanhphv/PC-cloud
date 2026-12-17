//go:build embedtray

package main

import _ "embed"

// Workflow release build tray vào traybin/ trước rồi build agent với -tags embedtray.
//
//go:embed traybin/pc-cloud-tray.exe
var embeddedTray []byte

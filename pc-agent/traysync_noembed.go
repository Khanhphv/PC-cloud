//go:build !embedtray

package main

// Build thường (dev, test): không nhúng tray, agent không đụng tới pc-cloud-tray.exe.
var embeddedTray []byte

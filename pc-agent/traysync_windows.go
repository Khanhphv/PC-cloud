package main

import (
	"log"
	"os/exec"
	"time"
)

// updateTray chạy 1 lần khi agent khởi động (agent chạy quyền cao nhất nên ghi được Program Files).
func updateTray(dir string) {
	run := func(name string, args ...string) error {
		cmd := exec.Command(name, args...)
		hideChild(cmd)
		return cmd.Run()
	}
	changed, err := syncTray(dir, embeddedTray, trayControl{
		stop: func() error {
			_ = run("schtasks", "/End", "/TN", "pc-cloud-tray")
			return run("taskkill", "/F", "/IM", trayFile)
		},
		start: func() error { return run("schtasks", "/Run", "/TN", "pc-cloud-tray") },
		sleep: time.Sleep,
	})
	if err != nil {
		log.Printf("cập nhật tray: %v", err)
	} else if changed {
		log.Println("đã cập nhật pc-cloud-tray.exe theo bản agent")
	}
}

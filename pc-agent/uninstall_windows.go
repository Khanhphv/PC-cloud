package main

import (
	"log"
	"os"

	"golang.org/x/sys/windows/registry"
)

// registerUninstaller bỏ qua khi chạy ngoài thư mục cài (go run, install-agent.bat cũ): ở đó không có gì để gỡ.
func registerUninstaller(dir string) {
	if !isPilotInstallDir(dir) {
		return
	}
	if err := writeUninstaller(dir); err != nil {
		log.Printf("ghi bộ gỡ cài đặt: %v", err)
		return
	}
	key, _, err := registry.CreateKey(registry.LOCAL_MACHINE, uninstallKey, registry.SET_VALUE)
	if err != nil {
		log.Printf("đăng ký bộ gỡ cài đặt: %v", err)
		return
	}
	defer key.Close()
	for name, value := range uninstallValues(dir, os.Getenv("SystemRoot"), agentVersion) {
		if err := key.SetStringValue(name, value); err != nil {
			log.Printf("đăng ký bộ gỡ cài đặt (%s): %v", name, err)
			return
		}
	}
	for _, name := range []string{"NoModify", "NoRepair"} {
		_ = key.SetDWordValue(name, 1)
	}
}

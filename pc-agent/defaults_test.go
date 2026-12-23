package main

import "testing"

func TestBundledConnectionDefaults(t *testing.T) {
	if defaultServer != "wss://server.pc-gaming.cloud/ws" {
		t.Errorf("unexpected default server %q", defaultServer)
	}
}

// TestShowCredsDefaultOff: từ 2026-12-23 -show-creds mặc định tắt, vì host có thể là máy của người
// khác (ai có Discord cũng kích hoạt được PC). Bật lại mặc định là lộ mật khẩu Sunshine ra agent.log.
func TestShowCredsDefaultOff(t *testing.T) {
	if defaultShowCreds {
		t.Fatal("-show-creds phải mặc định false")
	}
}

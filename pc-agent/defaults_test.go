package main

import "testing"

func TestBundledConnectionDefaults(t *testing.T) {
	if defaultServer != "wss://server.pc-gaming.cloud/ws" {
		t.Errorf("unexpected default server %q", defaultServer)
	}
}

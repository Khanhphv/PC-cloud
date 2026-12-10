package main

import "testing"

func TestBundledConnectionDefaults(t *testing.T) {
	if defaultServer != "wss://server.pc-cloud.vsharp.net:8443/ws" {
		t.Errorf("unexpected default server %q", defaultServer)
	}
	if defaultToken == "" {
		t.Error("missing bundled agent token")
	}
}

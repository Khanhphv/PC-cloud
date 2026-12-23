package proto

import (
	"encoding/json"
	"strings"
	"testing"
)

// TestHelloCanUpdateField: proto.go ở đây là bản chép của pc-agent/pc-server (AGENTS.md § Cấu trúc).
// Field can_update từng bị thiếu ở bản này; test giữ cho 3 bản không lệch nhau nữa.
func TestHelloCanUpdateField(t *testing.T) {
	b, err := json.Marshal(Hello{CanUpdate: true, AgentVersion: "sim"})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(b), `"can_update":true`) {
		t.Fatalf("thiếu can_update: %s", b)
	}
	b, err = json.Marshal(Hello{AgentVersion: "sim"})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(b), "can_update") {
		t.Fatalf("can_update phải omitempty khi false: %s", b)
	}
}

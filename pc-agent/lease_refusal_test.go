package main

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"pc-agent/internal/hostsetup"
	"pc-agent/internal/proto"
)

// Không thực hiện được lệnh thì phải báo server, không thì khách chờ hết 120 giây mà không ai biết vì sao.
func TestLeaseFailureIsReportedToServer(t *testing.T) {
	ob := newOutbox(10)
	h := &cmdHandler{agentID: "host-1", ob: ob, mgr: hostsetup.New(hostsetup.Config{Mode: "off", Dir: t.TempDir()})}
	g := pilotGuard{Attempt: strings.Repeat("a", 32), Phase: "arming", Until: time.Now().Add(time.Minute).UnixMilli()}
	data, _ := json.Marshal(g)
	h.handle(context.Background(), proto.Command{Type: "pilot.lease", Data: data})

	env, ok := ob.Peek()
	if !ok || env.Type != "pilot.lease-error" {
		t.Fatalf("got %+v, want pilot.lease-error", env)
	}
	var got pilotRefusal
	if err := json.Unmarshal(env.Data, &got); err != nil {
		t.Fatal(err)
	}
	if got.Attempt != g.Attempt || got.Phase != g.Phase || got.Until != g.Until || got.Error == "" {
		t.Fatalf("refusal = %+v", got)
	}
	ob.Pop()
	if env, ok := ob.Peek(); ok {
		t.Fatalf("also sent %s", env.Type)
	}
}

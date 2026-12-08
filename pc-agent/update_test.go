package main

import (
	"crypto/ed25519"
	"encoding/base64"
	"strings"
	"testing"
)

func TestAgentUpdateSignatureBindsRelease(t *testing.T) {
	public, private, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	oldVersion := agentVersion
	agentVersion = "0.3.0"
	t.Cleanup(func() { agentVersion = oldVersion })

	job := updateRequest{Version: "0.3.1", URL: "https://example.com/agent.exe", SHA256: strings.Repeat("0", 64)}
	sign := func() {
		message := strings.Join([]string{"pc-cloud-release-v1", "agent", "windows-x64", job.Version, job.URL, job.SHA256, ""}, "\n")
		job.Signature = base64.StdEncoding.EncodeToString(ed25519.Sign(private, []byte(message)))
	}
	sign()
	updater := agentUpdater{key: public}
	if err := updater.check(job); err != nil {
		t.Fatal(err)
	}
	job.URL = "https://example.com/other.exe"
	if err := updater.check(job); err == nil {
		t.Fatal("accepted the modified URL")
	}
	job.Version = "0.2.9"
	sign()
	if err := updater.check(job); err == nil {
		t.Fatal("accepted a signed downgrade")
	}
}

package main

import (
	"crypto/ed25519"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestUpdatePolicyAndQueuedArtifact(t *testing.T) {
	oldDB, oldCatalog, oldKey, oldToken := db, releaseCatalog, releasePublicKey, apiToken
	t.Cleanup(func() {
		if db != nil && db != oldDB {
			_ = db.Close()
		}
		db, releaseCatalog, releasePublicKey, apiToken = oldDB, oldCatalog, oldKey, oldToken
	})
	var err error
	db, err = sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(schema + updateSchema); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("INSERT INTO agents(agent_id,version) VALUES('test','0.3.0')"); err != nil {
		t.Fatal(err)
	}

	releaseCatalog = filepath.Join(t.TempDir(), "releases.json")
	var private ed25519.PrivateKey
	releasePublicKey, private, err = ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	writeCatalog := func(component string, version string, tamper bool) {
		t.Helper()
		entry := release{Version: version, URL: "https://example.com/release.exe", SHA256: strings.Repeat("0", 64)}
		message := strings.Join([]string{"pc-cloud-release-v1", component, "windows-x64", entry.Version, entry.URL, entry.SHA256, ""}, "\n")
		entry.Signature = base64.StdEncoding.EncodeToString(ed25519.Sign(private, []byte(message)))
		if tamper {
			entry.URL = "https://example.com/untrusted.exe"
		}
		data, err := json.Marshal(map[string]release{component: entry})
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(releaseCatalog, data, 0600); err != nil {
			t.Fatal(err)
		}
	}

	apiToken = "test-token"
	mux := http.NewServeMux()
	mux.HandleFunc("PUT /policy/{component}", updateAdmin(setUpdatePolicy))
	mux.HandleFunc("POST /update/{id}", updateAdmin(queueAgentUpdate))
	mux.HandleFunc("GET /connect/{id}", versionGate(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}, true))
	call := func(method, path, version, token, body string, want int) {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("X-PC-Cloud-Version", version)
		req.Header.Set("Authorization", token)
		res := httptest.NewRecorder()
		mux.ServeHTTP(res, req)
		if res.Code != want {
			t.Fatalf("%s %s: got %d, want %d, body=%s", method, path, res.Code, want, res.Body)
		}
	}
	call("GET", "/connect/test", "", "", "", 200)
	writeCatalog("client", "0.10.0", true)
	call("PUT", "/policy/client", "", "Bearer test-token", `{"minimum":"0.10.0"}`, 400)
	writeCatalog("client", "0.10.0", false)
	call("PUT", "/policy/client", "", "", `{"minimum":"0.10.0"}`, 401)
	call("PUT", "/policy/client", "", "Bearer test-token", `{"minimum":"0.10.0"}`, 204)
	call("GET", "/connect/test", "", "", "", 426)
	call("GET", "/connect/test", "0.9.9", "", "", 426)
	call("GET", "/connect/test", "0.10.0", "", "", 200)

	writeCatalog("agent", "0.3.1", false)
	call("PUT", "/policy/agent", "", "Bearer test-token", `{"minimum":"0.3.1"}`, 204)
	call("GET", "/connect/test", "0.10.0", "", "", 503)
	var status string
	if err := db.QueryRow("SELECT status FROM agent_updates WHERE agent_id='test'").Scan(&status); err != nil || status != "queued" {
		t.Fatalf("required update was not queued: %s (%v)", status, err)
	}
	call("PUT", "/policy/agent", "", "Bearer test-token", `{"minimum":""}`, 204)
	if err := db.QueryRow("SELECT status FROM agent_updates WHERE agent_id='test'").Scan(&status); err != nil || status != "cancelled" {
		t.Fatalf("required update was not cancelled: %s (%v)", status, err)
	}
	call("PUT", "/policy/agent", "", "Bearer test-token", `{"minimum":"0.3.1"}`, 204)
	call("POST", "/update/test", "", "Bearer test-token", `{"immediate":true}`, 202)
	writeCatalog("agent", "0.3.2", false)
	var artifact string
	var immediate bool
	if err := db.QueryRow("SELECT artifact,immediate FROM agent_updates WHERE agent_id='test'").Scan(&artifact, &immediate); err != nil {
		t.Fatal(err)
	}
	var queued release
	if err := json.Unmarshal([]byte(artifact), &queued); err != nil || queued.Version != "0.3.1" || !immediate {
		t.Fatalf("offline job lost its original release: %s (%v)", artifact, err)
	}
	call("PUT", "/policy/agent", "", "Bearer test-token", `{"minimum":""}`, 204)
	call("GET", "/connect/test", "0.10.0", "", "", 200)
}

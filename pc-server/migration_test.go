package main

import (
	"database/sql"
	"path/filepath"
	"testing"
)

func TestPairingMigration(t *testing.T) {
	dir := t.TempDir()
	open := func(name string) *sql.DB {
		t.Helper()
		db, err := sql.Open("sqlite", filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { db.Close() })
		return db
	}
	legacy := open("legacy.db")
	if _, err := legacy.Exec(schema + `
ALTER TABLE agents ADD COLUMN connect_addr TEXT;
INSERT INTO agents(agent_id, hostname, connect_addr) VALUES ('a','host','10.1.2.3');
INSERT INTO metrics(agent_id, ts) VALUES ('a',123);
INSERT INTO network_tests(agent_id, ts) VALUES ('a',456);`); err != nil {
		t.Fatal(err)
	}
	if _, err := legacy.Exec("VACUUM INTO ?", filepath.Join(dir, "copy.db")); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		db := open("copy.db")
		if err := migratePairing(db); err != nil {
			t.Fatal(err)
		}
		if i == 0 {
			_, err := db.Exec(`INSERT INTO clients VALUES ('c','client',x'01',1,1,NULL);
INSERT INTO client_host_access VALUES ('c','a',1,NULL);
INSERT INTO pair_attempts VALUES ('p','c','a',1,1,'pending',NULL,NULL);`)
			if err != nil {
				t.Fatal(err)
			}
		}
		for _, query := range []string{
			"SELECT user_version=2 FROM pragma_user_version",
			"SELECT count(*) FROM agents WHERE agent_id='a' AND hostname='host' AND connect_addr='10.1.2.3'",
			"SELECT count(*) FROM metrics WHERE agent_id='a' AND ts=123",
			"SELECT count(*) FROM network_tests WHERE agent_id='a' AND ts=456",
			"SELECT count(*) FROM clients JOIN client_host_access USING(client_id) JOIN pair_attempts USING(client_id,agent_id) WHERE attempt_id='p'",
		} {
			var n int
			if err := db.QueryRow(query).Scan(&n); err != nil || n != 1 {
				t.Fatalf("%s: got %d, err %v", query, n, err)
			}
		}
		db.Close()
	}
}

func TestPairingMigrationRollback(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec("CREATE TABLE client_host_access (id INTEGER)"); err != nil {
		t.Fatal(err)
	}
	if err := migratePairing(db); err == nil {
		t.Fatal("expected table conflict")
	}
	var count int
	if err := db.QueryRow("SELECT count(*) FROM sqlite_schema WHERE name='clients'").Scan(&count); err != nil || count != 0 {
		t.Fatalf("partial migration: count=%d err=%v", count, err)
	}
}

package main

import (
	"database/sql"
	"fmt"
)

func migratePairing(database *sql.DB) error {
	tx, err := database.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	var version int
	if err := tx.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	switch version {
	case 0:
		if _, err := tx.Exec(pairingSchemaV1); err != nil {
			return err
		}
		fallthrough
	case 1:
		if _, err := tx.Exec("ALTER TABLE pair_attempts ADD COLUMN moonlight_result TEXT; PRAGMA user_version=2"); err != nil {
			return err
		}
	case 2:
	default:
		return fmt.Errorf("unsupported SQLite schema version %d", version)
	}
	return tx.Commit()
}

const pairingSchemaV1 = `
CREATE TABLE clients (
  client_id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  token_hash BLOB UNIQUE NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE TABLE client_host_access (
  client_id TEXT NOT NULL REFERENCES clients(client_id),
  agent_id TEXT NOT NULL REFERENCES agents(agent_id),
  granted_at INTEGER NOT NULL,
  revoked_at INTEGER,
  PRIMARY KEY (client_id, agent_id)
);
CREATE TABLE pair_attempts (
  attempt_id TEXT PRIMARY KEY NOT NULL,
  client_id TEXT NOT NULL REFERENCES clients(client_id),
  agent_id TEXT NOT NULL REFERENCES agents(agent_id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  status TEXT NOT NULL,
  error_code TEXT
);
PRAGMA user_version = 1;
`

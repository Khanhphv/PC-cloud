export const schema = `
CREATE TABLE IF NOT EXISTS agents (
  agent_id   TEXT PRIMARY KEY,
  hostname   TEXT,
  version    TEXT,
  cpu_model  TEXT,
  ram_mb     INTEGER,
  gpu_name   TEXT,
  gpu_vendor TEXT,
  gpu_encoder TEXT,
  hello_json TEXT,
  remote_addr TEXT,
  first_seen INTEGER,
  last_seen  INTEGER,
  host_json TEXT,
  connect_mode TEXT,
  connect_addr TEXT,
  connect_checked INTEGER,
  connect_detail TEXT
);
CREATE TABLE IF NOT EXISTS metrics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT, ts INTEGER, recv_at INTEGER,
  cpu_pct REAL, ram_pct REAL,
  gpu_util REAL, gpu_temp REAL, vram_used_mb INTEGER, enc_sessions INTEGER,
  idle_sec INTEGER,
  net_rx_kbps REAL, net_tx_kbps REAL,
  rtt_avg_ms REAL, rtt_max_ms REAL, jitter_ms REAL, ping_loss_pct REAL,
  raw TEXT
);
CREATE INDEX IF NOT EXISTS idx_metrics_agent_ts ON metrics(agent_id, ts);
CREATE TABLE IF NOT EXISTS network_tests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT, ts INTEGER, trigger TEXT,
  public_ip TEXT, isp TEXT, nat_mapping TEXT, port_preserved INTEGER,
  down_mbps REAL, up_mbps REAL, ping_ms REAL, jitter_ms REAL,
  stun_error TEXT, speedtest_error TEXT,
  raw TEXT
);
CREATE INDEX IF NOT EXISTS idx_net_agent_ts ON network_tests(agent_id, ts);
CREATE TABLE IF NOT EXISTS device_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT,      -- 'agent' (pc-agent, qua WebSocket) | 'client' (pc-client, qua HTTP)
  device_id TEXT,   -- agent_id hoặc client_id
  ts INTEGER, recv_at INTEGER,
  line TEXT
);
CREATE INDEX IF NOT EXISTS idx_device_logs_lookup ON device_logs(source, device_id, id);
CREATE TABLE IF NOT EXISTS agent_updates (
  agent_id TEXT PRIMARY KEY, id INTEGER NOT NULL, version TEXT NOT NULL,
  artifact TEXT NOT NULL, immediate INTEGER NOT NULL, required INTEGER NOT NULL,
  status TEXT NOT NULL, detail TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS update_policy (
  component TEXT PRIMARY KEY, minimum TEXT NOT NULL
);
`;

export const pairingSchemaV1 = `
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
`;

import { Injectable } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';
import { Database } from '../database';
import { pairingSchemaV1 } from '../schema';
import { Settings } from '../settings';
import type { HostDirectoryStore, HostRecord } from './host-directory.use-case';
import type { PairAttempts } from './pair-host.use-case';
import type { ClientDeviceStore } from './client-device.use-case';
import type { HostAccessStore } from './issue-headscale-key.use-case';
import type { HostConnection, HostStatusStore } from './update-host-status.use-case';

@Injectable()
export class HostsSqlite implements ClientDeviceStore, HostAccessStore, HostStatusStore, HostDirectoryStore, PairAttempts {
  private readonly db: DatabaseSync;

  constructor(database: Database, private readonly settings: Settings) {
    this.db = database.connection;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const version = this.db.prepare('PRAGMA user_version').get()?.user_version;
      if (version === 0) this.db.exec(pairingSchemaV1);
      if (version === 0 || version === 1) {
        this.db.exec('ALTER TABLE pair_attempts ADD COLUMN moonlight_result TEXT; PRAGMA user_version=2');
      } else if (version !== 2) {
        throw new Error('Unsupported SQLite schema version ' + version);
      }
      // clients.app_version: bản app ở lần mở gần nhất; NULL là chưa mở lại từ khi có cột này. Không tăng
      // user_version: bản server trước gặp số lạ là không khởi động được, mất đường quay lại.
      const columns = this.db.prepare('PRAGMA table_info(clients)').all();
      if (!columns.some((column) => column.name === 'app_version')) this.db.exec('ALTER TABLE clients ADD COLUMN app_version TEXT');
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_clients_seen ON clients(last_seen)');
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  enroll(id: string, name: string, tokenHash: Buffer, version: string): boolean {
    const { changes } = this.db.prepare(`
      INSERT INTO clients(client_id,name,token_hash,created_at,last_seen,app_version)
      VALUES(?,?,?,unixepoch(),unixepoch(),?)
      ON CONFLICT(client_id) DO UPDATE SET last_seen=excluded.last_seen,app_version=excluded.app_version
      WHERE clients.token_hash=excluded.token_hash AND clients.revoked_at IS NULL
      ON CONFLICT(token_hash) DO NOTHING
    `).run(id, name, tokenHash, version);
    return changes === 1;
  }

  deviceId(tokenHash: Buffer): string | undefined {
    const row = this.db.prepare(
      'SELECT client_id FROM clients WHERE token_hash=? AND revoked_at IS NULL',
    ).get(tokenHash);
    return row?.client_id as string | undefined;
  }

  private readonly grants = `
    FROM clients c CROSS JOIN agents a
    WHERE c.client_id=? AND c.revoked_at IS NULL AND (
      ? OR EXISTS (
        SELECT 1 FROM client_host_access g
        WHERE g.client_id=c.client_id AND g.agent_id=a.agent_id AND g.revoked_at IS NULL
      )
    )
  `;

  hostMode(clientId: string, agentId: string): string | undefined {
    return this.db.prepare("SELECT coalesce(a.connect_mode,'') AS mode" + this.grants + ' AND a.agent_id=?')
      .get(clientId, Number(this.settings.autoGrantHosts), agentId)?.mode as string | undefined;
  }

  grantedHosts(clientId: string): HostRecord[] {
    return this.db.prepare(`
      SELECT a.agent_id, coalesce(a.hostname,'') AS hostname, coalesce(a.connect_addr,'') AS address,
        coalesce(a.connect_mode,'') AS connect_mode,
        coalesce(nullif(json_extract(a.host_json,'$.sunshine.port'),0),47989) AS port
    ` + this.grants + ' ORDER BY a.agent_id').all(clientId, Number(this.settings.autoGrantHosts)) as unknown as HostRecord[];
  }

  currentAddress(agent: string, address: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM agents WHERE agent_id=? AND connect_addr=? AND connect_mode IN ('public','tailscale')")
      .get(agent, address);
  }

  reserve(client: string, agent: string, attempt: string): number {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const previous = this.db.prepare('SELECT client_id,agent_id,status FROM pair_attempts WHERE attempt_id=?').get(attempt);
      let status: number;
      if (previous) {
        const own = previous.client_id === client && previous.agent_id === agent;
        status = own && previous.status === 'accepted' ? 204 : own && previous.status === 'relaying' ? 202 : 409;
      } else {
        const limits = this.db.prepare(`
          SELECT EXISTS(SELECT 1 FROM pair_attempts WHERE agent_id=? AND created_at>=unixepoch()-60
            AND status IN ('relaying','unknown','accepted') AND moonlight_result IS NULL) AS busy,
          (SELECT count(*) FROM pair_attempts WHERE client_id=? AND created_at>=unixepoch()-60)>=5 AS limited
        `).get(agent, client);
        if (limits?.busy) status = 409;
        else if (limits?.limited) status = 429;
        else {
          // PC pilot đã có chủ chỉ ghép nối qua /api/v1/pilot/pair (có hạn ngắt tại host).
          const result = this.db.prepare(`
            INSERT INTO pair_attempts(attempt_id,client_id,agent_id,created_at,updated_at,status)
            SELECT ?,c.client_id,a.agent_id,unixepoch(),unixepoch(),'relaying'
          ` + this.grants + ` AND a.agent_id=?
            AND NOT EXISTS(SELECT 1 FROM pilot_pcs p WHERE p.agent=a.agent_id AND p.owner IS NOT NULL)`).run(attempt, client, Number(this.settings.autoGrantHosts), agent);
          status = result.changes === 1 ? 200 : 403;
        }
      }
      this.db.exec('COMMIT');
      return status;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  finish(attempt: string, accepted: boolean) {
    this.db.prepare("UPDATE pair_attempts SET status=?,error_code=?,updated_at=unixepoch() WHERE attempt_id=? AND status='relaying'")
      .run(accepted ? 'accepted' : 'unknown', accepted ? null : 'relay_incomplete', attempt);
  }

  recordMoonlightResult(client: string, attempt: string, result: string): boolean {
    return this.db.prepare(`
      UPDATE pair_attempts SET moonlight_result=?,updated_at=unixepoch() WHERE client_id=?
        AND attempt_id=? AND (moonlight_result IS NULL OR moonlight_result=?)
    `).run(result, client, attempt, result).changes === 1;
  }

  minimumClientVersion(): string | undefined {
    const row = this.db.prepare("SELECT minimum FROM update_policy WHERE component='client'").get();
    return row?.minimum as string | undefined;
  }

  latestStunAddress(agentId: string): string {
    const row = this.db.prepare(`
      SELECT public_ip FROM network_tests
      WHERE agent_id=? AND public_ip<>''
      ORDER BY ts DESC, id DESC LIMIT 1
    `).get(agentId);
    return String(row?.public_ip ?? '');
  }

  saveStatus(agentId: string, status: object, checked: number, connection: HostConnection) {
    this.db.prepare(`
      UPDATE agents SET host_json=?, last_seen=?, connect_mode=?, connect_addr=?,
        connect_checked=?, connect_detail=? WHERE agent_id=?
    `).run(JSON.stringify(status), checked, connection.mode, connection.address, checked,
      JSON.stringify(connection.detail), agentId);
  }
}

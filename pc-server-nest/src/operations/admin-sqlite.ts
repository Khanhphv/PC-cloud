import { Injectable } from '@nestjs/common';
import { Database } from '../database';

@Injectable()
export class AdminSqlite {
  constructor(private readonly db: Database) {}

  grant(client: string, agent: string) {
    this.db.connection.prepare(`
      INSERT INTO client_host_access(client_id,agent_id,granted_at)
      SELECT client_id,agent_id,unixepoch() FROM clients,agents
      WHERE client_id=? AND agent_id=? AND clients.revoked_at IS NULL
      ON CONFLICT(client_id,agent_id) DO UPDATE SET granted_at=excluded.granted_at,revoked_at=NULL
      WHERE client_host_access.revoked_at IS NOT NULL
    `).run(client, agent);
  }

  revoke(client: string, agent: string) {
    this.db.connection.prepare(`
      UPDATE client_host_access SET revoked_at=unixepoch()
      WHERE client_id=? AND agent_id=? AND revoked_at IS NULL
    `).run(client, agent);
  }

  clients() {
    return this.db.connection.prepare('SELECT client_id,name,revoked_at FROM clients ORDER BY name,client_id').all();
  }

  grants() {
    return this.db.connection.prepare('SELECT client_id,agent_id FROM client_host_access WHERE revoked_at IS NULL').all();
  }

  attempts() {
    return this.db.connection.prepare(`
      SELECT p.client_id,coalesce(c.name,'') AS name,p.agent_id,coalesce(a.hostname,'') AS hostname,
        p.created_at,p.status,coalesce(p.moonlight_result,'') AS result
      FROM pair_attempts p LEFT JOIN clients c ON c.client_id=p.client_id
        LEFT JOIN agents a ON a.agent_id=p.agent_id
      ORDER BY p.created_at DESC,p.attempt_id DESC LIMIT 100
    `).all();
  }

  logSources() {
    return this.db.connection.prepare(`
      SELECT source,device_id,count(*) AS lines,max(recv_at) AS last_seen
      FROM device_logs GROUP BY source,device_id ORDER BY last_seen DESC
    `).all();
  }

  deviceLogs(source: string, id: string) {
    return this.db.connection.prepare('SELECT line FROM device_logs WHERE source=? AND device_id=? ORDER BY id DESC LIMIT 5000')
      .all(source, id);
  }
}

import { Injectable } from '@nestjs/common';
import { Database } from '../database';
import type { Component, Release } from './release-catalog';

interface UpdateJob {
  id: number;
  status: string;
  version: string;
  artifact: string;
  immediate: number;
}

export const appDays = 30;
export const appLimit = 500;

@Injectable()
export class UpdatesSqlite {
  constructor(private readonly db: Database) {}

  policy(component: Component, minimum: string, agents: string[], release?: Release) {
    const db = this.db.connection;
    db.exec('BEGIN IMMEDIATE');
    try {
      if (component === 'agent') {
        db.prepare(`UPDATE agent_updates SET status='cancelled',detail=''
          WHERE required=1 AND status IN ('queued','waiting')
          AND coalesce((SELECT minimum FROM update_policy WHERE component='agent'),'')<>?`).run(minimum);
      }
      db.prepare(`INSERT INTO update_policy(component,minimum) VALUES(?,?)
        ON CONFLICT(component) DO UPDATE SET minimum=excluded.minimum`).run(component, minimum);
      if (release) for (const agent of agents) this.required(agent, minimum, release);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  versions() {
    return this.db.connection.prepare("SELECT agent_id, coalesce(version,'') AS version FROM agents").all();
  }

  version(id: string): string | undefined {
    return this.db.connection.prepare("SELECT coalesce(version,'') AS version FROM agents WHERE agent_id=?")
      .get(id)?.version as string | undefined;
  }

  required(id: string, minimum: string, release: Release) {
    this.db.connection.prepare(`
      INSERT INTO agent_updates(agent_id,id,version,artifact,immediate,required,status)
      SELECT ?,1,?,?,0,1,'queued' FROM update_policy WHERE component='agent' AND minimum=?
      ON CONFLICT(agent_id) DO UPDATE SET id=id+1,version=excluded.version,artifact=excluded.artifact,
        immediate=0,required=1,status='queued',detail=''
      WHERE (agent_updates.version<>excluded.version OR agent_updates.status='cancelled')
        AND agent_updates.status<>'installing'
        AND (agent_updates.required=1 OR agent_updates.status IN ('cancelled','failed','installed'))
    `).run(id, release.version, JSON.stringify(release), minimum);
  }

  queue(id: string, release: Release, immediate: boolean): boolean {
    return this.db.connection.prepare(`
      INSERT INTO agent_updates(agent_id,id,version,artifact,immediate,required,status)
      VALUES(?,1,?,?,?,0,'queued') ON CONFLICT(agent_id) DO UPDATE SET
        id=id+1,version=excluded.version,artifact=excluded.artifact,immediate=excluded.immediate,
        required=0,status='queued',detail=''
      WHERE agent_updates.status<>'installing'
    `).run(id, release.version, JSON.stringify(release), Number(immediate)).changes === 1;
  }

  job(id: string): UpdateJob | undefined {
    return this.db.connection.prepare('SELECT id,status,version,artifact,immediate FROM agent_updates WHERE agent_id=?')
      .get(id) as unknown as UpdateJob | undefined;
  }

  installed(id: string, job: number) {
    this.db.connection.prepare(`
      UPDATE agent_updates SET status='installed',detail='' WHERE agent_id=? AND id=?
        AND status NOT IN ('failed','cancelled')
    `).run(id, job);
  }

  status(agent: string, job: number, status: string, detail: string): boolean {
    return this.db.connection.prepare(`
      UPDATE agent_updates SET status=?,detail=? WHERE agent_id=? AND id=?
        AND (status IN ('queued','waiting','installing') OR (status='installed' AND ?='failed'))
    `).run(status, detail, agent, job, status).changes === 1;
  }

  list() {
    return this.db.connection.prepare(`
      SELECT a.agent_id AS id,coalesce(a.hostname,'') AS hostname,coalesce(a.version,'') AS version,
        coalesce(json_extract(a.hello_json,'$.can_update'),0) AS can_update,coalesce(u.version,'') AS target,
        coalesce(u.status,'') AS status,coalesce(u.detail,'') AS detail
      FROM agents a LEFT JOIN agent_updates u ON a.agent_id=u.agent_id ORDER BY a.hostname
    `).all();
  }

  // Thiết bị đã mở app trong appDays ngày qua, mới dùng nhất trước. Ai cũng đăng ký thiết bị được và trang
  // tải lại 10 giây/lần, nên có trần; more: còn máy chưa trả về. version null: chưa mở lại từ khi server
  // biết ghi phiên bản.
  apps() {
    const rows = this.db.connection.prepare(`SELECT client_id AS id,name,app_version AS version,last_seen FROM clients
      WHERE revoked_at IS NULL AND last_seen>=unixepoch()-?*86400 ORDER BY last_seen DESC LIMIT ?`).all(appDays, appLimit + 1);
    return { items: rows.slice(0, appLimit), more: rows.length > appLimit };
  }
}

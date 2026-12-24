import { Injectable } from '@nestjs/common';
import { DatabaseSync } from 'node:sqlite';
import { encoderSessions } from './billing/encoder-signal';
import { Database } from './database';

type Fields = Record<string, unknown>;

function object(value: unknown): Fields {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Expected an object');
  }
  return value as Fields;
}

function string(value: unknown): string {
  if (value == null) return '';
  if (typeof value !== 'string') throw new Error('Expected a string');
  return value;
}

function number(value: unknown): number {
  if (value == null) return 0;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error('Expected a finite number');
  }
  return value;
}

export function formatTimestamp(value: number): string {
  return value ? new Date(value * 1000).toISOString().slice(0, 19).replace('T', ' ') : '';
}

@Injectable()
export class Telemetry {
  private readonly db: DatabaseSync;
  // PC có đồng hồ chạy nhanh, đo ở hello: gửi ngay khi kết nối nên không lẫn với số liệu cũ gửi bù.
  private readonly fastClocks = new Set<string>();
  private readonly decoder = new TextDecoder('utf-8', { ignoreBOM: true });

  constructor(database: Database) {
    this.db = database.connection;
  }

  receive(agentId: string, message: unknown, remote: string) {
    const envelope = object(message);
    const now = Math.floor(Date.now() / 1000);

    switch (envelope.type) {
      case 'hello':
        if (number(envelope.ts) - now > 60) this.fastClocks.add(agentId);
        else this.fastClocks.delete(agentId);
        this.saveHello(agentId, object(envelope.data), remote, now);
        break;
      case 'metrics':
      case 'network': {
        const data = object(envelope.data);
        const measured = number(envelope.ts);
        if (!Number.isSafeInteger(measured)) throw new Error('Expected Unix seconds');
        // Đồng hồ PC chạy nhanh: không để số liệu "tương lai" luôn đứng đầu khi lấy bản mới nhất.
        const ts = Math.min(measured, now);

        if (envelope.type === 'metrics') {
          this.saveMetrics(agentId, data, ts, now, measured - now <= 60 && !this.fastClocks.has(agentId));
        } else {
          this.saveNetwork(agentId, data, ts);
        }
        this.touch(agentId, now);
        break;
      }
      case 'agent.log':
        this.saveLogs('agent', agentId, object(envelope.data).lines);
        break;
    }
  }

  touch(agentId: string, now = Math.floor(Date.now() / 1000)) {
    this.db.prepare('UPDATE agents SET last_seen=? WHERE agent_id=?').run(now, agentId);
  }

  listAgents() {
    const rows = this.db.prepare(`
      SELECT agent_id, hostname, version, cpu_model AS cpu, ram_mb, gpu_name AS gpu,
        gpu_vendor, gpu_encoder AS encoder, remote_addr, first_seen, last_seen,
        COALESCE((SELECT public_ip||' | '||isp||' | nat='||nat_mapping||' | up='||up_mbps||'Mbps'
          FROM network_tests WHERE agent_id=a.agent_id ORDER BY ts DESC LIMIT 1), '') AS last_network,
        COALESCE(json_extract(host_json,'$.stage'),'') AS host_stage,
        COALESCE(connect_mode,'') AS connect_mode, COALESCE(connect_addr,'') AS connect_addr
      FROM agents a ORDER BY last_seen DESC
    `).all();

    return rows.map((row) => ({
      agent_id: String(row.agent_id),
      hostname: row.hostname,
      version: row.version,
      cpu: row.cpu,
      ram_mb: row.ram_mb,
      gpu: row.gpu,
      gpu_vendor: row.gpu_vendor,
      encoder: row.encoder,
      remote_addr: row.remote_addr,
      last_network: row.last_network,
      host_stage: row.host_stage,
      connect_mode: row.connect_mode,
      connect_addr: row.connect_addr,
      first_seen: formatTimestamp(Number(row.first_seen)),
      last_seen: formatTimestamp(Number(row.last_seen)),
    }));
  }

  private saveHello(agentId: string, data: Fields, remote: string, now: number) {
    const machine = object(data.machine ?? {});
    let gpu: Fields = {};
    if (Array.isArray(data.gpus)) {
      for (const value of data.gpus) {
        const candidate = object(value);
        if (candidate.vendor === 'NVIDIA' || candidate.vendor === 'AMD' || !gpu.name) {
          gpu = candidate;
          if (gpu.vendor === 'NVIDIA') break;
        }
      }
    }

    this.db.prepare(`
      INSERT INTO agents(agent_id,hostname,version,cpu_model,ram_mb,gpu_name,gpu_vendor,
        gpu_encoder,hello_json,remote_addr,first_seen,last_seen)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(agent_id) DO UPDATE SET hostname=excluded.hostname, version=excluded.version,
        cpu_model=excluded.cpu_model, ram_mb=excluded.ram_mb, gpu_name=excluded.gpu_name,
        gpu_vendor=excluded.gpu_vendor, gpu_encoder=excluded.gpu_encoder,
        hello_json=excluded.hello_json, remote_addr=excluded.remote_addr, last_seen=excluded.last_seen
    `).run(agentId, string(machine.hostname), string(data.agent_version), string(machine.cpu_model),
      number(machine.ram_total_mb), string(gpu.name), string(gpu.vendor), string(gpu.encoder),
      JSON.stringify(data), remote, now, now);
  }

  // clockOk: giờ PC không chạy nhanh. Mẫu của PC đó bị ghi muộn hơn thật, nên không được làm bằng chứng
  // khách còn chơi: số liệu cũ gửi bù sẽ tính oan. PC lệch giờ vì thế không cho thuê trả tiền được.
  private saveMetrics(agentId: string, data: Fields, ts: number, now: number, clockOk: boolean) {
    const gpu = Array.isArray(data.gpus) && data.gpus.length ? object(data.gpus[0]) : {};
    this.db.prepare(`
      INSERT INTO metrics(agent_id,ts,recv_at,cpu_pct,ram_pct,gpu_util,gpu_temp,vram_used_mb,
        enc_sessions,idle_sec,net_rx_kbps,net_tx_kbps,rtt_avg_ms,rtt_max_ms,jitter_ms,ping_loss_pct,raw,encoding)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(agentId, ts, now, number(data.cpu_pct), number(data.ram_pct), number(gpu.util_pct),
      number(gpu.temp_c), number(gpu.vram_used_mb), number(gpu.enc_sessions), data.idle_sec === undefined ? -1 : number(data.idle_sec), // thiếu là không đo được, không phải 0
      number(data.net_rx_kbps), number(data.net_tx_kbps), number(data.rtt_avg_ms),
      number(data.rtt_max_ms), number(data.jitter_ms), number(data.ping_loss_pct), JSON.stringify(data), clockOk ? encoderSessions(data.gpus) : null);
  }

  private saveNetwork(agentId: string, data: Fields, ts: number) {
    this.db.prepare(`
      INSERT INTO network_tests(agent_id,ts,trigger,public_ip,isp,nat_mapping,port_preserved,
        down_mbps,up_mbps,ping_ms,jitter_ms,stun_error,speedtest_error,raw)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(agentId, ts, string(data.trigger), string(data.public_ip), string(data.isp),
      string(data.nat_mapping), data.port_preserved === true ? 1 : 0, number(data.down_mbps),
      number(data.up_mbps), number(data.ping_ms), number(data.jitter_ms), string(data.stun_error),
      string(data.speedtest_error), JSON.stringify(data));
  }

  saveLogs(source: 'agent' | 'client', device: string, entries: unknown) {
    const lines = entries ?? [];
    const now = Math.floor(Date.now() / 1000);
    if (!Array.isArray(lines) || lines.length > 500 || lines.some((line) => typeof line !== 'string')) {
      throw new Error('Expected at most 500 log lines');
    }
    if (lines.length === 0) return;

    const insert = this.db.prepare(
      "INSERT INTO device_logs(source,device_id,ts,recv_at,line) VALUES(?,?,?,?,?)",
    );
    this.db.exec('BEGIN');
    try {
      for (const line of lines) {
        const bytes = Buffer.from(line);
        const decoded = this.decoder.decode(bytes.subarray(0, 4096), { stream: true });
        this.decoder.decode(); // Discard a partial character at the byte limit.
        insert.run(source, device, now, now, decoded);
      }
      this.db.prepare(`
        DELETE FROM device_logs WHERE source=? AND device_id=? AND id < (
          SELECT id FROM device_logs WHERE source=? AND device_id=?
          ORDER BY id DESC LIMIT 1 OFFSET 4999
        )
      `).run(source, device, source, device);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
}

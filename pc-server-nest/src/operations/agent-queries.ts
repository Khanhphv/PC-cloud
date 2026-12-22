import { Injectable } from '@nestjs/common';
import { Database } from '../database';
import { Settings } from '../settings';
import { formatTimestamp } from '../telemetry';

// Đi từ bảng agents (ít dòng) rồi tra metrics theo index (agent_id, ts), nên chỉ đọc đúng số ngày cần;
// CROSS JOIN để SQLite không tự đổi thứ tự thành quét cả bảng metrics.
export function idleSQL(oneAgent: boolean): string {
  return `SELECT m.agent_id,CAST(strftime('%H',m.ts,'unixepoch',?) AS INTEGER) AS hour,
      round(avg(CASE WHEN m.idle_sec>=? THEN 100.0 ELSE 0 END),1) AS idle_pct,
      round(avg(m.cpu_pct),1) AS avg_cpu,round(avg(m.gpu_util),1) AS avg_gpu,
      round(avg(m.net_tx_kbps)/1000,2) AS avg_up_mbps_used,count(*) AS samples
    FROM agents a CROSS JOIN metrics m ON m.agent_id=a.agent_id AND m.ts>=unixepoch()-?
    WHERE m.idle_sec>=0${oneAgent ? ' AND a.agent_id=?' : ''} GROUP BY m.agent_id,hour ORDER BY m.agent_id,hour`;
}

@Injectable()
export class AgentQueries {
  private readonly timezone: string;

  constructor(private readonly db: Database, settings: Settings) {
    const offset = settings.options.timezone ?? 7;
    this.timezone = (offset < 0 ? '' : '+') + offset + ' hours';
  }

  agent(id: string) {
    const row = this.db.connection.prepare('SELECT hello_json FROM agents WHERE agent_id=?').get(id);
    return row ? JSON.parse(String(row.hello_json ?? 'null')) : undefined;
  }

  metrics(id: string, hours: number) {
    return this.db.connection.prepare(`
      SELECT datetime(ts,'unixepoch',?) AS time,cpu_pct,ram_pct,gpu_util,gpu_temp,vram_used_mb,
        enc_sessions,idle_sec,net_rx_kbps,net_tx_kbps,rtt_avg_ms,rtt_max_ms,jitter_ms,ping_loss_pct
      FROM metrics WHERE agent_id=? AND ts>=unixepoch()-? ORDER BY ts
    `).all(this.timezone, id, hours * 3600);
  }

  network(id: string, limit: number) {
    return this.db.connection.prepare(`
      SELECT datetime(ts,'unixepoch',?) AS time,trigger,public_ip,isp,nat_mapping,port_preserved,
        down_mbps,up_mbps,ping_ms,jitter_ms,stun_error,speedtest_error
      FROM network_tests WHERE agent_id=? ORDER BY ts DESC LIMIT ?
    `).all(this.timezone, id, limit);
  }

  hosts() {
    return this.db.connection.prepare("SELECT agent_id,coalesce(hostname,'') AS hostname FROM agents").all();
  }

  connect(id: string) {
    const row = this.db.connection.prepare(`
      SELECT host_json,connect_mode,connect_addr,connect_checked,connect_detail FROM agents WHERE agent_id=?
    `).get(id);
    if (!row) return;
    const host = JSON.parse(String(row.host_json ?? '{}'));
    const mode = String(row.connect_mode ?? '');
    const address = String(row.connect_addr ?? '');
    const firewall = host.firewall ?? {};
    const hints: Record<string, string> = {
      public: 'Trong Moonlight: Add PC và nhập địa chỉ kết nối.',
      tailscale: 'Thiết bị của khách cần vào cùng tailnet rồi nhập địa chỉ trong Moonlight.',
      none: 'Chưa có đường vào từ Internet.',
    };
    const warning = firewall.checked && !firewall.open ? 'Windows Firewall trên máy host đang chặn Sunshine. ' : '';
    return {
      mode, address,
      port: host.sunshine?.port || 47989,
      private: {
        mode, address, lan_addresses: host.lan_ips ?? null, tailscale_ip: host.tailscale?.ip ?? '',
        stage: host.stage ?? '', error: host.error ?? '', sunshine: host.sunshine ?? {}, firewall,
        checked_at: formatTimestamp(Number(row.connect_checked)), detail: JSON.parse(String(row.connect_detail || '{}')),
        hint: warning + (hints[mode] ?? ''),
      },
    };
  }

  idle(id: string, idleMinutes: number, days: number) {
    return this.db.connection.prepare(idleSQL(!!id))
      .all(this.timezone, idleMinutes * 60, days * 86400, ...(id ? [id] : []));
  }

  networks() {
    return this.db.connection.prepare(`
      SELECT public_ip,isp,count(DISTINCT agent_id) AS machines,group_concat(DISTINCT nat_mapping) AS nat_types,
        round(avg(nullif(down_mbps,0)),1) AS avg_down,round(min(nullif(up_mbps,0)),1) AS min_up,
        round(avg(nullif(up_mbps,0)),1) AS avg_up,round(avg(nullif(ping_ms,0)),1) AS avg_ping,count(*) AS tests
      FROM network_tests WHERE public_ip<>'' GROUP BY public_ip,isp ORDER BY machines DESC
    `).all();
  }
}

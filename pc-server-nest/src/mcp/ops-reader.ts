import { Injectable } from '@nestjs/common';
import { AgentSocket } from '../agent-socket';
import { BankTransactions } from '../billing/bank-transactions';
import { FeeRates } from '../billing/fee-rates';
import { PaymentsController } from '../billing/payments.controller';
import { SepayReconcile } from '../billing/sepay-reconcile';
import { AdminSqlite } from '../operations/admin-sqlite';
import { AgentQueries } from '../operations/agent-queries';
import { CrashReports } from '../operations/crash-reports';
import { RecentLogs } from '../operations/recent-logs';
import { AttemptEvents } from '../pilot/attempt-events';
import { PcView, PilotHosts } from '../pilot/pilot-hosts';
import { PilotSessions } from '../pilot/pilot-sessions';
import { Settings } from '../settings';
import { Telemetry } from '../telemetry';

// Lỗi do người gọi (sai mã máy...): nội dung an toàn để trả nguyên cho AI.
export class OpsError extends Error {}

export const logSources = ['server', 'agent', 'client'] as const;
export const pcStates = ['offline', 'renting', 'needs_action', 'closed', 'ready', 'not_activated'] as const;
export const crashReportLimit = 5;
// Phiên hết hạn bấy lâu mà host vẫn chưa báo dọn xong thì coi là kẹt.
const stuckCleanupMs = 5 * 60_000;
// Logger của phần tiền (src/billing): không đưa qua /mcp.
const moneyLoggers = new Set([BankTransactions.name, SepayReconcile.name, PaymentsController.name, FeeRates.name]);

type Row = Record<string, unknown>;

// Mọi thứ AI của quản trị xem được. Lớp này CHỈ có hàm đọc: đây là chỗ bảo đảm /mcp không ra lệnh cho máy, không ghi DB
// và không đụng tới tiền. Không thêm hàm ghi hay dữ liệu tài chính vào đây (docs/design-decisions.md).
@Injectable()
export class OpsReader {
  constructor(
    private readonly hosts: PilotHosts,
    private readonly sessionStore: PilotSessions,
    private readonly events: AttemptEvents,
    private readonly telemetry: Telemetry,
    private readonly queries: AgentQueries,
    private readonly admin: AdminSqlite,
    private readonly crashStore: CrashReports,
    private readonly logs: RecentLogs,
    private readonly sockets: AgentSocket,
    private readonly settings: Settings,
  ) {}

  get timezone(): string {
    const offset = this.settings.options.timezone ?? 7;
    return 'UTC' + (offset < 0 ? '' : '+') + offset;
  }

  overview(now = Date.now()) {
    const pcs = this.pcs();
    const states = Object.fromEntries(pcStates.map((state) => [state, pcs.filter((pc) => pc.state === state).length]));
    const { hours: _, ...today } = this.events.today(now);
    const active = (this.sessionStore.all() as Row[]).filter((row) => row.phase);
    return {
      now: this.time(now), pcs_total: pcs.length, pcs_by_state: states,
      problems: pcs.filter((pc) => pc.state === 'needs_action' || (pc.state === 'offline' && pc.enabled)).slice(0, 30)
        .map(({ agent_id, name, state, advice, last_seen }) => ({ agent_id, name, state, advice, last_seen })),
      connections_today: today,
      active_sessions: active.map((row) => this.session(row)),
      crashes_last_24h: this.crashStore.groups().filter((group) => group.last_at * 1000 >= now - 86400_000).slice(0, 20).map((group) => this.crashGroup(group)),
    };
  }

  listPcs(state?: (typeof pcStates)[number]) {
    const pcs = this.pcs().filter((pc) => !state || pc.state === state);
    return { total: pcs.length, pcs: pcs.slice(0, 200) };
  }

  pcDetail(agent: string, hours: number) {
    const pc = this.pcs().find((item) => item.agent_id === agent);
    if (!pc) throw new OpsError('Không có máy này. Dùng list_pcs để lấy agent_id.');
    const connection = this.queries.connect(agent)?.private;
    return {
      pc,
      connection: connection && { ...connection, checked_at: this.time(parseUtc(connection.checked_at)) },
      metrics: summarize(this.queries.metrics(agent, hours) as Row[], hours),
      network_tests: this.queries.network(agent, 5),
      recent_events: (this.events.recentForAgent(agent, 30) as Row[]).map((row) => this.event(row)),
    };
  }

  // before: mốc của trang trước (next); server log dùng seq, log thiết bị dùng id dòng.
  searchLogs(input: { source: (typeof logSources)[number]; device_id?: string; query?: string; before?: number; limit: number }) {
    const { source, device_id, query = '', before, limit } = input;
    if (source === 'server') {
      const needle = query.toLowerCase();
      const rows = this.logs.newestFirst().filter((entry) => !moneyLoggers.has(entry.context) && (before === undefined || entry.seq < before) && entry.text.toLowerCase().includes(needle));
      const page = rows.slice(0, limit);
      return {
        note: 'Chỉ có 500 dòng gần nhất từ lần khởi động server sau cùng.',
        lines: page.map((entry) => ({ at: this.time(entry.at), level: entry.level, line: entry.text })),
        next: rows.length > limit ? page[page.length - 1].seq : null,
      };
    }
    if (!device_id) {
      return {
        note: 'Thiếu device_id: đây là các thiết bị có log.',
        devices: this.admin.logSources().filter((item) => item.source === source).slice(0, 200)
          .map(({ device_id: id, name, lines, last_seen }) => ({ device_id: id, name, lines, last_seen: this.time(last_seen * 1000) })),
      };
    }
    const page = this.admin.deviceLogPage(source, device_id, before, query, limit);
    return { lines: page.items.map((item) => ({ received_at: this.time(item.at * 1000), line: item.line })), next: page.next };
  }

  crashes(id?: number, before?: number) {
    if (id === undefined) return { groups: this.crashStore.groups().slice(0, 50).map((group) => this.crashGroup(group)) };
    const page = this.crashStore.reports(id, before);
    if (!page) throw new OpsError('Không còn báo cáo này. Gọi crashes không có id để lấy danh sách nhóm.');
    const items = page.items.slice(0, crashReportLimit);
    return {
      source: page.source, title: page.title,
      reports: items.map((item) => ({ ...item, at: this.time(item.at * 1000) })),
      next: page.items.length > crashReportLimit ? items[items.length - 1].id : page.next,
    };
  }

  sessions(limit: number) {
    return { sessions: (this.sessionStore.all(limit) as Row[]).map((row) => this.session(row)) };
  }

  timeline(attempt: string) {
    const events = (this.events.list(attempt) as Row[]).map((row) => this.event(row));
    if (!events.length) throw new OpsError('Không có lần kết nối này (timeline chỉ giữ 90 ngày).');
    return { attempt, events };
  }

  private pcs() {
    const agents = new Map(this.telemetry.listAgents().map((agent) => [agent.agent_id, agent]));
    const activated = this.hosts.allPcs((agent) => this.sockets.live(agent));
    const known = new Set(activated.map((pc) => pc.agent));
    return [
      ...activated.map((pc) => this.pc(pc, agents.get(pc.agent)?.host_stage)),
      ...[...agents.values()].filter((agent) => !known.has(agent.agent_id)).map((agent) => ({
        agent_id: agent.agent_id, name: String(agent.hostname ?? ''), state: 'not_activated', status: 'Chưa kích hoạt',
        advice: 'Chủ máy chưa đăng nhập Discord trên tray của PC này.', online: this.sockets.isOnline(agent.agent_id), enabled: false,
        gpu: agent.gpu, cpu: agent.cpu, agent_version: agent.version, host_stage: agent.host_stage, connect_mode: agent.connect_mode,
        last_seen: this.time(parseUtc(agent.last_seen)),
      })),
    ];
  }

  // Bỏ price: dữ liệu tiền không đi qua /mcp.
  // PC kẹt ở bước dọn đang ẩn với khách nhưng web vẫn hiện là sẵn sàng: ở đây phải báo thành việc cần xử lý.
  private pc(pc: PcView, stage: unknown) {
    const stuck = pc.online && pc.lease?.phase === 'cleanup' && pc.lease.until <= Date.now() - stuckCleanupMs;
    return {
      agent_id: pc.agent, name: pc.name, hostname: pc.hostname, owner: pc.owner,
      state: !pc.owner ? 'not_activated' : stuck ? 'needs_action' : pc.state,
      status: stuck ? 'Cần xử lý' : pc.status, advice: stuck ? 'Phiên thuê đã hết hạn nhưng PC chưa dọn xong nên đang ẩn với khách. Xem agent.log của PC này.' : pc.advice, online: pc.online, enabled: pc.enabled,
      ready: pc.ready, desktop: pc.desktop, pilot_lease_gate: pc.pilot_lease_gate, host_stage: stage ?? '',
      gpu: pc.gpu, cpu: pc.cpu, ram_mb: pc.ram_mb, agent_version: pc.agent_version, sunshine_version: pc.sunshine_version,
      connect_mode: pc.connect_mode, last_seen: this.time(pc.last_seen * 1000),
      lease: pc.lease && { attempt: pc.lease.attempt, phase: pc.lease.phase, until: this.time(pc.lease.until) },
    };
  }

  private session(row: Row) {
    return {
      attempt: row.attempt, agent_id: row.agent, pc: row.name, user: row.discord_id, minutes: row.minutes, phase: row.phase || 'ended',
      reserved_at: this.time(Number(row.reserved_at)), first_frame_at: this.time(Number(row.frame_at)),
      until: this.time(Number(row.until_ms) || Number(row.deadline)), ended_by: row.ended_by,
    };
  }

  private event(row: Row) {
    const { at_ms, detail, ...rest } = row;
    // Ghi chú hoàn tiền là chữ tự do của quản trị; các sự kiện khác chỉ che số tiền.
    const money = row.kind === 'refund' || row.kind === 'reviewed';
    return { at: this.time(Number(at_ms)), ...rest, detail: money ? '' : String(detail).replace(/\d[\d.,]*\s*đ(?!\p{L})/gu, '[số tiền]') };
  }

  private crashGroup(group: ReturnType<CrashReports['groups']>[number]) {
    return { ...group, first_at: this.time(group.first_at * 1000), last_at: this.time(group.last_at * 1000) };
  }

  private time(ms: number): string {
    if (!Number.isFinite(ms) || ms <= 0) return '';
    return new Date(ms + (this.settings.options.timezone ?? 7) * 3600_000).toISOString().slice(0, 19).replace('T', ' ');
  }
}

// 'YYYY-MM-DD HH:MM:SS' giờ UTC của formatTimestamp (telemetry.ts); chuỗi rỗng ra NaN.
function parseUtc(value: unknown): number {
  return Date.parse(String(value).replace(' ', 'T') + 'Z');
}

// Hàng nghìn mẫu số liệu gom thành min/trung bình/max/mới nhất của từng cột.
function summarize(rows: Row[], hours: number) {
  if (!rows.length) return { hours, samples: 0 };
  const { time: _, ...columns } = rows[0];
  const values = Object.fromEntries(Object.keys(columns).flatMap((column) => {
    const numbers = rows.flatMap((row) => (typeof row[column] === 'number' ? [row[column]] : []));
    if (!numbers.length) return [];
    const round = (value: number) => Math.round(value * 100) / 100;
    let min = Infinity; let max = -Infinity; let sum = 0;
    for (const value of numbers) { min = Math.min(min, value); max = Math.max(max, value); sum += value; }
    return [[column, { min: round(min), avg: round(sum / numbers.length), max: round(max), last: round(numbers[numbers.length - 1]) }]];
  }));
  return { hours, samples: rows.length, first_at: rows[0].time, last_at: rows[rows.length - 1].time, values };
}

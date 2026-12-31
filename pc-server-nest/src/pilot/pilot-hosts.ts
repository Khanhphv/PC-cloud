import { Injectable } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';
import { Database } from '../database';
import { describePilotHost, HostRecord, LiveHost, refusing } from '../hosts/host-directory.use-case';
import { Settings } from '../settings';
import { AttemptEvents, EventSource } from './attempt-events';
import { sha256 } from './pilot-accounts';
import { forgetOwnerState } from './owner-state';
import { PilotError, transaction } from './transaction';

export type LiveLookup = (agent: string) => LiveHost | undefined;

// Phase lease nghĩa là PC đang có người thuê (giữ máy, chờ hình, đang chạy).
const rentingPhases = new Set(['arming', 'armed', 'committing', 'running']);

// Có thao tác chuột/bàn phím tại PC trong khoảng này là đang có người ngồi máy: không cho thuê, vì khách sẽ vào
// chung desktop với người đó (docs/design-decisions.md).
export const inUseSeconds = 60;
// Agent gửi số đo 15 giây một lần. Số đo cũ hơn mức này thì coi như không biết.
const idleFreshSeconds = 60;
// Thao tác cuối của khách có thể đến ngay sát lúc host ngắt (cùng mức với cleanIdleSlack của agent).
const renterInputSlackSeconds = 15;

export interface PcView {
  agent: string;
  name: string;
  hostname: string;
  owner: string;
  cpu: string;
  gpu: string;
  ram_mb: number;
  price: number;
  minutes: number;
  enabled: boolean;
  agent_version: string;
  sunshine_version: string;
  connect_mode: string;
  last_seen: number;
  lease: { attempt: string; phase: string; until: number } | null;
  online: boolean;
  ready: boolean;
  desktop: boolean;
  pilot_lease_gate: boolean;
  auto_clean: boolean;
  can_clean: boolean;
  clean_error: string;
  clean_attempt: string;
  state: 'offline' | 'renting' | 'needs_action' | 'closed' | 'ready';
  status: string;
  advice: string;
  advice_code: string;
}

// Trạng thái hiển thị cho chủ máy (tray + web), cùng quy tắc với sendTrayStatus của server Go.
// advice_code: mã để web và tray tự dịch (web/src/lib/text/pcs.ts, khóa advice.*). status và advice giữ nguyên
// chữ tiếng Việt vì agent, tray đã phát hành so khớp nguyên văn.
export function pcStatus(input: {
  owner: string; phase: string; online: boolean; ready: boolean; leaseGate?: boolean; hasHealth: boolean; inUse?: boolean;
  refusing?: boolean; otherNetwork?: boolean; cleaning?: boolean; leftovers?: boolean; firewallOff?: boolean;
}) {
  if (!input.owner) return { status: 'Cần xử lý', advice_code: 'link_account', advice: 'Đăng nhập Discord để liên kết PC.' };
  if (input.phase === 'dirty' && input.cleaning) {
    return { status: 'Cần xử lý', advice_code: 'auto_cleaning', advice: 'PC đang tự dọn sau phiên thuê và sẽ tự mở lại, bạn không cần làm gì.' };
  }
  if (input.phase === 'dirty') return { status: 'Cần xử lý', advice_code: 'clean_desktop', advice: 'Khôi phục desktop rồi xác nhận trong trang quản lý PC.' };
  if (input.online && input.hasHealth && !input.leaseGate) {
    return { status: 'Cần xử lý', advice_code: 'install_patched_sunshine', advice: 'Cài bản Sunshine dành cho pilot có kiểm tra hạn tại host.' };
  }
  if (!input.online) return { status: 'Offline', advice_code: 'agent_offline', advice: 'PC chưa kết nối tới server: kiểm tra máy đã bật và PC Cloud agent đang chạy.' };
  // Agent mới báo lý do trong timeline phiên và agent.log; ở đây nói việc chủ máy tự kiểm được.
  if (input.refusing) {
    return { status: 'Cần xử lý', advice_code: 'host_refused', advice: 'PC không mở hoặc không dọn được phiên thuê nên tạm ẩn với khách. Kiểm tra Windows Firewall đang bật và Sunshine đang chạy, rồi khởi động lại PC.' };
  }
  if (input.otherNetwork) {
    return { status: 'Cần xử lý', advice_code: 'other_tailnet', advice: 'Tailscale trên PC đang ở mạng khác nên khách không vào được. Đăng xuất Tailscale (bấm phải biểu tượng Tailscale ở khay hệ thống), PC sẽ tự vào mạng PC Cloud trong khoảng 5 phút.' };
  }
  // Agent báo lỗi firewall và tự ẩn PC khi firewall tắt (hideBlockedHost), nhìn từ ngoài giống hệt thiếu mục Desktop.
  if (!input.ready && input.firewallOff) {
    return { status: 'Cần xử lý', advice_code: 'check_firewall', advice: 'Windows Firewall trên PC đang tắt hoặc đang chặn Sunshine nên PC tạm ẩn với khách. Bật Windows Firewall cho cả ba mạng Domain, Private và Public, và gỡ rule chặn Sunshine nếu có.' };
  }
  if (!input.ready) return { status: 'Cần xử lý', advice_code: 'check_sunshine', advice: 'Kiểm tra Sunshine, mục Desktop và đường kết nối mạng.' };
  // Vẫn là "Sẵn sàng": chủ máy dùng máy của mình không phải lỗi, tray không được bật cảnh báo mỗi lần họ chạm chuột.
  if (input.inUse) return { status: 'Sẵn sàng', advice_code: 'in_use', advice: 'Đang có người dùng PC nên tạm ẩn với khách thuê. PC hiện lại sau 1 phút không chạm chuột, bàn phím.' };
  // Cũng là "Sẵn sàng": PC vẫn cho thuê, chủ máy xử lý phần còn sót khi tiện.
  if (input.leftovers) return { status: 'Sẵn sàng', advice_code: 'clean_incomplete', advice: 'Lần tự dọn gần nhất chưa sạch. PC vẫn cho thuê, hãy kiểm tra desktop khi tiện.' };
  return { status: 'Sẵn sàng', advice_code: '', advice: '' };
}

const pcColumns = `p.agent, coalesce(nullif(p.name,''), a.hostname, p.agent) AS name, coalesce(a.hostname,'') AS hostname,
  coalesce(p.owner,'') AS owner, coalesce(a.cpu_model,'') AS cpu, coalesce(a.gpu_name,'') AS gpu, coalesce(a.ram_mb,0) AS ram_mb,
  p.price, p.minutes, p.enabled, p.auto_clean, coalesce(a.version,'') AS agent_version,
  coalesce(json_extract(a.host_json,'$.sunshine.version'),'') AS sunshine_version,
  coalesce(a.connect_mode,'') AS connect_mode, coalesce(a.connect_addr,'') AS address,
  coalesce(json_extract(a.connect_detail,'$.tailnet'),'')='other' AS other_network,
  coalesce(json_extract(a.host_json,'$.stage')='error' AND instr(json_extract(a.host_json,'$.error'),'Windows Firewall')>0,0) AS firewall_error,
  coalesce(nullif(json_extract(a.host_json,'$.sunshine.port'),0),47989) AS port, coalesce(a.last_seen,0) AS last_seen,
  coalesce(l.attempt,'') AS attempt, coalesce(l.phase,'') AS phase, coalesce(l.until_ms,0) AS until_ms`;
const pcFrom = 'FROM pilot_pcs p JOIN agents a ON a.agent_id=p.agent LEFT JOIN pilot_leases l ON l.agent=p.agent';

// Trần giá thuê (đ/giờ): chặn gõ nhầm và giữ phép tính tiền trong khoảng số nguyên an toàn.
export const maxHourlyPrice = 10_000_000;

// PC pilot của chủ máy: đăng ký theo định danh cài đặt, cấu hình cho thuê, xác nhận dọn.
@Injectable()
export class PilotHosts {
  private readonly db: DatabaseSync;

  constructor(database: Database, private readonly events: AttemptEvents, private readonly settings: Settings) {
    this.db = database.connection;
  }

  record(agent: string): HostRecord | undefined {
    return this.db.prepare(`SELECT agent_id, coalesce(hostname,'') AS hostname, coalesce(connect_addr,'') AS address,
      coalesce(connect_mode,'') AS connect_mode, coalesce(nullif(json_extract(host_json,'$.sunshine.port'),0),47989) AS port
      FROM agents WHERE agent_id=?`).get(agent) as HostRecord | undefined;
  }

  ready(agent: string, live: LiveLookup) {
    const record = this.record(agent);
    return record ? describePilotHost(record, live(agent)) : undefined;
  }

  // Đang có người ngồi tại PC. Chỉ dùng khi cho thuê mới: lúc có khách thì chuột phím của khách cũng tính vào đây.
  // Không đo được (-1), chưa có hoặc số đo cũ thì không chặn. Thao tác cuối của khách vừa ra cũng không tính, không thì
  // PC bị ẩn thêm 1 phút sau mỗi phiên.
  inUse(agent: string, now = Math.floor(Date.now() / 1000)): boolean {
    const measured = this.measuredIdle(agent, now);
    if (!measured || measured.idle < 0 || measured.idle >= inUseSeconds) return false;
    const { idle, received } = measured;
    // 'dirty': lúc host xác nhận đã ngắt khách. Host mất mạng thì xác nhận tới muộn, còn khách đã bị ngắt đúng hạn.
    const left = this.db.prepare(`SELECT e.at_ms, coalesce((SELECT CASE WHEN s.deadline>0 THEN s.deadline ELSE s.wait_until END
      FROM pilot_sessions s WHERE s.attempt=e.attempt),e.at_ms) AS until
      FROM attempt_events e WHERE e.agent=? AND e.kind='dirty' ORDER BY e.id DESC LIMIT 1`).get(agent);
    return !left || received - idle > Math.min(Number(left.at_ms), Number(left.until)) / 1000 + renterInputSlackSeconds;
  }

  // Số giây từ lần chạm chuột, phím cuối theo số đo còn mới; -1 là PC không đo được. undefined: chưa có số đo mới.
  measuredIdle(agent: string, now = Math.floor(Date.now() / 1000)): { idle: number; received: number } | undefined {
    // Theo thứ tự nhận chứ không theo ts: đồng hồ PC có thể nhảy lùi. Chỉ dò các dòng mới nhất (60 giây của hơn 1000
    // PC); dấu + ép SQLite đi theo id thay vì sắp xếp mọi số đo của PC đó.
    const row = this.db.prepare(`SELECT idle_sec, recv_at FROM metrics
      WHERE id>(SELECT max(id) FROM metrics)-5000 AND +agent_id=? ORDER BY id DESC LIMIT 1`).get(agent);
    const received = Number(row?.recv_at);
    return now - received <= idleFreshSeconds ? { idle: Number(row?.idle_sec ?? -1), received } : undefined;
  }

  // Agent đăng ký bằng khóa cài đặt bền vững (install) + sha256 của claim tray (POST /api/v1/agents/enroll).
  // Lần đầu tạo bản ghi; về sau chỉ cùng khóa cài đặt mới được cập nhật claim.
  register(agent: string, installation: string, claim: string): boolean {
    if (!/^[0-9a-fA-F]{64}$/.test(installation) || !/^[0-9a-fA-F]{64}$/.test(claim)) return false;
    try {
      return this.db.prepare(`INSERT INTO pilot_pcs(agent,install_hash,claim,created) VALUES(?,?,?,unixepoch())
        ON CONFLICT(agent) DO UPDATE SET claim=excluded.claim WHERE pilot_pcs.install_hash=excluded.install_hash`)
        .run(agent, sha256(Buffer.from(installation, 'hex')), Buffer.from(claim, 'hex')).changes === 1;
    } catch {
      return false; // claim đã thuộc PC khác (UNIQUE)
    }
  }

  // Đăng ký + cho biết PC đã có chủ chưa (có chủ thì được cấp token). Dọn luôn PC đăng ký quá
  // 7 ngày mà chưa ai kích hoạt (endpoint enroll mở công khai nên có thể có bản ghi rác).
  // Chỉ dọn PC chưa từng kết nối (không có dòng agents): PC đã gỡ máy vẫn giữ install_hash,
  // nếu không ai biết agent_id cũng đăng ký lại được bằng khóa cài đặt của mình và nhận PC.
  enroll(agent: string, installation: string, claim: string): 'active' | 'pending' | 'denied' {
    return transaction(this.db, () => {
      const stale = this.db.prepare(`DELETE FROM pilot_pcs WHERE owner IS NULL AND created<unixepoch()-7*86400
        AND agent NOT IN (SELECT agent FROM pilot_leases) AND agent NOT IN (SELECT agent_id FROM agents)
        RETURNING claim`).all();
      for (const row of stale) this.db.prepare('DELETE FROM pilot_tray_login WHERE claim=?').run(row.claim as Uint8Array);
      if (!this.register(agent, installation, claim)) return 'denied';
      const row = this.db.prepare('SELECT owner FROM pilot_pcs WHERE agent=?').get(agent);
      return row?.owner ? 'active' : 'pending';
    });
  }

  // Gỡ PC khỏi chủ máy (chủ máy tự gỡ, hoặc quản trị khi owner undefined): PC về trạng thái
  // chưa kích hoạt, tắt cho thuê. Nơi gọi thu hồi token + ngắt WebSocket.
  // Còn phiên thuê thì không gỡ. Riêng quản trị gỡ được PC bỏ dở việc dọn (hỏng hẳn, cài lại Windows, chủ máy bỏ mặc):
  // không thì lease kẹt mãi và người thuê bị tính là đang giữ máy đó. PC đã gỡ không tự quay lại danh sách thuê, và
  // host còn dữ liệu phiên cũ thì tự từ chối phiên mới tới khi dọn xong. Chưa 'dirty' thì phải quá hạn phiên: trước đó
  // host mất liên lạc với server có thể vẫn đang phục vụ khách. Quá hạn thì phase nào cũng tính, vì chỉ agent đang
  // kết nối mới làm lease chuyển sang 'cleanup'. Tiền của phiên do RentalWatch chốt.
  release(agent: string, owner?: string) {
    transaction(this.db, () => {
      const lease = this.db.prepare('SELECT attempt,phase,until_ms FROM pilot_leases WHERE agent=?').get(agent);
      if (lease) {
        const abandoned = lease.phase === 'dirty' || Number(lease.until_ms) <= Date.now();
        if (owner || !abandoned) throw new PilotError(409, 'PC đang có phiên thuê hoặc chờ xác nhận sạch', 'pc_has_session');
        this.db.prepare('DELETE FROM pilot_leases WHERE agent=?').run(agent);
        // Lượt tạo riêng cho phiên trả tiền chưa chốt xong: bỏ luôn như Rentals.close, không thì nó thành lượt miễn phí
        // khi PC được cho thuê lại.
        this.db.prepare(`DELETE FROM pilot_grants WHERE EXISTS(SELECT 1 FROM pilot_sessions s JOIN rentals r USING(attempt)
          WHERE s.attempt=? AND s.renter=pilot_grants.renter AND s.agent=pilot_grants.agent)`).run(String(lease.attempt));
        this.events.record(String(lease.attempt), agent, 'admin', 'release', 'quản trị gỡ PC khi chưa dọn xong');
      }
      // Đổi claim ngẫu nhiên: claim cũ (đọc được trên desktop PC) không dùng để nhận lại PC được.
      // Agent đổi claim mới khi bị từ chối token (pc-agent/enroll.go) rồi đăng ký lại.
      const row = this.db.prepare('SELECT claim FROM pilot_pcs WHERE agent=?1 AND owner IS NOT NULL AND (?2 IS NULL OR owner=?2)')
        .get(agent, owner ?? null);
      if (!row) throw new PilotError(owner ? 403 : 404, 'PC unavailable', 'pc_unavailable');
      this.db.prepare('UPDATE pilot_pcs SET owner=NULL,enabled=0,claim=randomblob(32) WHERE agent=?').run(agent);
      this.db.prepare('DELETE FROM pilot_tray_login WHERE claim=?').run(row.claim as Uint8Array);
      forgetOwnerState(this.db, agent);
    });
  }

  // PC đã có chủ chỉ được ghép nối qua luồng pilot (có hạn ngắt), không qua API cũ.
  owned(agent: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM pilot_pcs WHERE agent=? AND owner IS NOT NULL').get(agent);
  }

  // Kết quả đăng nhập Discord gần nhất từ tray của PC (chưa kích hoạt thì agent chưa có
  // WebSocket để nhận pilot.status, nên trả qua phản hồi enroll).
  trayLogin(agent: string): { login_result: string; login_updated: number } {
    const row = this.db.prepare(`SELECT t.status, t.updated FROM pilot_pcs p JOIN pilot_tray_login t ON t.claim=p.claim
      WHERE p.agent=?`).get(agent);
    return { login_result: row ? String(row.status) : '', login_updated: row ? Number(row.updated) : 0 };
  }

  saveTrayLogin(claim: Buffer, status: string) {
    this.db.prepare(`INSERT INTO pilot_tray_login SELECT claim,?,unixepoch() FROM pilot_pcs WHERE claim=?
      ON CONFLICT(claim) DO UPDATE SET status=excluded.status,updated=excluded.updated`).run(status, claim);
  }

  trayStatus(agent: string, live: LiveHost | undefined) {
    const row = this.db.prepare(`SELECT ${pcColumns}, coalesce(t.status,'') AS login_result, coalesce(t.updated,0) AS login_updated
      ${pcFrom} LEFT JOIN pilot_tray_login t ON t.claim=p.claim WHERE p.agent=?`).get(agent);
    if (!row) return undefined;
    const view = this.view(row, () => live);
    return {
      status: view.status, advice: view.advice, advice_code: view.advice_code, account: view.owner, name: view.name,
      login_result: String(row.login_result), login_updated: Number(row.login_updated),
      // Thêm 2026-12-18 cho tray mới (đang thuê, chờ dọn); agent cũ bỏ qua field lạ.
      phase: view.lease?.phase ?? '', until: view.lease?.until ?? 0, attempt: view.lease?.attempt ?? '', enabled: view.enabled,
    };
  }

  ownerPcs(owner: string, live: LiveLookup): PcView[] {
    return this.db.prepare(`SELECT ${pcColumns} ${pcFrom} WHERE p.owner=? ORDER BY p.agent`).all(owner).map((row) => this.view(row, live));
  }

  allPcs(live: LiveLookup): PcView[] {
    return this.db.prepare(`SELECT ${pcColumns} ${pcFrom} ORDER BY p.agent`).all().map((row) => this.view(row, live));
  }

  ownsPc(owner: string, agent: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM pilot_pcs WHERE agent=? AND owner=?').get(agent, owner);
  }

  configure(owner: string, agent: string, input: { name?: unknown; price?: unknown; minutes?: unknown; enabled?: unknown; auto_clean?: unknown }) {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    const { price, minutes, enabled, auto_clean: autoClean } = input;
    if (!name || [...name].length > 100 || typeof price !== 'number' || !Number.isInteger(price) || price < 0 || price > maxHourlyPrice ||
        typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes > 1440 ||
        typeof enabled !== 'boolean' || (autoClean !== undefined && typeof autoClean !== 'boolean')) {
      throw new PilotError(400, 'Tên, giá hoặc thời lượng không hợp lệ', 'pc_settings_invalid');
    }
    // Trang web mở từ trước bản có auto_clean không gửi trường này: giữ lựa chọn đang có.
    const changed = this.db.prepare('UPDATE pilot_pcs SET name=?,price=?,minutes=?,enabled=?,auto_clean=coalesce(?,auto_clean) WHERE agent=? AND owner=?')
      .run(name, price, minutes, Number(enabled), autoClean === undefined ? null : Number(autoClean), agent, owner).changes;
    if (changed !== 1) throw new PilotError(403, 'PC unavailable', 'pc_unavailable');
  }

  // Chủ máy xác nhận desktop đã sạch sau lượt thuê: bỏ lease 'dirty' để PC quay lại danh sách. PC đã tự mở lại mà còn sót
  // thì chỉ là đánh dấu đã kiểm tra.
  confirmClean(owner: string, agent: string, attempt: string) {
    transaction(this.db, () => {
      if (this.ownsPc(owner, agent)) {
        if (this.reopen(agent, attempt, 'owner', 'chủ máy xác nhận desktop sạch')) return;
        if (attempt && this.leftovers(agent).attempt === attempt) return this.events.record(attempt, agent, 'owner', 'clean', 'chủ máy đã kiểm tra phần còn sót');
      }
      throw new PilotError(403, 'PC or attempt unavailable', 'attempt_unavailable');
    });
  }

  private reopen(agent: string, attempt: string, source: EventSource, detail: string): boolean {
    const removed = this.db.prepare("DELETE FROM pilot_leases WHERE agent=? AND attempt=? AND phase='dirty'").run(agent, attempt);
    if (removed.changes !== 1) return false;
    this.db.prepare('UPDATE pilot_sessions SET wait_until=min(wait_until,?) WHERE agent=? AND attempt=? AND deadline=0').run(Date.now(), agent, attempt);
    this.events.record(attempt, agent, source, 'clean', detail);
    return true;
  }

  // Lần thuê cần agent tự dọn, undefined nếu không có hoặc phải để chủ máy xác nhận tay.
  toClean(agent: string, live: LiveHost | undefined): string | undefined {
    return live?.health?.can_clean ? this.awaitingHost(agent) : undefined;
  }

  // Lần thuê đang chờ dọn mà chủ máy cho agent tự dọn. Kết quả agent gửi cũng phải khớp đúng lần này: báo cáo cũ gửi
  // bù, hoặc chủ máy vừa tắt tự dọn, thì không được mở máy.
  private awaitingHost(agent: string): string | undefined {
    if (!this.settings.autoClean) return undefined;
    const row = this.db.prepare(`SELECT l.attempt FROM pilot_leases l JOIN pilot_pcs p USING(agent)
      WHERE l.agent=? AND l.phase='dirty' AND p.auto_clean=1 AND p.owner IS NOT NULL`).get(agent);
    return row && String(row.attempt);
  }

  hostCleaned(agent: string, attempt: string) {
    transaction(this.db, () => {
      if (this.awaitingHost(agent) === attempt) this.reopen(agent, attempt, 'host', 'agent tự dọn xong, mở lại cho thuê');
    });
  }

  // Dọn chưa sạch, hoặc agent không trả lời: vẫn mở lại để khách kế tiếp vào được (người dùng chốt 2026-12-27).
  // Agent còn dọn dở thì tự dừng trước khi nhận khách mới (pilotCleaner.stop).
  hostCleanFailed(agent: string, attempt: string, reason: string) {
    transaction(this.db, () => {
      if (this.awaitingHost(agent) !== attempt) return;
      this.events.record(attempt, agent, 'host', 'clean_failed', reason);
      this.reopen(agent, attempt, 'host', 'tự dọn chưa sạch, vẫn mở lại cho thuê');
    });
  }

  // Phần còn sót mà chủ máy chưa kiểm. Giữ qua các phiên sau: bản chụp của phiên sau coi đồ còn sót là có sẵn nên agent
  // không dọn lại nữa.
  private leftovers(agent: string): { attempt: string; detail: string } {
    const row = this.db.prepare(`SELECT kind,attempt,detail FROM attempt_events
      WHERE agent=? AND (kind='clean_failed' OR (kind='clean' AND source='owner')) ORDER BY id DESC LIMIT 1`).get(agent);
    return row?.kind === 'clean_failed' ? { attempt: String(row.attempt), detail: String(row.detail) } : { attempt: '', detail: '' };
  }

  private view(row: Record<string, unknown>, live: LiveLookup): PcView {
    const agent = String(row.agent);
    const connection = live(agent);
    const described = describePilotHost({
      agent_id: agent, hostname: String(row.hostname), address: String(row.address),
      connect_mode: String(row.connect_mode), port: Number(row.port),
    }, connection);
    const phase = String(row.phase);
    const owner = String(row.owner);
    const health = connection?.health;
    const enabled = !!row.enabled;
    const leftovers = this.leftovers(agent);
    const cleaning = !!row.auto_clean && this.settings.autoClean && !!health?.can_clean;
    const { status, advice, advice_code } = pcStatus({
      owner, phase, cleaning, leftovers: !!leftovers.detail, online: described.online, ready: described.ready, leaseGate: health?.pilot_lease_gate,
      inUse: enabled && !phase && this.inUse(agent),
      refusing: refusing(connection), otherNetwork: !!row.other_network,
      firewallOff: !!health?.api_ok && !health.desktop && !!row.firewall_error,
      hasHealth: !!health?.api_ok, // API không trả lời thì chưa biết bản Sunshine có vá hay không
    });
    const state = !described.online ? 'offline' : rentingPhases.has(phase) ? 'renting'
      : status !== 'Sẵn sàng' ? 'needs_action' : !enabled ? 'closed' : 'ready';
    return {
      agent, name: String(row.name), hostname: String(row.hostname), owner, cpu: String(row.cpu), gpu: String(row.gpu),
      ram_mb: Number(row.ram_mb), price: Number(row.price), minutes: Number(row.minutes), enabled,
      agent_version: String(row.agent_version), sunshine_version: String(row.sunshine_version),
      connect_mode: String(row.connect_mode), last_seen: Number(row.last_seen),
      lease: row.attempt ? { attempt: String(row.attempt), phase, until: Number(row.until_ms) } : null,
      online: described.online, ready: described.ready, desktop: !!health?.desktop, pilot_lease_gate: !!health?.pilot_lease_gate,
      auto_clean: !!row.auto_clean, can_clean: !!health?.can_clean, clean_error: leftovers.detail, clean_attempt: leftovers.attempt,
      state, status, advice, advice_code,
    };
  }
}

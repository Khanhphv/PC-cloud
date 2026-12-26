// Cách đọc trạng thái một PC, dùng chung cho Đội máy (quản trị) và trang chủ máy.
// Hàm thuần, test ở test/web-pcs.test.ts.
import { phaseLabel } from './format';
import { t, TextKey, texts } from './i18n';

export interface Pc {
  agent: string; name: string; hostname: string; owner: string; cpu: string; gpu: string; ram_mb: number;
  price: number; minutes: number; enabled: boolean; agent_version: string; sunshine_version: string;
  connect_mode: string; last_seen: number; lease: { attempt: string; phase: string; until: number } | null;
  online: boolean; ready: boolean; state: string; status: string; advice: string; advice_code: string;
  auto_clean: boolean; can_clean: boolean; clean_error: string;
}

export type PcGroup = 'ready' | 'renting' | 'cleaning' | 'needs_action' | 'closed' | 'offline';
export type PcTone = 'green' | 'blue' | 'yellow' | 'red' | 'gray';
type PcState = Pick<Pc, 'state' | 'online' | 'lease'> & Partial<Pick<Pc, 'advice_code'>>;

// Server gộp "chờ dọn" vào needs_action (agent và tray đã phát hành đọc như vậy), web tách riêng.
// Chờ xác nhận sạch thì hiện cả khi PC đã tắt, vì chỉ chủ máy gỡ được trạng thái này.
export function pcGroup(pc: PcState): PcGroup {
  if (pc.lease?.phase === 'dirty' || (pc.lease?.phase === 'cleanup' && pc.online)) return 'cleaning';
  return ['ready', 'renting', 'needs_action', 'closed'].includes(pc.state) ? pc.state as PcGroup : 'offline';
}

const groups: Record<PcGroup, { tone: PcTone; key: TextKey }> = {
  ready: { tone: 'green', key: 'pc.ready' }, renting: { tone: 'blue', key: 'pc.renting' }, cleaning: { tone: 'yellow', key: 'pc.cleaning' },
  needs_action: { tone: 'red', key: 'pc.needsAction' }, closed: { tone: 'gray', key: 'pc.closed' }, offline: { tone: 'gray', key: 'pc.offline' },
};

// Agent đang tự dọn, chưa ai phải làm gì.
export function autoCleaning(pc: PcState): boolean {
  return pc.lease?.phase === 'dirty' && pc.advice_code === 'auto_cleaning';
}

export function pcStatus(pc: PcState): { tone: PcTone; label: string } {
  if (autoCleaning(pc)) return { tone: 'yellow', label: t('pc.autoCleaning') };
  const { tone, key } = groups[pcGroup(pc)];
  return { tone, label: t(key) };
}

// "1 PC", "3 PCs", "3 台主机".
export function pcNoun(count: number): string {
  return t(count === 1 ? 'pc.one' : 'pc.many');
}

export function countPcs(count: number): string {
  return `${count} ${pcNoun(count)}`;
}

export function countGroups(pcs: PcState[]): Record<PcGroup, number> {
  const counts: Record<PcGroup, number> = { ready: 0, renting: 0, cleaning: 0, needs_action: 0, closed: 0, offline: 0 };
  for (const pc of pcs) counts[pcGroup(pc)]++;
  return counts;
}

// Bỏ dở việc dọn: quản trị gỡ được PC (cùng điều kiện với PilotHosts.release).
export function abandoned(lease: { phase: string; until: number }, now: number): boolean {
  return lease.phase === 'dirty' || lease.until <= now;
}

// PC cần người xử lý: lỗi hoặc chờ dọn (số cạnh menu Đội máy).
export function needsAttention(pc: PcState): boolean {
  return ['needs_action', 'cleaning'].includes(pcGroup(pc)) && !autoCleaning(pc);
}

// Cột "Phiên / lý do". Người xem là chủ máy thì xưng "bạn".
export function pcReason(pc: Pc, now = Date.now(), owner = false): string {
  const group = pcGroup(pc);
  if (group === 'renting' && pc.lease) {
    const left = pc.lease.until - now;
    const timed = pc.lease.phase === 'running' || pc.lease.phase === 'committing';
    const phase = phaseLabel(pc.lease.phase);
    return timed && left > 0 ? t('reason.timeLeft', { phase, count: Math.max(1, Math.floor(left / 60_000)) }) : phase;
  }
  if (group === 'cleaning') {
    if (pc.lease?.phase === 'cleanup' && pc.advice_code === 'host_refused') return adviceText(pc);
    if (autoCleaning(pc)) return t('reason.autoCleaning');
    if (pc.lease?.phase === 'dirty' && pc.advice_code === 'clean_failed') return t('reason.cleanFailed', { error: pc.clean_error });
    return t(pc.lease?.phase === 'cleanup' ? 'reason.cleanup' : owner ? 'reason.waitYou' : 'reason.waitOwner');
  }
  if (group === 'offline') return pc.last_seen ? t('reason.lost', { ago: ago(pc.last_seen * 1000, now) }) : t('reason.never');
  return adviceText(pc) || '—';
}

// Server thêm mã mới mà web chưa có bản dịch thì hiện nguyên câu server gửi.
function adviceText(pc: Pick<Pc, 'advice' | 'advice_code'>): string {
  const key = 'advice.' + pc.advice_code;
  return Object.hasOwn(texts, key) ? t(key as TextKey) : pc.advice;
}

export function ago(ms: number, now = Date.now()): string {
  const minutes = Math.floor(Math.max(0, now - ms) / 60_000);
  if (minutes < 1) return t('ago.now');
  if (minutes < 60) return t('ago.minutes', { count: minutes });
  return minutes < 48 * 60 ? t('ago.hours', { count: Math.floor(minutes / 60) }) : t('ago.days', { count: Math.floor(minutes / 1440) });
}

export function pcSpecs(pc: Pick<Pc, 'gpu' | 'cpu' | 'ram_mb'>): string {
  return [pc.gpu.replace(/^NVIDIA (GeForce )?/i, ''), pc.ram_mb ? `${Math.round(pc.ram_mb / 1024)} GB` : '', pc.cpu].filter(Boolean).join(' · ');
}

// CSV mở bằng Excel: BOM để đọc đúng tiếng Việt; ô bắt đầu bằng ký tự công thức thì thêm dấu nháy
// (tên PC do chủ máy tự đặt, không được chạy thành công thức trên máy quản trị).
export function toCsv(rows: Array<Array<string | number>>): string {
  const cell = (value: string | number) => {
    const text = typeof value === 'string' && /^[=+\-@\t\r]/.test(value) ? "'" + value : String(value);
    return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
  };
  return '\ufeff' + rows.map((row) => row.map(cell).join(',')).join('\r\n');
}

export function fleetCsv(pcs: Pc[], now = Date.now()): string {
  return toCsv([
    ['Tên', 'Agent', 'Chủ máy', 'Trạng thái', 'Phiên / lý do', 'GPU', 'CPU', 'RAM (MB)', 'Giá (đ/giờ)', 'Lượt thử (phút)', 'Cho thuê', 'Phiên bản agent'],
    ...pcs.map((pc) => [pc.name, pc.agent, pc.owner, pcStatus(pc).label, pcReason(pc, now), pc.gpu, pc.cpu, pc.ram_mb, pc.price, pc.minutes,
      pc.enabled ? 'Mở' : 'Tắt', pc.agent_version]),
  ]);
}

// Làm một việc trên nhiều PC: PC lỗi không chặn PC sau, kết quả nói rõ máy nào lỗi vì sao.
export async function runEach(pcs: Array<Pick<Pc, 'name'>>, work: (index: number) => Promise<unknown>, done: string): Promise<{ ok: boolean; text: string }> {
  const failed: string[] = [];
  for (const [index, pc] of pcs.entries()) {
    try {
      await work(index);
    } catch (error) {
      failed.push(`${pc.name} (${error instanceof Error ? error.message : t('each.error')})`);
    }
  }
  const succeeded = pcs.length - failed.length;
  return {
    ok: failed.length === 0,
    text: [
      succeeded ? t('each.done', { done, pcs: countPcs(succeeded) }) : '',
      failed.length ? t('each.failed', { pcs: countPcs(failed.length), list: failed.join(', ') }) : '',
    ].filter(Boolean).join(' '),
  };
}

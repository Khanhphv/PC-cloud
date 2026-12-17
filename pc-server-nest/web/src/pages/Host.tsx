import { FormEvent, useState } from 'react';
import { api } from '../api';
import { formatTime, formatVnd, phaseLabel, stateLabel } from '../lib/format';
import { Badge, Empty, Notice, Section, useAction, usePoll } from '../ui';
import { LineChart } from './Chart';

export interface Pc {
  agent: string; name: string; hostname: string; owner: string; cpu: string; gpu: string; ram_mb: number;
  price: number; minutes: number; enabled: boolean; agent_version: string; sunshine_version: string;
  connect_mode: string; last_seen: number; lease: { attempt: string; phase: string; until: number } | null;
  online: boolean; ready: boolean; state: string; status: string; advice: string;
}

interface Metric { time: string; cpu_pct: number | null; gpu_util: number | null; rtt_avg_ms: number | null; idle_sec: number | null }
interface Network { time: string; public_ip: string; isp: string; nat_mapping: string; down_mbps: number; up_mbps: number; ping_ms: number }

const connectLabels: Record<string, string> = { public: 'IP public', tailscale: 'Tailscale', none: 'Chưa có đường vào' };

export function HostPage() {
  const { data, error, refresh } = usePoll(() => api<Pc[]>('/host/pcs'), 10_000);
  return (
    <>
      <h1>PC của tôi</h1>
      {error && <p className="notice error">{error}</p>}
      {!data ? <Empty>Đang tải…</Empty> : data.length === 0
        ? <Empty>Chưa có PC nào. Trên PC Windows đã cài PC Cloud, bấm biểu tượng ở khay hệ thống → Đăng nhập để liên kết PC.</Empty>
        : data.map((pc) => <PcCard key={pc.agent} pc={pc} onChange={refresh} />)}
    </>
  );
}

function PcCard({ pc, onChange }: { pc: Pc; onChange: () => void }) {
  const [form, setForm] = useState({ name: pc.name, price: String(pc.price), minutes: String(pc.minutes), enabled: pc.enabled });
  const [details, setDetails] = useState(false);
  const { busy, message, run } = useAction();

  const save = (event: FormEvent) => {
    event.preventDefault();
    void run(() => api(`/host/pcs/${encodeURIComponent(pc.agent)}`, 'PUT', {
      name: form.name, price: Number(form.price), minutes: Number(form.minutes), enabled: form.enabled,
    }), 'Đã lưu cấu hình').then((ok) => ok && onChange());
  };
  const command = (name: 'network-test' | 'refresh', done: string) =>
    void run(() => api(`/host/pcs/${encodeURIComponent(pc.agent)}/${name}`, 'POST'), done);
  const clean = () => void run(() => api(`/host/pcs/${encodeURIComponent(pc.agent)}/clean`, 'POST', { attempt: pc.lease?.attempt }),
    'Đã xác nhận desktop sạch, PC quay lại danh sách cho thuê').then((ok) => ok && onChange());

  return (
    <Section title={pc.name} actions={<Badge state={pc.state}>{stateLabel(pc.state)}</Badge>}>
      <p className="specs">{[pc.cpu, pc.gpu, pc.ram_mb ? `${Math.round(pc.ram_mb / 1024)} GB RAM` : ''].filter(Boolean).join(' · ')}</p>
      {pc.advice && <p className="notice warn"><strong>{pc.status}:</strong> {pc.advice}</p>}
      {pc.lease && (
        <p className="lease">
          {phaseLabel(pc.lease.phase)}{pc.lease.phase === 'running' && ` — hết hạn ${formatTime(pc.lease.until)}`}
          {pc.lease.phase === 'dirty' && <button disabled={busy} onClick={clean}>Xác nhận đã khôi phục desktop sạch</button>}
        </p>
      )}
      <form className="grid-form" onSubmit={save}>
        <label>Tên hiển thị<input required maxLength={100} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
        <label>Giá (VND/giờ)<input type="number" required min={0} step="any" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} /></label>
        <label>Lượt thử (phút)<input type="number" required min={1} max={1440} step={1} value={form.minutes} onChange={(e) => setForm({ ...form, minutes: e.target.value })} /></label>
        <label className="check"><input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} /> Mở cho thuê</label>
        <button disabled={busy}>Lưu</button>
      </form>
      <p className="hint">Giá hiện tại {formatVnd(pc.price)}/giờ. Đổi thời lượng thử chỉ áp dụng cho lượt cấp sau.</p>
      <div className="row">
        <button className="ghost" disabled={busy || !pc.online} onClick={() => command('network-test', 'Đã gửi lệnh test mạng')}>Test mạng</button>
        <button className="ghost" disabled={busy || !pc.online} onClick={() => command('refresh', 'Đã yêu cầu kiểm tra lại Sunshine')}>Kiểm tra lại Sunshine</button>
        <button className="ghost" onClick={() => setDetails(!details)}>{details ? 'Ẩn giám sát' : 'Giám sát'}</button>
      </div>
      <Notice message={message} />
      <dl className="facts">
        <dt>Đường kết nối</dt><dd>{connectLabels[pc.connect_mode] ?? '—'}</dd>
        <dt>Agent</dt><dd>{pc.agent_version || '—'}</dd>
        <dt>Sunshine</dt><dd>{pc.sunshine_version || '—'}</dd>
        <dt>Lần cuối thấy</dt><dd>{formatTime(pc.last_seen * 1000)}</dd>
      </dl>
      {details && <Monitoring agent={pc.agent} />}
    </Section>
  );
}

function Monitoring({ agent }: { agent: string }) {
  const id = encodeURIComponent(agent);
  const metrics = usePoll(() => api<Metric[]>(`/host/pcs/${id}/metrics?hours=6`), 30_000);
  const network = usePoll(() => api<Network[]>(`/host/pcs/${id}/network`), 60_000);
  const [table, setTable] = useState(false);
  const rows = metrics.data ?? [];
  const series = (key: keyof Metric) => rows.map((row) => ({ time: row.time, value: row[key] as number | null }));

  return (
    <div className="monitoring">
      <div className="charts">
        <LineChart title="CPU" unit="%" max={100} points={series('cpu_pct')} />
        <LineChart title="GPU" unit="%" max={100} points={series('gpu_util')} />
        <LineChart title="RTT tới server" unit=" ms" points={series('rtt_avg_ms')} />
      </div>
      <button className="ghost" onClick={() => setTable(!table)}>{table ? 'Ẩn bảng số liệu' : 'Xem bảng số liệu'}</button>
      {table && (
        <table>
          <thead><tr><th>Thời điểm</th><th>CPU %</th><th>GPU %</th><th>RTT ms</th><th>Idle (giây)</th></tr></thead>
          <tbody>{rows.slice(-30).reverse().map((row) => (
            <tr key={row.time}><td>{row.time}</td><td>{row.cpu_pct ?? '—'}</td><td>{row.gpu_util ?? '—'}</td><td>{row.rtt_avg_ms ?? '—'}</td><td>{row.idle_sec ?? '—'}</td></tr>
          ))}</tbody>
        </table>
      )}
      <h3>Test mạng gần nhất</h3>
      {!network.data?.length ? <Empty>Chưa có kết quả test mạng.</Empty> : (
        <table>
          <thead><tr><th>Thời điểm</th><th>IP / nhà mạng</th><th>NAT</th><th>Tải xuống</th><th>Tải lên</th><th>Ping</th></tr></thead>
          <tbody>{network.data.slice(0, 5).map((row) => (
            <tr key={row.time}><td>{row.time}</td><td>{row.public_ip} {row.isp}</td><td>{row.nat_mapping || '—'}</td>
              <td>{row.down_mbps ?? '—'} Mbps</td><td>{row.up_mbps ?? '—'} Mbps</td><td>{row.ping_ms ?? '—'} ms</td></tr>
          ))}</tbody>
        </table>
      )}
    </div>
  );
}

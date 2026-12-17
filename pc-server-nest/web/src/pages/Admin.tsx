import { FormEvent, useState } from 'react';
import { api } from '../api';
import { formatTime, phaseLabel, requestId, sessionLabel, stateLabel, validDiscordId } from '../lib/format';
import { Badge, Empty, Notice, Section, useAction, usePoll } from '../ui';
import type { Pc } from './Host';
import { ChangePasswordForm } from './Password';

interface Users {
  renters: Array<{ discord_id: string; renter: string; grants: number; client_login_expires: number | null }>;
  owners: Array<{ discord_id: string; pcs: number }>;
  legacy: string[];
  admins: Array<{ discord_id: string; added_by: string; created: number }>;
}
interface Agent { agent_id: string; hostname: string; version: string; host_stage: string; connect_mode: string; last_seen: number; online: boolean; pilot: boolean }
interface Grant { discord_id: string; agent: string; name: string; minutes: number; attempt: string | null; deadline: number; wait_until: number }
interface Session { attempt: string; agent: string; name: string; discord_id: string; minutes: number; wait_until: number; deadline: number; phase: string; until_ms: number }
interface Event { source: string; kind: string; detail: string; at_ms: number }

const tabs = [['users', 'Người dùng'], ['fleet', 'Đội máy'], ['grants', 'Lượt thử'], ['sessions', 'Phiên']] as const;
type Tab = typeof tabs[number][0];

export function AdminPage({ local }: { local: boolean }) {
  const [tab, setTab] = useState<Tab>('sessions');
  return (
    <>
      <h1>Quản trị</h1>
      <nav className="tabs" role="tablist">
        {tabs.map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'tab active' : 'tab'} onClick={() => setTab(id)}>{label}</button>
        ))}
        <span className="spacer" />
        <a href="/admin/logs">Log server</a><a href="/admin/logs/devices">Log thiết bị</a><a href="/admin/updates">Cập nhật</a>
      </nav>
      {tab === 'users' && <UsersTab local={local} />}
      {tab === 'fleet' && <FleetTab />}
      {tab === 'grants' && <GrantsTab />}
      {tab === 'sessions' && <SessionsTab />}
    </>
  );
}

function UsersTab({ local }: { local: boolean }) {
  const { data, error, refresh } = usePoll(() => api<Users>('/admin/users'), 30_000);
  const [discord, setDiscord] = useState('');
  const [legacy, setLegacy] = useState('');
  const [invalid, setInvalid] = useState(false);
  const { busy, message, run } = useAction();

  const invite = (role: 'renter' | 'owner' | 'admin') => (event?: FormEvent) => {
    event?.preventDefault();
    setInvalid(!validDiscordId(discord));
    if (!validDiscordId(discord)) return;
    if (role === 'admin' && !confirm(`Cấp toàn quyền quản trị cho ${discord.trim()}? Người này thêm/bỏ được quản trị khác.`)) return;
    const request = role === 'admin'
      ? () => api('/admin/admins', 'POST', { discord: discord.trim() })
      : () => api('/admin/invites', 'POST', { discord: discord.trim(), role, legacy: role === 'renter' ? legacy : '' });
    const done = { renter: 'Đã mời người thuê', owner: 'Đã mời chủ máy', admin: 'Đã thêm quản trị' }[role];
    void run(request, done).then((ok) => { if (ok) { setDiscord(''); refresh(); } });
  };
  const revoke = (id: string) => confirm(`Thu hồi quyền thuê của ${id} và ngắt phiên đang chạy?`) &&
    void run(() => api('/admin/revoke', 'POST', { discord: id }), 'Đã thu hồi quyền thuê').then(refresh);
  const removeOwner = (id: string) => confirm(`Bỏ vai trò chủ máy của ${id}? PC đã liên kết vẫn giữ chủ cũ.`) &&
    void run(() => api(`/admin/owners/${id}`, 'DELETE'), 'Đã bỏ vai trò chủ máy').then(refresh);
  const removeAdmin = (id: string) => confirm(`Bỏ quyền quản trị của ${id}?`) &&
    void run(() => api(`/admin/admins/${id}`, 'DELETE'), 'Đã bỏ quyền quản trị').then(refresh);

  return (
    <>
      {error && <p className="notice error">{error}</p>}
      <Section title="Mời người dùng">
        <form className="grid-form" onSubmit={invite('renter')}>
          <label>Discord user ID<input required inputMode="numeric" pattern="[1-9][0-9]{0,19}" maxLength={20} value={discord}
            onChange={(e) => setDiscord(e.target.value)} /></label>
          {!!data?.legacy.length && (
            <label>Liên kết người thuê cũ<select value={legacy} onChange={(e) => setLegacy(e.target.value)}>
              <option value="">Tạo người thuê mới</option>{data.legacy.map((id) => <option key={id} value={id}>{id}</option>)}
            </select></label>
          )}
          <button disabled={busy}>Mời người thuê</button>
          <button type="button" className="ghost" disabled={busy} onClick={() => invite('owner')()}>Mời chủ máy</button>
          <button type="button" className="ghost" disabled={busy} onClick={() => invite('admin')()}>Thêm quản trị</button>
        </form>
        <p className="hint">Discord user ID lấy trong Discord: Cài đặt → Nâng cao → bật Chế độ nhà phát triển, rồi chuột phải vào tên → Sao chép ID.</p>
        {invalid ? <p className="notice error">Discord user ID không hợp lệ</p> : <Notice message={message} />}
      </Section>
      <Section title="Người thuê">
        {!data ? <Empty>Đang tải…</Empty> : data.renters.length === 0 ? <Empty>Chưa mời người thuê nào.</Empty> : (
          <table>
            <thead><tr><th>Discord ID</th><th>Lượt đã cấp</th><th>Đăng nhập app đến</th><th /></tr></thead>
            <tbody>{data.renters.map((r) => (
              <tr key={r.discord_id}><td>{r.discord_id}</td><td>{r.grants}</td><td>{r.client_login_expires ? formatTime(r.client_login_expires * 1000) : '—'}</td>
                <td><button className="danger" disabled={busy} onClick={() => revoke(r.discord_id)}>Thu hồi</button></td></tr>
            ))}</tbody>
          </table>
        )}
      </Section>
      <Section title="Chủ máy">
        {!data ? <Empty>Đang tải…</Empty> : data.owners.length === 0 ? <Empty>Chưa mời chủ máy nào.</Empty> : (
          <table>
            <thead><tr><th>Discord ID</th><th>Số PC</th><th /></tr></thead>
            <tbody>{data.owners.map((o) => (
              <tr key={o.discord_id}><td>{o.discord_id}</td><td>{o.pcs}</td>
                <td><button className="ghost" disabled={busy} onClick={() => removeOwner(o.discord_id)}>Bỏ vai trò</button></td></tr>
            ))}</tbody>
          </table>
        )}
      </Section>
      <Section title="Quản trị">
        {!data ? <Empty>Đang tải…</Empty> : data.admins.length === 0 ? <Empty>Chưa có quản trị nào.</Empty> : (
          <table>
            <thead><tr><th>Discord ID</th><th>Thêm bởi</th><th>Từ</th><th /></tr></thead>
            <tbody>{data.admins.map((a) => (
              <tr key={a.discord_id}><td>{a.discord_id}</td><td>{a.added_by.replace(/^local:/, 'tài khoản ') || '—'}</td>
                <td>{formatTime(a.created * 1000)}</td>
                <td><button className="ghost" disabled={busy} onClick={() => removeAdmin(a.discord_id)}>Bỏ quyền</button></td></tr>
            ))}</tbody>
          </table>
        )}
        <p className="hint">Quản trị Discord thêm ở ô phía trên. Tài khoản quản trị username/password (mặc định <code>admin</code>) luôn vào được trang này; quên mật khẩu thì chạy <code>reset-admin-password</code> trên server.</p>
      </Section>
      {local && (
        <Section title="Mật khẩu tài khoản quản trị">
          <ChangePasswordForm />
        </Section>
      )}
    </>
  );
}

function FleetTab() {
  const { data, error } = usePoll(() => api<{ pcs: Pc[]; agents: Agent[] }>('/admin/pcs'), 10_000);
  const { busy, message, run } = useAction();
  const command = (agent: string, name: 'network-test' | 'refresh') =>
    void run(() => api(`/admin/pcs/${encodeURIComponent(agent)}/${name}`, 'POST'), 'Đã gửi lệnh tới ' + agent);
  const others = data?.agents.filter((agent) => !agent.pilot) ?? [];

  return (
    <>
      {error && <p className="notice error">{error}</p>}
      <Notice message={message} />
      <Section title="PC pilot">
        {!data ? <Empty>Đang tải…</Empty> : data.pcs.length === 0 ? <Empty>Chưa có PC pilot nào đăng ký.</Empty> : (
          <table>
            <thead><tr><th>Máy</th><th>Chủ máy</th><th>Trạng thái</th><th>Lý do</th><th>Phiên</th><th>Cho thuê</th><th /></tr></thead>
            <tbody>{data.pcs.map((pc) => (
              <tr key={pc.agent}><td>{pc.name}<br /><small>{pc.agent}</small></td><td>{pc.owner || '—'}</td>
                <td><Badge state={pc.state}>{stateLabel(pc.state)}</Badge></td><td>{pc.advice || '—'}</td>
                <td>{pc.lease ? phaseLabel(pc.lease.phase) : '—'}</td><td>{pc.enabled ? `${pc.minutes} phút thử` : 'Tắt'}</td>
                <td className="actions"><button className="ghost" disabled={busy || !pc.online} onClick={() => command(pc.agent, 'network-test')}>Test mạng</button>
                  <button className="ghost" disabled={busy || !pc.online} onClick={() => command(pc.agent, 'refresh')}>Kiểm tra Sunshine</button></td></tr>
            ))}</tbody>
          </table>
        )}
      </Section>
      <Section title="Agent khác (chưa đăng ký pilot)">
        {others.length === 0 ? <Empty>Không có.</Empty> : (
          <table>
            <thead><tr><th>Máy</th><th>Kết nối</th><th>Trạng thái host</th><th>Đường vào</th><th>Phiên bản</th></tr></thead>
            <tbody>{others.map((agent) => (
              <tr key={agent.agent_id}><td>{agent.hostname || agent.agent_id}</td><td>{agent.online ? 'Online' : 'Offline'}</td>
                <td>{agent.host_stage || '—'}</td><td>{agent.connect_mode || '—'}</td><td>{agent.version || '—'}</td></tr>
            ))}</tbody>
          </table>
        )}
      </Section>
    </>
  );
}

function GrantsTab() {
  const grants = usePoll(() => api<Grant[]>('/admin/grants'), 30_000);
  const users = usePoll(() => api<Users>('/admin/users'), 60_000);
  const fleet = usePoll(() => api<{ pcs: Pc[]; agents: Agent[] }>('/admin/pcs'), 60_000);
  const [form, setForm] = useState({ discord: '', agent: '', minutes: '' });
  const [request, setRequest] = useState(() => requestId());
  const { busy, message, run } = useAction();
  const now = Date.now();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(() => api('/admin/grants', 'POST', {
      discord: form.discord, agent: form.agent, request, minutes: form.minutes ? Number(form.minutes) : undefined,
    }), 'Đã cấp lượt thử').then((ok) => { if (ok) { setRequest(requestId()); grants.refresh(); } });
  };

  return (
    <>
      <Section title="Cấp lượt thử">
        {!users.data?.renters.length ? <Empty>Mời một người thuê để cấp lượt thử.</Empty>
          : !fleet.data?.pcs.length ? <Empty>Chưa có PC pilot đăng ký.</Empty> : (
          <form className="grid-form" onSubmit={submit}>
            <label>Người thuê<select required value={form.discord} onChange={(e) => setForm({ ...form, discord: e.target.value })}>
              <option value="" disabled>Chọn</option>{users.data.renters.map((r) => <option key={r.discord_id}>{r.discord_id}</option>)}
            </select></label>
            <label>PC<select required value={form.agent} onChange={(e) => setForm({ ...form, agent: e.target.value })}>
              <option value="" disabled>Chọn</option>{fleet.data.pcs.map((pc) => <option key={pc.agent} value={pc.agent}>{pc.name} ({pc.agent})</option>)}
            </select></label>
            <label>Thời lượng (phút)<input type="number" min={1} max={1440} step={1} placeholder="Theo PC" value={form.minutes}
              onChange={(e) => setForm({ ...form, minutes: e.target.value })} /></label>
            <button disabled={busy}>Cấp lượt thử</button>
          </form>
        )}
        <Notice message={message} />
      </Section>
      <Section title="Lượt đã cấp">
        {!grants.data ? <Empty>Đang tải…</Empty> : grants.data.length === 0 ? <Empty>Chưa cấp lượt thử.</Empty> : (
          <table>
            <thead><tr><th>Người thuê</th><th>PC</th><th>Thời lượng</th><th>Trạng thái</th><th>Hết hạn</th></tr></thead>
            <tbody>{grants.data.map((g) => (
              <tr key={g.discord_id + g.agent}><td>{g.discord_id}</td><td>{g.name}</td><td>{g.minutes} phút</td>
                <td>{sessionLabel({ deadline: g.deadline, wait_until: g.wait_until, phase: '' }, now)}</td><td>{formatTime(g.deadline)}</td></tr>
            ))}</tbody>
          </table>
        )}
      </Section>
    </>
  );
}

function SessionsTab() {
  const { data, error, refresh } = usePoll(() => api<Session[]>('/admin/sessions'), 5_000);
  const [open, setOpen] = useState<string>();
  const { busy, message, run } = useAction();
  const now = Date.now();
  const stop = (attempt: string) => confirm('Ngắt phiên này? Host sẽ ngắt stream và dọn máy.') &&
    void run(() => api(`/admin/sessions/${attempt}/stop`, 'POST'), 'Đã gửi lệnh ngắt').then(refresh);

  return (
    <>
      {error && <p className="notice error">{error}</p>}
      <Notice message={message} />
      <Section title="Phiên thuê">
        {!data ? <Empty>Đang tải…</Empty> : data.length === 0 ? <Empty>Chưa có phiên nào.</Empty> : (
          <table>
            <thead><tr><th>Mã</th><th>PC</th><th>Người thuê</th><th>Trạng thái</th><th>Hạn</th><th /></tr></thead>
            <tbody>{data.map((s) => (
              <tr key={s.attempt}>
                <td><button className="link" onClick={() => setOpen(open === s.attempt ? undefined : s.attempt)}><code>{s.attempt.slice(0, 12)}</code></button></td>
                <td>{s.name}</td><td>{s.discord_id || '(đã thu hồi)'}</td><td>{sessionLabel(s, now)}</td>
                <td>{formatTime(s.deadline || s.until_ms)}</td>
                <td>{['arming', 'armed', 'committing', 'running'].includes(s.phase) &&
                  <button className="danger" disabled={busy} onClick={() => stop(s.attempt)}>Ngắt</button>}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </Section>
      {open && <Timeline attempt={open} />}
    </>
  );
}

const sourceLabels: Record<string, string> = { server: 'Server', host: 'Host', client: 'Client', owner: 'Chủ máy', admin: 'Quản trị' };

function Timeline({ attempt }: { attempt: string }) {
  const { data } = usePoll(() => api<Event[]>(`/admin/attempts/${attempt}/events`), 5_000);
  const start = data?.[0]?.at_ms ?? 0;
  return (
    <Section title={`Timeline lần kết nối ${attempt.slice(0, 12)}`}>
      {!data ? <Empty>Đang tải…</Empty> : data.length === 0 ? <Empty>Chưa có sự kiện.</Empty> : (
        <ol className="timeline">
          {data.map((event, i) => (
            <li key={i}><time>{formatTime(event.at_ms)} <small>+{Math.round((event.at_ms - start) / 1000)}s</small></time>
              <span className="source">{sourceLabels[event.source] ?? event.source}</span><span><strong>{event.kind}</strong> {event.detail}</span></li>
          ))}
        </ol>
      )}
      <p className="hint">Mã đầy đủ: <code>{attempt}</code> — dùng để tìm trong log thiết bị.</p>
    </Section>
  );
}

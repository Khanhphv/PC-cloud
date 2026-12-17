import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import Form from '@cloudscape-design/components/form';
import FormField from '@cloudscape-design/components/form-field';
import Input from '@cloudscape-design/components/input';
import Select from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import Tabs from '@cloudscape-design/components/tabs';
import { FormEvent, useState } from 'react';
import { api } from '../api';
import { formatTime, phaseLabel, stateLabel, validDiscordId } from '../lib/format';
import { Badge, DataTable, ErrorText, Notice, Page, Section, useAction, useConfirm, usePoll } from '../ui';
import type { Fleet, Users } from './admin-types';
import { GrantsTab, SessionsTab } from './AdminSessions';
import { ChangePasswordForm } from './Password';

export function AdminPage({ local }: { local: boolean }) {
  const [tab, setTab] = useState('sessions');
  return (
    <Page title="Quản trị">
      <Tabs activeTabId={tab} onChange={({ detail }) => setTab(detail.activeTabId)} tabs={[
        { id: 'sessions', label: 'Phiên', content: <SessionsTab /> },
        { id: 'grants', label: 'Lượt thử', content: <GrantsTab /> },
        { id: 'fleet', label: 'Đội máy', content: <FleetTab /> },
        { id: 'users', label: 'Người dùng', content: <UsersTab local={local} /> },
      ]} />
    </Page>
  );
}

function UsersTab({ local }: { local: boolean }) {
  const { data, error, refresh } = usePoll(() => api<Users>('/admin/users'), 30_000);
  const [discord, setDiscord] = useState('');
  const [legacy, setLegacy] = useState('');
  const [invalid, setInvalid] = useState(false);
  const { busy, message, run, clear } = useAction();
  const { ask, modal } = useConfirm();

  const invite = async (role: 'renter' | 'owner' | 'admin') => {
    const id = discord.trim();
    setInvalid(!validDiscordId(id));
    if (!validDiscordId(id)) return;
    if (role === 'admin' && !await ask('Thêm quản trị',
      `Cấp toàn quyền quản trị cho ${id}? Người này thêm/bỏ được quản trị khác.`, 'Cấp quyền')) return;
    // Chỉ gửi người thuê cũ còn trong danh sách (đã liên kết rồi thì server trả 409).
    const link = role === 'renter' && data?.legacy.includes(legacy) ? legacy : '';
    const request = role === 'admin'
      ? () => api('/admin/admins', 'POST', { discord: id })
      : () => api('/admin/invites', 'POST', { discord: id, role, legacy: link });
    const done = { renter: 'Đã mời người thuê', owner: 'Đã mời chủ máy', admin: 'Đã thêm quản trị' }[role];
    if (await run(request, done)) { setDiscord(''); setLegacy(''); void refresh(); }
  };
  const submit = (event: FormEvent) => { event.preventDefault(); void invite('renter'); };
  const confirmed = async (title: string, text: string, action: string, request: () => Promise<unknown>, done: string) => {
    if (await ask(title, text, action) && await run(request, done)) void refresh();
  };
  const legacyOptions = [{ label: 'Tạo người thuê mới', value: '' }, ...(data?.legacy ?? []).map((id) => ({ label: id, value: id }))];

  return (
    <SpaceBetween size="l">
      {modal}
      <ErrorText>{error}</ErrorText>
      {data?.open_signup && (
        <Alert type="info" header="Đang mở đăng ký tự do">
          Ai đăng nhập Discord cũng thành người thuê và có 1 lượt thử tự động. Người bị thu hồi không tự đăng ký lại được; mời lại để bỏ chặn.
        </Alert>
      )}
      <Section title="Mời người dùng"
        description="Discord user ID lấy trong Discord: Cài đặt → Nâng cao → bật Chế độ nhà phát triển, rồi chuột phải vào tên → Sao chép ID.">
        <form onSubmit={submit}>
          <Form actions={
            <SpaceBetween direction="horizontal" size="xs">
              <Button formAction="none" disabled={busy} onClick={() => void invite('admin')}>Thêm quản trị</Button>
              <Button formAction="none" disabled={busy} onClick={() => void invite('owner')}>Mời chủ máy</Button>
              <Button variant="primary" formAction="submit" loading={busy}>Mời người thuê</Button>
            </SpaceBetween>
          }>
            <SpaceBetween size="m" direction="horizontal">
              <FormField label="Discord user ID" errorText={invalid ? 'Discord user ID không hợp lệ' : undefined}>
                <Input inputMode="numeric" value={discord} invalid={invalid}
                  onChange={({ detail }) => { setDiscord(detail.value); setInvalid(false); }} />
              </FormField>
              {!!data?.legacy.length && (
                <FormField label="Liên kết người thuê cũ">
                  <Select options={legacyOptions} selectedOption={legacyOptions.find((o) => o.value === legacy) ?? legacyOptions[0]}
                    onChange={({ detail }) => setLegacy(detail.selectedOption.value ?? '')} />
                </FormField>
              )}
            </SpaceBetween>
          </Form>
        </form>
      </Section>
      <Notice message={message} onDismiss={clear} />
      <DataTable title="Người thuê" items={data?.renters} trackBy="discord_id" empty="Chưa mời người thuê nào." columns={[
        { id: 'id', header: 'Discord ID', cell: (r) => r.discord_id, sortingField: 'discord_id' },
        { id: 'grants', header: 'Lượt đã cấp', cell: (r) => r.grants, sortingField: 'grants' },
        { id: 'login', header: 'Đăng nhập app đến', cell: (r) => r.client_login_expires ? formatTime(r.client_login_expires * 1000) : '—' },
        { id: 'act', header: '', cell: (r) => (
          <Button variant="inline-link" disabled={busy} onClick={() => void confirmed('Thu hồi quyền thuê',
            `Thu hồi quyền thuê của ${r.discord_id} và ngắt phiên đang chạy?` +
              (data?.open_signup ? ' Người này sẽ không tự đăng ký lại được cho tới khi được mời lại.' : ''), 'Thu hồi',
            () => api('/admin/revoke', 'POST', { discord: r.discord_id }), 'Đã thu hồi quyền thuê')}>Thu hồi</Button>
        ) },
      ]} />
      <DataTable title="Chủ máy" items={data?.owners} trackBy="discord_id" empty="Chưa mời chủ máy nào." columns={[
        { id: 'id', header: 'Discord ID', cell: (o) => o.discord_id, sortingField: 'discord_id' },
        { id: 'pcs', header: 'Số PC', cell: (o) => o.pcs, sortingField: 'pcs' },
        { id: 'act', header: '', cell: (o) => (
          <Button variant="inline-link" disabled={busy} onClick={() => void confirmed('Bỏ vai trò chủ máy',
            `Bỏ vai trò chủ máy của ${o.discord_id}? Mọi PC của người này bị gỡ (ngừng cho thuê, về chưa kích hoạt) và tài khoản không tự kích hoạt lại được cho tới khi được mời lại.`, 'Bỏ vai trò',
            () => api(`/admin/owners/${o.discord_id}`, 'DELETE'), 'Đã bỏ vai trò chủ máy')}>Bỏ vai trò</Button>
        ) },
      ]} />
      <DataTable title="Quản trị" items={data?.admins} trackBy="discord_id" empty="Chưa có quản trị Discord nào."
        description={<>Tài khoản username/password (mặc định <code>admin</code>) luôn vào được trang này; quên mật khẩu thì chạy <code>reset-admin-password</code> trên server.</>}
        columns={[
          { id: 'id', header: 'Discord ID', cell: (a) => a.discord_id, sortingField: 'discord_id' },
          { id: 'by', header: 'Thêm bởi', cell: (a) => a.added_by.replace(/^local:/, 'tài khoản ') || '—' },
          { id: 'from', header: 'Từ', cell: (a) => formatTime(a.created * 1000), sortingField: 'created' },
          { id: 'act', header: '', cell: (a) => (
            <Button variant="inline-link" disabled={busy} onClick={() => void confirmed('Bỏ quyền quản trị',
              `Bỏ quyền quản trị của ${a.discord_id}?`, 'Bỏ quyền',
              () => api(`/admin/admins/${a.discord_id}`, 'DELETE'), 'Đã bỏ quyền quản trị')}>Bỏ quyền</Button>
          ) },
        ]} />
      {local && (
        <Section title="Mật khẩu tài khoản quản trị">
          <ChangePasswordForm />
        </Section>
      )}
    </SpaceBetween>
  );
}

function FleetTab() {
  const { data, error, refresh } = usePoll(() => api<Fleet>('/admin/pcs'), 10_000);
  const { busy, message, run, clear } = useAction();
  const { ask, modal } = useConfirm();
  const release = async (agent: string, name: string) => {
    if (!await ask('Gỡ máy', `Gỡ ${name} (${agent}) khỏi chủ máy hiện tại? PC ngừng cho thuê, agent bị ngắt tới khi có người kích hoạt lại trên tray.`, 'Gỡ máy')) return;
    if (await run(() => api(`/admin/pcs/${encodeURIComponent(agent)}`, 'DELETE'), 'Đã gỡ ' + agent)) refresh();
  };
  const command = (agent: string, name: 'network-test' | 'refresh') =>
    void run(() => api(`/admin/pcs/${encodeURIComponent(agent)}/${name}`, 'POST'), 'Đã gửi lệnh tới ' + agent);
  const others = data?.agents.filter((agent) => !agent.pilot);

  return (
    <SpaceBetween size="l">
      {modal}
      <ErrorText>{error}</ErrorText>
      <Notice message={message} onDismiss={clear} />
      <DataTable title="PC pilot" items={data?.pcs} trackBy="agent" empty="Chưa có PC pilot nào đăng ký." columns={[
        { id: 'name', header: 'Máy', sortingField: 'name', cell: (pc) => <>{pc.name}<Box fontSize="body-s" color="text-body-secondary">{pc.agent}</Box></> },
        { id: 'owner', header: 'Chủ máy', cell: (pc) => pc.owner || '—', sortingField: 'owner' },
        { id: 'state', header: 'Trạng thái', cell: (pc) => <Badge state={pc.state}>{stateLabel(pc.state)}</Badge>, sortingField: 'state' },
        { id: 'advice', header: 'Lý do', cell: (pc) => pc.advice || '—' },
        { id: 'lease', header: 'Phiên', cell: (pc) => pc.lease ? phaseLabel(pc.lease.phase) : '—' },
        { id: 'enabled', header: 'Cho thuê', cell: (pc) => pc.enabled ? `${pc.minutes} phút thử` : 'Tắt' },
        { id: 'act', header: 'Lệnh', cell: (pc) => (
          <SpaceBetween direction="horizontal" size="xs">
            <Button variant="inline-link" disabled={busy || !pc.online} onClick={() => command(pc.agent, 'network-test')}>Test mạng</Button>
            <Button variant="inline-link" disabled={busy || !pc.online} onClick={() => command(pc.agent, 'refresh')}>Kiểm tra Sunshine</Button>
            {pc.owner && <Button variant="inline-link" disabled={busy || !!pc.lease} onClick={() => void release(pc.agent, pc.name)}>Gỡ máy</Button>}
          </SpaceBetween>
        ) },
      ]} />
      <DataTable title="Agent khác (chưa đăng ký pilot)" items={others} trackBy="agent_id" empty="Không có." columns={[
        { id: 'host', header: 'Máy', cell: (a) => a.hostname || a.agent_id, sortingField: 'hostname' },
        { id: 'online', header: 'Kết nối', cell: (a) => <StatusIndicator type={a.online ? 'success' : 'stopped'}>{a.online ? 'Online' : 'Offline'}</StatusIndicator> },
        { id: 'stage', header: 'Trạng thái host', cell: (a) => a.host_stage || '—', sortingField: 'host_stage' },
        { id: 'mode', header: 'Đường vào', cell: (a) => a.connect_mode || '—' },
        { id: 'version', header: 'Phiên bản', cell: (a) => a.version || '—', sortingField: 'version' },
      ]} />
    </SpaceBetween>
  );
}

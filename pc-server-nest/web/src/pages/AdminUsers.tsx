import { Button, Collapse, Group, Select, SimpleGrid, TextInput } from '@mantine/core';
import { FormEvent, useState } from 'react';
import { api } from '../api';
import { Icon } from '../icons';
import { formatTime, shortId, validDiscordId } from '../lib/format';
import { Callout, CopyId, DangerLink, DataTable, ErrorText, Notice, Page, Pill, Section, useAction, useConfirm, usePoll } from '../ui';
import type { Users } from './admin-types';
import { ChangePasswordForm } from './Password';

const day = (seconds: number) => new Date(seconds * 1000).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });

export function UsersPage({ local }: { local: boolean }) {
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
    if (await ask(title, text, action, true) && await run(request, done)) void refresh();
  };

  return (
    <Page title="Người dùng" description="Mời theo Discord ID, thu hồi quyền thuê, quản lý chủ máy và quản trị."
      actions={data && <Pill tone={data.open_signup ? 'blue' : 'gray'} dot={false}>Đăng ký tự do: {data.open_signup ? 'bật' : 'tắt'}</Pill>}>
      {modal}
      <ErrorText>{error}</ErrorText>
      {data?.open_signup && (
        <Callout tone="blue" title="Đang mở đăng ký tự do">
          Ai đăng nhập Discord cũng thành người thuê và có 1 lượt thử tự động. Người bị thu hồi không tự đăng ký lại được; mời lại để bỏ chặn.
        </Callout>
      )}
      <Section title="Mời người dùng"
        description="Discord user ID lấy trong Discord: Cài đặt → Nâng cao → bật Chế độ nhà phát triển, rồi chuột phải vào tên → Sao chép ID.">
        <form onSubmit={submit}>
          <Group align="flex-end" gap="sm">
            <TextInput label="Discord user ID" placeholder="VD 663014925117702144" w={260} inputMode="numeric" value={discord}
              error={invalid ? 'Discord user ID không hợp lệ' : undefined}
              onChange={(event) => { setDiscord(event.currentTarget.value); setInvalid(false); }} />
            {!!data?.legacy.length && (
              <Select label="Liên kết người thuê cũ" w={240} allowDeselect={false} value={data.legacy.includes(legacy) ? legacy : ''}
                onChange={(value) => setLegacy(value ?? '')}
                data={[{ value: '', label: 'Tạo người thuê mới' }, ...data.legacy.map((id) => ({ value: id, label: id }))]} />
            )}
            <Group gap="xs" ml="auto">
              <Button variant="default" disabled={busy} onClick={() => void invite('admin')}>Thêm quản trị</Button>
              <Button variant="default" disabled={busy} onClick={() => void invite('owner')}>Mời chủ máy</Button>
              <Button type="submit" loading={busy} leftSection={<Icon name="plus" size={16} />}>Mời người thuê</Button>
            </Group>
          </Group>
        </form>
      </Section>
      <Notice message={message} onDismiss={clear} />
      <DataTable title="Người thuê" description="Thu hồi sẽ ngắt phiên đang chạy của người đó và chặn phiên mới." filterLabel="Lọc theo Discord ID"
        items={data?.renters} trackBy="discord_id" empty="Chưa mời người thuê nào." columns={[
          { id: 'id', header: 'Discord ID', cell: (r) => <CopyId value={r.discord_id} />, sortingField: 'discord_id' },
          { id: 'grants', header: 'Lượt đã cấp', cell: (r) => r.grants, sortingField: 'grants' },
          { id: 'login', header: 'Đăng nhập app đến', sortingField: 'client_login_expires',
            cell: (r) => r.client_login_expires ? formatTime(r.client_login_expires * 1000) : '—' },
          { id: 'act', header: '', cell: (r) => (
            <DangerLink disabled={busy} onClick={() => void confirmed('Thu hồi quyền thuê',
              `Thu hồi quyền thuê của ${r.discord_id} và ngắt phiên đang chạy?` +
                (data?.open_signup ? ' Người này sẽ không tự đăng ký lại được cho tới khi được mời lại.' : ''), 'Thu hồi',
              () => api('/admin/revoke', 'POST', { discord: r.discord_id }), 'Đã thu hồi quyền thuê')}>Thu hồi</DangerLink>
          ) },
        ]} />
      <SimpleGrid cols={{ base: 1, lg: 2 }} style={{ alignItems: 'start' }}>
        <DataTable title="Chủ máy" description="Bỏ vai trò sẽ gỡ mọi PC của người đó về trạng thái chưa kích hoạt." filter={false}
          items={data?.owners} trackBy="discord_id" empty="Chưa có chủ máy nào." columns={[
            { id: 'id', header: 'Discord ID', cell: (o) => <CopyId value={o.discord_id} />, sortingField: 'discord_id' },
            { id: 'pcs', header: 'Số PC', cell: (o) => o.pcs, sortingField: 'pcs' },
            { id: 'act', header: '', cell: (o) => (
              <DangerLink disabled={busy} onClick={() => void confirmed('Bỏ vai trò chủ máy',
                `Bỏ vai trò chủ máy của ${o.discord_id}? Mọi PC của người này bị gỡ (ngừng cho thuê, về chưa kích hoạt) và tài khoản không tự kích hoạt lại được cho tới khi được mời lại.`, 'Bỏ vai trò',
                () => api(`/admin/owners/${o.discord_id}`, 'DELETE'), 'Đã bỏ vai trò chủ máy')}>Bỏ vai trò</DangerLink>
            ) },
          ]} />
        <DataTable title="Quản trị" filter={false} items={data?.admins} trackBy="discord_id" empty="Chưa có quản trị Discord nào."
          description={<>Tài khoản mật khẩu <code>admin</code> luôn vào được; quên mật khẩu thì chạy <code>reset-admin-password</code> trên server.</>}
          columns={[
            { id: 'id', header: 'Discord ID', cell: (a) => <CopyId value={a.discord_id} />, sortingField: 'discord_id' },
            { id: 'by', header: 'Thêm bởi', cell: (a) => a.added_by.startsWith('local:') ? 'tài khoản ' + a.added_by.slice(6)
              : a.added_by ? <span title={a.added_by}>{shortId(a.added_by)}</span> : '—' },
            { id: 'from', header: 'Từ', cell: (a) => day(a.created), sortingField: 'created' },
            { id: 'act', header: '', cell: (a) => (
              <DangerLink disabled={busy} onClick={() => void confirmed('Bỏ quyền quản trị', `Bỏ quyền quản trị của ${a.discord_id}?`, 'Bỏ quyền',
                () => api(`/admin/admins/${a.discord_id}`, 'DELETE'), 'Đã bỏ quyền quản trị')}>Bỏ quyền</DangerLink>
            ) },
          ]} />
      </SimpleGrid>
      {local && <PasswordSection />}
    </Page>
  );
}

function PasswordSection() {
  const [open, setOpen] = useState(false);
  return (
    <Section title="Mật khẩu tài khoản quản trị" description="Chỉ hiện khi đăng nhập bằng tài khoản mật khẩu."
      actions={<Button variant="default" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Đóng' : 'Đổi mật khẩu'}</Button>}>
      <Collapse expanded={open}><ChangePasswordForm /></Collapse>
    </Section>
  );
}

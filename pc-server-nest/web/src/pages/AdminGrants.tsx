import { Button, Group, NumberInput, SegmentedControl, Select, Stack, Text, TextInput, Title } from '@mantine/core';
import { FormEvent, useState } from 'react';
import { api } from '../api';
import { Icon } from '../icons';
import { formatShort, formatTime, requestId, shortId } from '../lib/format';
import { GrantGroup, grantStatus } from '../lib/sessions';
import { filterRows } from '../lib/table';
import { Callout, DangerLink, DataTable, Empty, ErrorText, Notice, Page, Pill, Section, useAction, useConfirm, usePoll } from '../ui';
import type { Fleet, Grant, Users } from './admin-types';

export function GrantsPage() {
  const grants = usePoll(() => api<Grant[]>('/admin/grants'), 10_000);
  const users = usePoll(() => api<Users>('/admin/users'), 60_000);
  const fleet = usePoll(() => api<Fleet>('/admin/pcs'), 60_000);
  const { busy, message, run, clear } = useAction();
  const { ask, modal } = useConfirm();
  const [group, setGroup] = useState<GrantGroup | 'all'>('all');
  const [query, setQuery] = useState('');
  const now = Date.now();
  const count = (wanted: GrantGroup) => grants.data?.filter((g) => grantStatus(g, now).group === wanted).length ?? 0;
  const rows = grants.data && filterRows(grants.data.filter((g) => group === 'all' || grantStatus(g, now).group === group), query);

  const revoke = async (grant: Grant) => {
    if (await ask('Thu lại lượt thử', `Thu lại lượt ${grant.minutes} phút ở ${grant.name} của ${grant.discord_id}?`, 'Thu lại', true) &&
      await run(() => api(`/admin/grants/${grant.discord_id}/${encodeURIComponent(grant.agent)}`, 'DELETE'), 'Đã thu lại lượt thử')) {
      void grants.refresh();
    }
  };

  return (
    <Page title="Lượt thử" description="Cấp lượt dùng thử một PC cho người thuê. Lượt chỉ tính khi đã lên hình.">
      {modal}
      <ErrorText>{grants.error || users.error || fleet.error}</ErrorText>
      {users.data && (users.data.open_signup
        ? <Callout tone="blue" title="Đăng ký tự do đang bật">Mỗi tài khoản Discord mới tự có 1 lượt thử ở máy bất kỳ. Cấp tay ở đây để cho thêm lượt.</Callout>
        : <Callout tone="blue" title="Đăng ký tự do đang tắt">Người thuê chỉ chơi được khi được mời và cấp lượt ở đây.</Callout>)}
      <Section title="Cấp lượt thử">
        {!users.data || !fleet.data ? <Empty>Đang tải…</Empty>
          : !users.data.renters.length ? <Empty>Mời một người thuê ở trang Người dùng để cấp lượt thử.</Empty>
          : !fleet.data.pcs.length ? <Empty>Chưa có PC nào đăng ký cho thuê.</Empty>
          : <GrantForm users={users.data} fleet={fleet.data} busy={busy} run={run} onDone={() => void grants.refresh()} />}
      </Section>
      <Notice message={message} onDismiss={clear} />
      <Stack gap="sm">
        <Group justify="space-between">
          <Title order={2} fz={20}>Lượt đã cấp</Title>
          <Group gap="sm">
            <TextInput w={260} aria-label="Lọc lượt" placeholder="Lọc theo Discord ID, PC…" leftSection={<Icon name="search" size={16} />}
              value={query} onChange={(event) => setQuery(event.currentTarget.value)} />
            <div className="scroll-x">
              <SegmentedControl aria-label="Lọc trạng thái lượt" value={group} onChange={(value) => setGroup(value as GrantGroup | 'all')} data={[
                { value: 'all', label: `Tất cả ${grants.data?.length ?? 0}` }, { value: 'unused', label: `Chưa dùng ${count('unused')}` },
                { value: 'active', label: `Đang dùng ${count('active')}` }, { value: 'used', label: `Đã dùng ${count('used')}` },
              ]} />
            </div>
          </Group>
        </Group>
        <DataTable items={rows} trackBy={(g) => g.discord_id + g.agent} filter={false}
          empty={grants.data?.length ? 'Không có lượt nào khớp.' : 'Chưa cấp lượt thử.'} columns={[
            { id: 'renter', header: 'Người thuê', cell: (g) => <code title={g.discord_id}>{shortId(g.discord_id)}</code>, sortingField: 'discord_id' },
            { id: 'pc', header: 'PC', cell: (g) => <b title={g.agent}>{g.name}</b>, sortingField: 'name' },
            { id: 'minutes', header: 'Thời lượng', cell: (g) => `${g.minutes} phút`, sortingField: 'minutes' },
            { id: 'state', header: 'Trạng thái', cell: (g) => { const s = grantStatus(g, now); return <Pill tone={s.tone} dot={s.group !== 'used'}>{s.label}</Pill>; } },
            { id: 'deadline', header: 'Hết hạn', cell: (g) => <span title={formatTime(g.deadline)}>{formatShort(g.deadline)}</span>, sortingField: 'deadline' },
            { id: 'act', header: '', cell: (g) => grantStatus(g, now).group === 'unused' &&
              <DangerLink disabled={busy} onClick={() => void revoke(g)}>Thu lại</DangerLink> },
          ]} />
      </Stack>
    </Page>
  );
}

function GrantForm({ users, fleet, busy, run, onDone }: {
  users: Users; fleet: Fleet; busy: boolean; run: ReturnType<typeof useAction>['run']; onDone: () => void;
}) {
  const [renter, setRenter] = useState<string | null>(null);
  const [pc, setPc] = useState<string | null>(null);
  const [minutes, setMinutes] = useState<string | number>('');
  // Mã chống gửi trùng: bấm 2 lần cùng một mã thì server chỉ tạo 1 lượt.
  const [request, setRequest] = useState(() => requestId());
  const invalid = minutes !== '' && !(Number.isInteger(Number(minutes)) && Number(minutes) >= 1 && Number(minutes) <= 1440);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!renter || !pc || invalid) return;
    const ok = await run(() => api('/admin/grants', 'POST', {
      discord: renter, agent: pc, request, minutes: minutes === '' ? undefined : Number(minutes),
    }), 'Đã cấp lượt thử');
    if (ok) { setRequest(requestId()); onDone(); }
  };

  return (
    <form onSubmit={(event) => void submit(event)}>
      <Group align="flex-end" gap="sm">
        <Select label="Người thuê" placeholder="Chọn" w={240} searchable nothingFoundMessage="Không có" value={renter} onChange={setRenter}
          data={users.renters.map((r) => r.discord_id)} />
        <Select label="PC" placeholder="Chọn" w={280} searchable nothingFoundMessage="Không có" value={pc} onChange={setPc}
          data={fleet.pcs.map((p) => ({ value: p.agent, label: `${p.name} · ${p.minutes} phút` }))} />
        <NumberInput label="Thời lượng (phút)" placeholder="Theo PC" w={180} min={1} max={1440} allowDecimal={false} allowNegative={false}
          clampBehavior="none" value={minutes} onChange={setMinutes} error={invalid ? 'Từ 1 đến 1440' : undefined} />
        <Button type="submit" loading={busy} disabled={!renter || !pc || invalid} leftSection={<Icon name="plus" size={16} />}>Cấp lượt thử</Button>
      </Group>
      <Text c="dimmed" fz={12} mt="xs">Thời lượng 1–1440 phút, để trống thì theo cấu hình của PC. Bấm 2 lần không tạo 2 lượt.</Text>
    </form>
  );
}

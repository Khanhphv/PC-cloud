import { Button, Group, SegmentedControl, Stack, TextInput } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { useState } from 'react';
import { api } from '../api';
import { Icon } from '../icons';
import { shortId } from '../lib/format';
import { abandoned, countGroups, fleetCsv, Pc, pcGroup, PcGroup, pcReason, pcSpecs, runEach } from '../lib/pcs';
import { filterRows } from '../lib/table';
import { BulkBar, DataTable, ErrorText, Notice, Page, Pill, SidePanel, useConfirm, usePoll } from '../ui';
import type { Fleet } from './admin-types';
import { PcDetails, PcPill } from './PcPanel';

type Filter = 'all' | PcGroup | 'inactive';
type Command = 'network-test' | 'refresh';
const commandNames: Record<Command, string> = { 'network-test': 'Đã gửi lệnh test mạng tới', refresh: 'Đã yêu cầu kiểm tra Sunshine trên' };

export function FleetPage() {
  const { data, error, refresh } = usePoll(() => api<Fleet>('/admin/pcs'), 10_000);
  const { ask, modal } = useConfirm();
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [open, setOpen] = useState<string>();
  const wide = useMediaQuery('(min-width: 1200px)', true, { getInitialValueInEffect: false });
  const now = Date.now();
  const pcs = data?.pcs;
  const counts = pcs && countGroups(pcs);
  const inactive = data?.agents.filter((agent) => !agent.pilot);
  const rows = pcs && filterRows(pcs.filter((pc) => filter === 'all' || pcGroup(pc) === filter), query);
  const selected = pcs?.find((pc) => pc.agent === open);
  // Chỉ thao tác trên PC đang thấy: PC đã chọn rồi bị bộ lọc ẩn đi thì không nhận lệnh.
  const targets = rows?.filter((pc) => picked.has(pc.agent)) ?? [];

  const each = async (list: Pc[], work: (pc: Pc) => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      setMessage(await runEach(list, (i) => work(list[i]), done));
    } finally {
      setBusy(false);
    }
    void refresh();
  };
  const command = (list: Pc[], name: Command) => void each(list, (pc) => api(`/admin/pcs/${encodeURIComponent(pc.agent)}/${name}`, 'POST'), commandNames[name]);
  const release = async (pc: Pc) => {
    if (!await ask('Gỡ máy', `Gỡ ${pc.name} khỏi chủ máy hiện tại? PC ngừng cho thuê, agent bị ngắt tới khi có người kích hoạt lại trên tray.` +
      (pc.lease ? ' PC này chưa được dọn sau phiên thuê gần nhất: chỉ gỡ khi máy đã hỏng hoặc chủ máy không xử lý.' : ''), 'Gỡ máy', true)) return;
    await each([pc], () => api(`/admin/pcs/${encodeURIComponent(pc.agent)}`, 'DELETE'), 'Đã gỡ');
    setOpen(undefined);
  };
  const exportCsv = () => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([fleetCsv([...rows ?? []])], { type: 'text/csv' }));
    link.download = `pc-cloud-doi-may-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  };
  const option = (value: Filter, label: string, count = 0) => ({ value, label: `${label} ${count}` });

  return (
    <Page title="Đội máy" description={pcs && `${pcs.length} PC của ${new Set(pcs.map((pc) => pc.owner).filter(Boolean)).size} chủ máy. Chọn tên máy để xem chi tiết.`}
      actions={<Button variant="default" disabled={!rows?.length || filter === 'inactive'} onClick={exportCsv}>Xuất CSV</Button>}>
      {modal}
      <ErrorText>{error}</ErrorText>
      <Notice message={message} onDismiss={() => setMessage(undefined)} />
      <Group gap="sm">
        <TextInput w={300} maw="100%" aria-label="Lọc PC" placeholder="Lọc theo tên, GPU, chủ máy…" leftSection={<Icon name="search" size={16} />}
          value={query} onChange={(event) => setQuery(event.currentTarget.value)} />
        <div className="scroll-x">
          <SegmentedControl aria-label="Lọc trạng thái" value={filter} onChange={(value) => setFilter(value as Filter)} data={[
            option('all', 'Tất cả', pcs?.length), option('ready', 'Sẵn sàng', counts?.ready), option('renting', 'Đang thuê', counts?.renting),
            option('cleaning', 'Chờ dọn', counts?.cleaning), option('needs_action', 'Cần xử lý', counts?.needs_action),
            option('closed', 'Tắt', counts?.closed), option('offline', 'Offline', counts?.offline),
            ...(inactive?.length ? [option('inactive', 'Chưa đăng ký', inactive.length)] : []),
          ]} />
        </div>
      </Group>
      {filter === 'inactive' ? (
        <DataTable items={inactive && filterRows(inactive, query)} trackBy="agent_id" filter={false} empty="Không có." columns={[
          { id: 'host', header: 'Máy', cell: (a) => <><b>{a.hostname || a.agent_id}</b><br /><code className="sub">{a.agent_id}</code></>, sortingField: 'hostname' },
          { id: 'online', header: 'Kết nối', cell: (a) => <Pill tone={a.online ? 'green' : 'gray'}>{a.online ? 'Online' : 'Offline'}</Pill> },
          { id: 'stage', header: 'Trạng thái host', cell: (a) => a.host_stage || '—', sortingField: 'host_stage' },
          { id: 'mode', header: 'Đường vào', cell: (a) => a.connect_mode || '—' },
          { id: 'version', header: 'Phiên bản', cell: (a) => a.version || '—', sortingField: 'version' },
        ]} />
      ) : (
        <div className="with-panel">
          <Stack gap="sm" className="panel-main">
            <BulkBar count={targets.length} noun="PC" onClear={() => setPicked(new Set())}>
              <Button size="xs" variant="default" disabled={busy} onClick={() => command(targets, 'network-test')}>Test mạng</Button>
              <Button size="xs" variant="default" disabled={busy} onClick={() => command(targets, 'refresh')}>Kiểm tra Sunshine</Button>
            </BulkBar>
            <DataTable items={rows} trackBy="agent" filter={false} selected={open} selection={{ picked, onChange: setPicked, label: (pc) => pc.name }}
              empty={pcs?.length ? 'Không có PC nào khớp.' : 'Chưa có PC nào đăng ký cho thuê.'} columns={[
                { id: 'name', header: 'Máy', sortingField: 'name', cell: (pc) => (
                  <><button type="button" className="link-button" onClick={() => setOpen(pc.agent)}><b>{pc.name}</b></button>
                    <div className="sub">{[pcSpecs(pc), pc.agent_version && 'agent ' + pc.agent_version].filter(Boolean).join(' · ')}</div></>
                ) },
                { id: 'owner', header: 'Chủ máy', sortingField: 'owner', cell: (pc) => pc.owner ? <code title={pc.owner}>{shortId(pc.owner)}</code> : '—' },
                { id: 'state', header: 'Trạng thái', cell: (pc) => <PcPill pc={pc} />, sortingComparator: (a, b) => pcGroup(a).localeCompare(pcGroup(b)) },
                { id: 'reason', header: 'Phiên / lý do', cell: (pc) => pcReason(pc, now) },
              ]} />
          </Stack>
          {selected && (
            <SidePanel title="Chi tiết PC" wide={!!wide} onClose={() => setOpen(undefined)}>
              <PcDetails key={selected.agent} pc={selected} scope="admin">
                <Group gap="xs">
                  <Button disabled={busy || !selected.online || pcGroup(selected) === 'renting'} onClick={() => command([selected], 'refresh')}>Kiểm tra lại Sunshine</Button>
                  <Button variant="default" disabled={busy || !selected.online || pcGroup(selected) === 'renting'} onClick={() => command([selected], 'network-test')}>Test mạng</Button>
                  {selected.owner && <Button variant="outline" color="#c4261b" disabled={busy || (!!selected.lease && !abandoned(selected.lease, now))} onClick={() => void release(selected)}>Gỡ máy</Button>}
                </Group>
              </PcDetails>
            </SidePanel>
          )}
        </div>
      )}
    </Page>
  );
}

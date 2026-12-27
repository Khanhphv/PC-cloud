import { Anchor, Button, Group, SegmentedControl, SimpleGrid, Text, TextInput } from '@mantine/core';
import { useEffect, useState } from 'react';
import { api } from '../api';
import { formatShort } from '../lib/format';
import { compareVersions, countVersions, sourceProblem, validVersion, VersionGroup, versionGroup } from '../lib/versions';
import { follow } from '../shell';
import { Callout, DangerLink, DataTable, ErrorText, Notice, Page, Pill, Section, Stat, Tone, useAction, useConfirm, usePoll } from '../ui';
import type { DownloadInfo, ReleaseInfo, ReleaseSource, UpdateHost, UpdateStatus } from './admin-types';

type Component = 'client' | 'agent';
const componentLabel: Record<Component, string> = { client: 'PC Client', agent: 'PC Agent' };
const jobLabel: Record<string, { label: string; tone: Tone }> = {
  queued: { label: 'Đã xếp hàng', tone: 'blue' }, waiting: { label: 'Chờ máy rảnh', tone: 'blue' }, installing: { label: 'Đang cài', tone: 'blue' },
  installed: { label: 'Đã cài', tone: 'green' }, failed: { label: 'Cập nhật lỗi', tone: 'red' }, cancelled: { label: 'Đã hủy theo chính sách', tone: 'gray' },
};

type Filter = 'all' | VersionGroup;
const groupLabel: Record<VersionGroup, { label: string; tone: Tone }> = {
  latest: { label: 'Mới nhất', tone: 'green' }, outdated: { label: 'Bản cũ', tone: 'yellow' }, below: { label: 'Dưới mức tối thiểu', tone: 'red' },
  failed: { label: 'Cập nhật lỗi', tone: 'red' }, unknown: { label: 'Chưa rõ', tone: 'gray' },
};

// Tình trạng phiên bản app/agent, link tải, chính sách phiên bản tối thiểu và cập nhật agent trên từng máy host.
export function UpdatesPage() {
  const { data, error, refresh } = usePoll(() => api<UpdateStatus>('/admin/updates'), 10_000);
  const { busy, message, run, clear } = useAction();
  const { ask, modal } = useConfirm();
  const [hostFilter, setHostFilter] = useState<Filter>('all');
  const [appFilter, setAppFilter] = useState<Filter>('all');
  const latest = data?.agent.version ?? '';
  const hosts = data?.hosts.map((host) => ({ ...host, group: versionGroup(host.version, data.agent, host.status) }));
  const apps = data?.apps.items.map((app) => ({ ...app, group: versionGroup(app.version, data.client) }));
  const hostCounts = hosts && countVersions(hosts);
  const appCounts = apps && countVersions(apps);

  const update = async (host: UpdateHost, immediate: boolean) => {
    if (immediate && !await ask('Cập nhật ngay', `Cập nhật ${host.hostname || host.id} ngay có thể làm gián đoạn phiên đang chạy trên máy này. Tiếp tục?`, 'Cập nhật ngay', true)) return;
    if (await run(() => api(`/admin/updates/agents/${encodeURIComponent(host.id)}`, 'POST', { immediate }),
      `Đã xếp lịch cập nhật ${host.hostname || host.id}` + (immediate ? ' (ngay)' : ''))) void refresh();
  };

  return (
    <Page title="Cập nhật" description="Phiên bản app và agent đang chạy, link tải trên web, bản tối thiểu bắt buộc và cập nhật agent trên từng máy host.">
      {modal}
      <ErrorText>{error}</ErrorText>
      <Notice message={message} onDismiss={clear} />
      <div className="stats">
        <Stat label="Host ở bản mới nhất" value={hostCounts?.latest} total={hostCounts?.all} hint={latest ? `Agent ${latest}` : 'Chưa biết bản mới nhất'} />
        <Stat label="Host cần cập nhật" value={hostCounts && hostCounts.outdated + hostCounts.below + hostCounts.failed} tone={hostCounts?.failed || hostCounts?.below ? 'red' : 'yellow'}
          hint={hostCounts && `${hostCounts.failed} lỗi · ${hostCounts.below} dưới mức tối thiểu`} />
        <Stat label="App ở bản mới nhất" value={appCounts?.latest} total={appCounts?.all} hint={data?.client.version ? `App ${data.client.version}` : 'Chưa biết bản mới nhất'} />
        <Stat label="App bản cũ" value={appCounts && appCounts.outdated + appCounts.below} tone={appCounts?.below ? 'red' : 'yellow'}
          hint={appCounts && `${appCounts.below} dưới mức tối thiểu · ${appCounts.unknown} chưa rõ`} />
      </div>
      {data && <DownloadsSection source={data.source} fileError={!!(data.client.catalog_error || data.agent.catalog_error)} />}
      <Section title="Phiên bản tối thiểu" description="Để trống để tắt cập nhật bắt buộc. Agent thấp hơn mức này sẽ tự cập nhật khi máy rảnh; app cũ hơn bị buộc cập nhật khi mở.">
        <SimpleGrid cols={{ base: 1, md: 2 }} spacing="lg">
          <PolicyForm component="client" release={data?.client} onSaved={refresh} />
          <PolicyForm component="agent" release={data?.agent} onSaved={refresh} />
        </SimpleGrid>
      </Section>
      <DataTable title="Máy host" items={hosts?.filter((host) => hostFilter === 'all' || host.group === hostFilter)} trackBy="id"
        empty={hosts?.length ? 'Không có máy nào ở nhóm này.' : 'Chưa có máy host nào đăng ký.'} actions={<GroupFilter label="Lọc máy host" value={hostFilter} counts={hostCounts} onChange={setHostFilter} />} filterLabel="Lọc theo tên máy, phiên bản…"
        description={data?.agent.catalog_error ? 'Nguồn phát hành lỗi: chưa biết bản agent mới nhất.' : latest ? `Bản agent mới nhất: ${latest}.` : 'Chưa có gói agent phát hành.'} columns={[

          { id: 'host', header: 'Máy', sortingField: 'hostname', cell: (host) => <><b>{host.hostname || host.id}</b><br /><code className="sub">{host.id}</code></> },
          { id: 'online', header: 'Kết nối', cell: (host) => <Pill tone={host.online ? 'green' : 'gray'}>{host.online ? 'Online' : 'Offline'}</Pill> },
          { id: 'version', header: 'Phiên bản', sortingField: 'version', cell: (host) => (
            <span className={data?.agent.minimum && compareVersions(host.version, data.agent.minimum) < 0 ? 'urgent' : undefined}
              title={data?.agent.minimum && compareVersions(host.version, data.agent.minimum) < 0 ? 'Thấp hơn phiên bản tối thiểu ' + data.agent.minimum : undefined}>
              {host.version || '—'}
            </span>
          ) },
          { id: 'group', header: 'Tình trạng', cell: (host) => <GroupPill group={host.group} /> },
          { id: 'job', header: 'Cập nhật', cell: (host) => <JobCell host={host} /> },
          { id: 'actions', header: 'Thao tác', cell: (host) => {
            const disabled = busy || !host.can_update || !latest || host.version === latest || host.status === 'installing';
            return (
              <Group gap={4} wrap="nowrap">
                <Button size="compact-sm" variant="default" disabled={disabled} onClick={() => void update(host, false)}>Cập nhật agent</Button>
                <DangerLink disabled={disabled} onClick={() => void update(host, true)}>Cập nhật ngay</DangerLink>
              </Group>
            );
          } },
        ]} />
      <DataTable title="App người thuê" items={apps?.filter((app) => appFilter === 'all' || app.group === appFilter)} trackBy="id"
        empty={apps?.length ? 'Không có máy nào ở nhóm này.' : 'Chưa có máy nào mở app trong 30 ngày qua.'} filterLabel="Lọc theo tên máy, phiên bản…"
        actions={<GroupFilter label="Lọc app" value={appFilter} counts={appCounts} onChange={setAppFilter} />}
        description={(data?.apps.more ? `${data.apps.items.length} máy mở app gần đây nhất. ` : 'Máy đã mở app trong 30 ngày qua. ') +
          (data && !data.client.version ? 'Chưa biết bản app mới nhất nên chưa phân loại được.' : '"Chưa rõ" là máy chưa mở lại app từ khi server bắt đầu ghi phiên bản.')} columns={[
          { id: 'name', header: 'Máy khách', sortingField: 'name', cell: (app) => <><b>{app.name || app.id}</b><br /><code className="sub">{app.id}</code></> },
          { id: 'version', header: 'Phiên bản', sortingComparator: (a, b) => compareVersions(a.version ?? '', b.version ?? ''), cell: (app) => app.version || '—' },
          { id: 'group', header: 'Tình trạng', cell: (app) => <GroupPill group={app.group} /> },
          { id: 'seen', header: 'Mở app gần nhất', sortingField: 'last_seen', cell: (app) => formatShort(app.last_seen * 1000) },
          { id: 'logs', header: 'Log', cell: (app) => <DeviceLogLink id={app.id} /> },
        ]} />
    </Page>
  );
}

function GroupPill({ group }: { group: VersionGroup }) {
  return <Pill tone={groupLabel[group].tone}>{groupLabel[group].label}</Pill>;
}

// Chỉ hiện nhóm đang có máy, cộng nhóm đang chọn để không mất nút khi dữ liệu làm mới.
function GroupFilter({ label, value, counts, onChange }: {
  label: string; value: Filter; counts: Record<Filter, number> | undefined; onChange: (value: Filter) => void;
}) {
  if (!counts?.all) return null;
  const groups = (Object.keys(groupLabel) as VersionGroup[]).filter((group) => counts[group] || group === value);
  return (
    <div className="scroll-x">
      <SegmentedControl size="xs" aria-label={label} value={value} onChange={(next) => onChange(next as Filter)}
        data={[{ value: 'all', label: `Tất cả ${counts.all}` }, ...groups.map((group) => ({ value: group, label: `${groupLabel[group].label} ${counts[group]}` }))]} />
    </div>
  );
}

function DeviceLogLink({ id }: { id: string }) {
  const href = '/app/admin/device-logs?' + new URLSearchParams({ source: 'client', id });
  return <Anchor href={href} onClick={(event) => follow(event, href)} fz={13}>Xem log</Anchor>;
}

// Link tải trên web đang trỏ tới bản nào, và vì sao chưa theo bản mới nhất (nếu có).
function DownloadsSection({ source, fileError }: { source: ReleaseSource; fileError: boolean }) {
  const problem = sourceProblem(source, Date.now(), fileError);
  const checked = !source.repo ? 'Server không đọc GitHub Releases.'
    : source.checked_at ? `Server đọc GitHub 10 phút một lần, lần cuối lúc ${formatShort(source.checked_at)}.` : 'Server chưa đọc được GitHub từ lúc khởi động.';
  return (
    <Section title="Link tải trên web" description={checked}>
      {problem && (
        <Callout tone="yellow" title={problem}>
          {[...source.skipped, source.error].filter(Boolean).map((detail) => <div key={detail}><code>{detail}</code></div>)}
        </Callout>
      )}
      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="lg" mt={problem ? 'md' : undefined}>
        <DownloadLink label="PC Client" path="/download/client" download={source.downloads.client} />
        <DownloadLink label="PC Agent" path="/download/agent-setup" download={source.downloads.agent} />
      </SimpleGrid>
    </Section>
  );
}

function DownloadLink({ label, path, download }: { label: string; path: string; download: DownloadInfo }) {
  return (
    <div>
      <b>{label}</b> <code>{path}</code>
      <div>{download.url
        ? <Anchor href={download.url} fz={13}>{download.tag || `${download.version} (file RELEASE_CATALOG trên server)`}</Anchor>
        : <Pill tone="red">Chưa tải được</Pill>}</div>
    </div>
  );
}

function JobCell({ host }: { host: UpdateHost }) {
  const job = jobLabel[host.status];
  return (
    <div>
      {job ? <Pill tone={job.tone}>{job.label}{host.target && ` · ${host.target}`}</Pill> : <span className="sub">—</span>}
      {host.detail && <div className="sub">{host.detail}</div>}
      {!host.can_update && <div className="sub">Cần cài trình cập nhật một lần trên máy</div>}
    </div>
  );
}

// Ô phiên bản tối thiểu của một thành phần: Enter hoặc bấm Lưu để gửi.
function PolicyForm({ component, release, onSaved }: { component: Component; release: ReleaseInfo | undefined; onSaved: () => Promise<unknown> }) {
  const [draft, setDraft] = useState<string>();
  const { busy, message, run, clear } = useAction();
  const value = draft ?? release?.minimum ?? '';
  const invalid = value.trim() !== '' && !validVersion(value.trim());
  // Dữ liệu làm mới chỉ thay ô khi người dùng không đang sửa.
  useEffect(() => { if (draft !== undefined && draft === release?.minimum) setDraft(undefined); }, [release?.minimum, draft]);
  const save = async () => {
    if (invalid) return;
    if (await run(() => api(`/admin/updates/${component}/policy`, 'PUT', { minimum: value.trim() }),
      value.trim() ? `Đã đặt ${componentLabel[component]} tối thiểu ${value.trim()}` : `Đã tắt bắt buộc cập nhật ${componentLabel[component]}`)) {
      // Tải lại trước rồi mới bỏ bản nháp, để ô không nháy về giá trị cũ.
      await onSaved();
      setDraft(undefined);
    }
  };
  const latest = !release ? 'Đang tải…' : release.catalog_error ? 'Nguồn phát hành lỗi' : release.version ? `Bản mới nhất ${release.version}` : 'Chưa có gói phát hành';
  return (
    <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <Group align="flex-end" gap="sm" wrap="nowrap">
        <TextInput label={componentLabel[component]} placeholder="VD 0.5.1" w={180} value={value} disabled={!release}
          error={invalid ? 'Dạng 1.2.3' : undefined} onChange={(event) => { setDraft(event.currentTarget.value); clear(); }} />
        <Button type="submit" variant="default" loading={busy} disabled={!release || invalid || value.trim() === (release?.minimum ?? '')}>Lưu</Button>
      </Group>
      <Text fz={13} c={release?.catalog_error ? '#c4261b' : 'dimmed'} mt={6}>{latest}</Text>
      <Notice message={message} onDismiss={clear} />
    </form>
  );
}

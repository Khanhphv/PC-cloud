import { Button, Group, SimpleGrid, Text, TextInput } from '@mantine/core';
import { useEffect, useState } from 'react';
import { api } from '../api';
import { compareVersions, validVersion } from '../lib/versions';
import { DangerLink, DataTable, ErrorText, Notice, Page, Pill, Section, Tone, useAction, useConfirm, usePoll } from '../ui';
import type { ReleaseInfo, UpdateHost, UpdateStatus } from './admin-types';

type Component = 'client' | 'agent';
const componentLabel: Record<Component, string> = { client: 'PC Client', agent: 'PC Agent' };
const jobLabel: Record<string, { label: string; tone: Tone }> = {
  queued: { label: 'Đã xếp hàng', tone: 'blue' }, waiting: { label: 'Chờ máy rảnh', tone: 'blue' }, installing: { label: 'Đang cài', tone: 'blue' },
  installed: { label: 'Đã cài', tone: 'green' }, failed: { label: 'Cập nhật lỗi', tone: 'red' }, cancelled: { label: 'Đã hủy theo chính sách', tone: 'gray' },
};

// Chính sách phiên bản tối thiểu và cập nhật agent trên từng máy host.
export function UpdatesPage() {
  const { data, error, refresh } = usePoll(() => api<UpdateStatus>('/admin/updates'), 10_000);
  const { busy, message, run, clear } = useAction();
  const { ask, modal } = useConfirm();
  const latest = data?.agent.version ?? '';

  const update = async (host: UpdateHost, immediate: boolean) => {
    if (immediate && !await ask('Cập nhật ngay', `Cập nhật ${host.hostname || host.id} ngay có thể làm gián đoạn phiên đang chạy trên máy này. Tiếp tục?`, 'Cập nhật ngay', true)) return;
    if (await run(() => api(`/admin/updates/agents/${encodeURIComponent(host.id)}`, 'POST', { immediate }),
      `Đã xếp lịch cập nhật ${host.hostname || host.id}` + (immediate ? ' (ngay)' : ''))) void refresh();
  };

  return (
    <Page title="Cập nhật" description="Phiên bản tối thiểu bắt buộc cho app và agent, và cập nhật agent trên từng máy host.">
      {modal}
      <ErrorText>{error}</ErrorText>
      <Notice message={message} onDismiss={clear} />
      <Section title="Phiên bản tối thiểu" description="Để trống để tắt cập nhật bắt buộc. Agent thấp hơn mức này sẽ tự cập nhật khi máy rảnh; app cũ hơn bị buộc cập nhật khi mở.">
        <SimpleGrid cols={{ base: 1, md: 2 }} spacing="lg">
          <PolicyForm component="client" release={data?.client} onSaved={refresh} />
          <PolicyForm component="agent" release={data?.agent} onSaved={refresh} />
        </SimpleGrid>
      </Section>
      <DataTable title="Máy host" items={data?.hosts} trackBy="id" empty="Chưa có máy host nào đăng ký." filterLabel="Lọc theo tên máy, phiên bản…"
        description={data?.agent.catalog_error ? 'Nguồn phát hành lỗi: chưa biết bản agent mới nhất.' : latest ? `Bản agent mới nhất: ${latest}.` : 'Chưa có gói agent phát hành.'} columns={[

          { id: 'host', header: 'Máy', sortingField: 'hostname', cell: (host) => <><b>{host.hostname || host.id}</b><br /><code className="sub">{host.id}</code></> },
          { id: 'online', header: 'Kết nối', cell: (host) => <Pill tone={host.online ? 'green' : 'gray'}>{host.online ? 'Online' : 'Offline'}</Pill> },
          { id: 'version', header: 'Phiên bản', sortingField: 'version', cell: (host) => (
            <span className={data?.agent.minimum && compareVersions(host.version, data.agent.minimum) < 0 ? 'urgent' : undefined}
              title={data?.agent.minimum && compareVersions(host.version, data.agent.minimum) < 0 ? 'Thấp hơn phiên bản tối thiểu ' + data.agent.minimum : undefined}>
              {host.version || '—'}
            </span>
          ) },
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
    </Page>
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

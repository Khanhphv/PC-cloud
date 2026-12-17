import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import Form from '@cloudscape-design/components/form';
import FormField from '@cloudscape-design/components/form-field';
import Input from '@cloudscape-design/components/input';
import Link from '@cloudscape-design/components/link';
import Select, { SelectProps } from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import { FormEvent, useState } from 'react';
import { api } from '../api';
import { formatTime, requestId, sessionLabel } from '../lib/format';
import { DataTable, Empty, ErrorText, Notice, Section, useAction, useConfirm, usePoll, useSplitPanel } from '../ui';
import type { AttemptEvent, Fleet, Grant, Session, Users } from './admin-types';

const activePhases = ['arming', 'armed', 'committing', 'running'];

export function GrantsTab() {
  const grants = usePoll(() => api<Grant[]>('/admin/grants'), 30_000);
  const users = usePoll(() => api<Users>('/admin/users'), 60_000);
  const fleet = usePoll(() => api<Fleet>('/admin/pcs'), 60_000);
  const [renter, setRenter] = useState<SelectProps.Option | null>(null);
  const [pc, setPc] = useState<SelectProps.Option | null>(null);
  const [minutes, setMinutes] = useState('');
  const [request, setRequest] = useState(() => requestId());
  const { busy, message, run, clear } = useAction();
  const now = Date.now();
  const minutesInvalid = minutes !== '' && !(Number.isInteger(Number(minutes)) && Number(minutes) >= 1 && Number(minutes) <= 1440);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!renter?.value || !pc?.value || minutesInvalid) return;
    const ok = await run(() => api('/admin/grants', 'POST', {
      discord: renter.value, agent: pc.value, request, minutes: minutes ? Number(minutes) : undefined,
    }), 'Đã cấp lượt thử');
    if (ok) { setRequest(requestId()); void grants.refresh(); }
  };

  return (
    <SpaceBetween size="l">
      <ErrorText>{grants.error || users.error || fleet.error}</ErrorText>
      <Section title="Cấp lượt thử">
        {!users.data || !fleet.data ? <Empty>Đang tải…</Empty>
          : !users.data.renters.length ? <Empty>Mời một người thuê để cấp lượt thử.</Empty>
          : !fleet.data?.pcs.length ? <Empty>Chưa có PC pilot đăng ký.</Empty> : (
          <form onSubmit={(event) => void submit(event)}>
            <Form actions={<Button variant="primary" formAction="submit" loading={busy}
              disabled={!renter || !pc || minutesInvalid}>Cấp lượt thử</Button>}>
              <SpaceBetween size="m" direction="horizontal">
                <FormField label="Người thuê">
                  <Select placeholder="Chọn" selectedOption={renter} filteringType="auto" onChange={({ detail }) => setRenter(detail.selectedOption)}
                    options={users.data.renters.map((r) => ({ label: r.discord_id, value: r.discord_id }))} />
                </FormField>
                <FormField label="PC">
                  <Select placeholder="Chọn" selectedOption={pc} filteringType="auto" onChange={({ detail }) => setPc(detail.selectedOption)}
                    options={fleet.data.pcs.map((p) => ({ label: p.name, value: p.agent, description: p.agent }))} />
                </FormField>
                <FormField label="Thời lượng (phút)" constraintText="1–1440, để trống thì theo PC"
                  errorText={minutesInvalid ? 'Nhập số phút nguyên từ 1 đến 1440' : undefined}>
                  <Input type="number" inputMode="numeric" placeholder="Theo PC" value={minutes} invalid={minutesInvalid}
                    onChange={({ detail }) => setMinutes(detail.value)} />
                </FormField>
              </SpaceBetween>
            </Form>
          </form>
        )}
      </Section>
      <Notice message={message} onDismiss={clear} />
      <DataTable title="Lượt đã cấp" items={grants.data} trackBy={(g) => g.discord_id + g.agent} empty="Chưa cấp lượt thử." columns={[
        { id: 'renter', header: 'Người thuê', cell: (g) => g.discord_id, sortingField: 'discord_id' },
        { id: 'pc', header: 'PC', cell: (g) => g.name, sortingField: 'name' },
        { id: 'minutes', header: 'Thời lượng', cell: (g) => `${g.minutes} phút`, sortingField: 'minutes' },
        { id: 'state', header: 'Trạng thái', cell: (g) => sessionLabel({ deadline: g.deadline, wait_until: g.wait_until, phase: '' }, now) },
        { id: 'deadline', header: 'Hết hạn', cell: (g) => formatTime(g.deadline), sortingField: 'deadline' },
      ]} />
    </SpaceBetween>
  );
}

export function SessionsTab() {
  const { data, error, refresh } = usePoll(() => api<Session[]>('/admin/sessions'), 5_000);
  const { busy, message, run, clear } = useAction();
  const { ask, modal } = useConfirm();
  const openPanel = useSplitPanel();
  const now = Date.now();
  const stop = async (attempt: string) => {
    if (await ask('Ngắt phiên', 'Ngắt phiên này? Host sẽ ngắt stream và dọn máy.', 'Ngắt phiên') &&
      await run(() => api(`/admin/sessions/${attempt}/stop`, 'POST'), 'Đã gửi lệnh ngắt')) void refresh();
  };
  const open = (attempt: string) => openPanel({ header: `Timeline lần kết nối ${attempt.slice(0, 12)}`, content: <Timeline key={attempt} attempt={attempt} /> });

  return (
    <SpaceBetween size="l">
      {modal}
      <ErrorText>{error}</ErrorText>
      <Notice message={message} onDismiss={clear} />
      <DataTable title="Phiên thuê" description="Bấm mã phiên để xem timeline." items={data} trackBy="attempt" empty="Chưa có phiên nào." columns={[
        { id: 'attempt', header: 'Mã', cell: (s) => <Link onFollow={() => open(s.attempt)}><code>{s.attempt.slice(0, 12)}</code></Link> },
        { id: 'pc', header: 'PC', cell: (s) => s.name, sortingField: 'name' },
        { id: 'renter', header: 'Người thuê', cell: (s) => s.discord_id || '(đã thu hồi)', sortingField: 'discord_id' },
        { id: 'state', header: 'Trạng thái', cell: (s) => sessionLabel(s, now) },
        { id: 'deadline', header: 'Hạn', cell: (s) => formatTime(s.deadline || s.until_ms),
          sortingComparator: (a, b) => (a.deadline || a.until_ms) - (b.deadline || b.until_ms) },
        { id: 'act', header: '', cell: (s) => activePhases.includes(s.phase) &&
          <Button variant="inline-link" disabled={busy} onClick={() => void stop(s.attempt)}>Ngắt</Button> },
      ]} />
    </SpaceBetween>
  );
}

const sourceLabels: Record<string, string> = { server: 'Server', host: 'Host', client: 'Client', owner: 'Chủ máy', admin: 'Quản trị' };

function Timeline({ attempt }: { attempt: string }) {
  const { data, error } = usePoll(() => api<AttemptEvent[]>(`/admin/attempts/${attempt}/events`), 5_000);
  const start = data?.[0]?.at_ms ?? 0;
  return (
    <SpaceBetween size="m">
      <ErrorText>{error}</ErrorText>
      {!data ? <Empty>Đang tải…</Empty> : data.length === 0 ? <Empty>Chưa có sự kiện.</Empty> : (
        <ol className="timeline">
          {data.map((event, i) => (
            <li key={i}>
              <Box fontSize="body-s" color="text-body-secondary">
                {formatTime(event.at_ms)} · +{Math.round((event.at_ms - start) / 1000)}s · {sourceLabels[event.source] ?? event.source}
              </Box>
              <div><strong>{event.kind}</strong> {event.detail}</div>
            </li>
          ))}
        </ol>
      )}
      <Box fontSize="body-s" color="text-body-secondary">Mã đầy đủ: <code>{attempt}</code> — dùng để tìm trong log thiết bị.</Box>
    </SpaceBetween>
  );
}

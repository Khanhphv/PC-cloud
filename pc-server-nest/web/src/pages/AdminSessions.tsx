import { Button, Group, SegmentedControl, Stack, Text, TextInput } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { useState } from 'react';
import { api, ApiError } from '../api';
import { Icon } from '../icons';
import { formatTime, shortId } from '../lib/format';
import { rentalMinutes, rentalMoney } from '../lib/money';
import { follow } from '../shell';
import {
  canStop, firstFrame, formatElapsed, matchesSession, remaining, sessionCounts, SessionFilter, sessionStatus, sessionSteps,
} from '../lib/sessions';
import { filterRows } from '../lib/table';
import { CopyId, DataTable, Empty, ErrorText, Notice, Page, Pill, SidePanel, Stat, useAction, useConfirm, usePoll } from '../ui';
import type { AttemptEvent, Session } from './admin-types';
import { AdminRental, MoneyForm, refundForm } from './FinanceForms';

const filters: Array<{ value: SessionFilter; label: string }> = [
  { value: 'active', label: 'Đang hoạt động' }, { value: 'today', label: 'Hôm nay' },
  { value: 'noframe', label: 'Không lên hình' }, { value: 'all', label: 'Tất cả' },
];
const emptyTexts: Record<SessionFilter, string> = {
  active: 'Không có phiên nào đang hoạt động.', today: 'Hôm nay chưa có phiên nào.',
  noframe: 'Không có phiên nào kết thúc mà chưa lên hình.', all: 'Chưa có phiên nào.',
};

export function SessionsPage() {
  const { data, error, refresh } = usePoll(() => api<Session[]>('/admin/sessions'), 5_000);
  const { busy, message, run, clear, notify } = useAction();
  const { ask, modal } = useConfirm();
  const [filter, setFilter] = useState<SessionFilter>('active');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<string>();
  // Form hoàn tiền nằm ngoài khung timeline: màn hẹp khung đó là Drawer, Esc sẽ đóng cả hai.
  const [refund, setRefund] = useState<AdminRental>();
  const [refunds, setRefunds] = useState(0);
  const wide = useMediaQuery('(min-width: 1200px)', true, { getInitialValueInEffect: false });
  const now = Date.now();
  const counts = data && sessionCounts(data);
  const rows = data && filterRows(data.filter((s) => matchesSession(s, filter, now)), query);
  const selected = data?.find((s) => s.attempt === open);

  // Tìm thì tìm trong mọi phiên: mã khách gửi thường thuộc phiên đã kết thúc.
  const search = (text: string) => { setQuery(text); if (text.trim()) setFilter('all'); };
  const stop = async (attempt: string) => {
    if (await ask('Ngắt phiên', 'Ngắt phiên này? Host sẽ ngắt stream và dọn máy.', 'Ngắt phiên', true) &&
      await run(() => api(`/admin/sessions/${attempt}/stop`, 'POST'), 'Đã gửi lệnh ngắt')) void refresh();
  };

  return (
    <Page title="Phiên" description="Mỗi dòng là một lần kết nối. Chọn mã để xem trình tự sự kiện."
      actions={<TextInput w={340} maw="100%" aria-label="Tìm phiên" placeholder="Dán mã lần kết nối hoặc Discord ID"
        leftSection={<Icon name="search" size={16} />} value={query} onChange={(event) => search(event.currentTarget.value)} />}>
      {modal}
      {refund && <MoneyForm form={refundForm(refund)} onClose={() => setRefund(undefined)}
        onDone={(text) => { setRefund(undefined); setRefunds((old) => old + 1); notify(text); }} />}
      <ErrorText>{error}</ErrorText>
      <Notice message={message} onDismiss={clear} />
      <div className="stats">
        <Stat label="Giữ máy" value={counts?.arming} />
        <Stat label="Chờ hình đầu" value={counts?.armed} />
        <Stat label="Đang chơi" value={counts?.playing} tone="blue" />
        <Stat label="Đang dọn" value={counts?.cleanup} />
        <Stat label="Chờ xác nhận sạch" value={counts?.dirty} tone="yellow" />
      </div>
      <div className="with-panel">
        <Stack gap="sm" className="panel-main">
          <div className="scroll-x">
            <SegmentedControl aria-label="Lọc phiên" data={filters} value={filter} onChange={(value) => setFilter(value as SessionFilter)} />
          </div>
          <DataTable items={rows} trackBy="attempt" filter={false} selected={open}
            empty={query.trim() ? 'Không có phiên nào khớp.' : emptyTexts[filter]} columns={[
              { id: 'attempt', header: 'Mã', cell: (s) => (
                <button type="button" className="link-button" onClick={() => setOpen(s.attempt)}><code>{s.attempt.slice(0, 12)}</code></button>
              ) },
              { id: 'pc', header: 'PC · người thuê', sortingField: 'name', cell: (s) => (
                <><b>{s.name}</b><br /><code className="sub" title={s.discord_id}>{s.discord_id ? shortId(s.discord_id) : '(đã thu hồi)'}</code></>
              ) },
              { id: 'state', header: 'Trạng thái', cell: (s) => { const { tone, label } = sessionStatus(s); return <Pill tone={tone}>{label}</Pill>; } },
              { id: 'frame', header: 'Hình đầu sau', cell: (s) => firstFrame(s, now) },
              { id: 'left', header: 'Còn lại', sortingComparator: (a, b) => a.deadline - b.deadline,
                cell: (s) => { const { text, urgent } = remaining(s, now); return <span className={urgent ? 'urgent' : undefined}>{text}</span>; } },
            ]} />
        </Stack>
        {selected && (
          <SidePanel title="Timeline lần kết nối" wide={!!wide} covered={!!refund} onClose={() => setOpen(undefined)}>
            <Timeline key={selected.attempt} session={selected} busy={busy} refunds={refunds} onRefund={setRefund} onStop={() => void stop(selected.attempt)} />
          </SidePanel>
        )}
      </div>
    </Page>
  );
}

// Phần tiền của phiên trả tiền; lượt miễn phí thì server trả 404 và không hiện gì.
function RentalMoney({ attempt, onRefund }: { attempt: string; onRefund: (rental: AdminRental) => void }) {
  const { data, error } = usePoll(async () => {
    try {
      return await api<AdminRental>('/admin/finance/rentals/' + attempt);
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 404) return null;
      throw cause;
    }
  }, 15_000);
  if (!data) return <ErrorText>{error}</ErrorText>;
  const { text, note } = rentalMoney(data);
  return (
    <div>
      <Group justify="space-between">
        <div><b>{text}</b> <span className="sub">{note}</span><div className="sub">{rentalMinutes(data)}{!!data.flagged && ' · cần xem ở trang Tài chính'}</div></div>
        {data.charged > data.refunded && <Button size="xs" variant="default" onClick={() => onRefund(data)}>Hoàn tiền</Button>}
      </Group>
    </div>
  );
}

const sourceLabels: Record<string, string> = { server: 'Server', host: 'Host', client: 'Client', owner: 'Chủ máy', admin: 'Quản trị' };

function Timeline({ session, busy, refunds, onRefund, onStop }: {
  session: Session; busy: boolean; refunds: number; onRefund: (rental: AdminRental) => void; onStop: () => void;
}) {
  const { attempt } = session;
  const { data, error } = usePoll(() => api<AttemptEvent[]>(`/admin/attempts/${attempt}/events`), 5_000);
  const start = data?.[0]?.at_ms ?? 0;
  const sources = [...new Set(data?.map((event) => event.source))];
  return (
    <Stack gap="md">
      <div>
        <Text fz={18} component="div"><CopyId value={attempt} short={attempt.slice(0, 12)} /></Text>
        <Text c="dimmed" fz={13}>
          {session.name} · {session.discord_id ? shortId(session.discord_id) : '(đã thu hồi)'} · {session.minutes} phút
        </Text>
        {start > 0 && <Text c="dimmed" fz={13}>Bắt đầu {formatTime(start)}</Text>}
      </div>
      <ol className="steps-bar" aria-label="Tiến trình phiên">
        {sessionSteps(session).map((step) => (
          <li key={step.label} className={step.done ? 'done' : undefined} aria-current={step.current ? 'step' : undefined}>{step.label}</li>
        ))}
      </ol>
      <RentalMoney key={refunds} attempt={attempt} onRefund={onRefund} />
      <ErrorText>{error}</ErrorText>
      {!data ? <Empty>Đang tải…</Empty> : data.length === 0 ? <Empty>Không còn sự kiện (chỉ giữ 90 ngày).</Empty> : (
        <>
          <Group gap="sm" fz={12} c="dimmed">
            {sources.map((source) => <span key={source} className={`source source-${source}`}>{sourceLabels[source] ?? source}</span>)}
          </Group>
          <ol className="timeline">
            {data.map((event, i) => (
              <li key={i} className={`source-${event.source}`}>
                <b>{sourceLabels[event.source] ?? event.source} · {event.kind}</b>{' '}
                <code className="sub" title={formatTime(event.at_ms)}>+{formatElapsed(event.at_ms - start)}</code>
                <div className="sub">{event.detail}</div>
              </li>
            ))}
          </ol>
        </>
      )}
      <Group gap="xs">
        {canStop(session) && <Button variant="outline" color="#c4261b" disabled={busy} onClick={onStop}>Ngắt phiên</Button>}
        <Button variant="default" component="a" href={`/app/admin/device-logs?source=agent&id=${encodeURIComponent(session.agent)}`}
          onClick={(event) => follow(event, `/app/admin/device-logs?source=agent&id=${encodeURIComponent(session.agent)}`)}>Mở log thiết bị</Button>
      </Group>
    </Stack>
  );
}

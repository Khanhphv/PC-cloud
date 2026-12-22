import { Button, Group, Paper, TextInput } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { Icon } from '../icons';
import { formatClock, formatShort, formatTime } from '../lib/format';
import { PagedFooter, usePaged } from '../paged';
import { navigate } from '../shell';
import { DataTable, Empty, ErrorText, Page, Pill, Section, usePoll } from '../ui';
import type { DeviceLogLine, LogSource } from './admin-types';

type Picked = { source: string; id: string };
const sourceLabel: Record<string, string> = { agent: 'Agent', client: 'Client' };

// Thiết bị đang xem lấy từ URL (?source=agent&id=…) để gửi link / mở lại được.
function pickedFromUrl(): Picked | undefined {
  const params = new URLSearchParams(location.search);
  const source = params.get('source');
  const id = params.get('id');
  return (source === 'agent' || source === 'client') && id ? { source, id } : undefined;
}

// Log pc-agent (qua WebSocket) và pc-client (qua HTTP) lưu ở server, tối đa 5000 dòng mỗi thiết bị.
export function DeviceLogsPage() {
  // Danh sách thiết bị gom cả bảng device_logs: 30s là đủ, khung log bên dưới tự làm mới nhanh hơn.
  const { data, error } = usePoll(() => api<LogSource[]>('/admin/logs/devices'), 30_000);
  const [picked, setPicked] = useState<Picked | undefined>(pickedFromUrl);
  // Bấm lại menu "Log thiết bị" hoặc Back/Forward đổi query mà không đổi pathname: đọc lại từ URL.
  useEffect(() => {
    const sync = () => setPicked(pickedFromUrl());
    addEventListener('popstate', sync);
    return () => removeEventListener('popstate', sync);
  }, []);
  const pick = (next: Picked | undefined) => {
    setPicked(next);
    navigate('/app/admin/device-logs' + (next ? '?' + new URLSearchParams(next) : ''), true);
  };
  const selected = picked && data?.find((source) => source.source === picked.source && source.device_id === picked.id);

  return (
    <Page title="Log thiết bị" description="Log agent trên máy host và app của người thuê gửi về server, tối đa 5.000 dòng gần nhất mỗi thiết bị. Chọn một thiết bị để xem.">
      <ErrorText>{error}</ErrorText>
      <DataTable items={data} trackBy={(source) => source.source + '/' + source.device_id} selected={picked && picked.source + '/' + picked.id}
        empty="Chưa có thiết bị nào gửi log." filterLabel="Lọc theo tên, mã thiết bị…" columns={[
          { id: 'source', header: 'Nguồn', sortingField: 'source', cell: (source) => <Pill tone={source.source === 'agent' ? 'blue' : 'gray'} dot={false}>{sourceLabel[source.source] ?? source.source}</Pill> },
          { id: 'device', header: 'Thiết bị', sortingField: 'name', cell: (source) => (
            <><button type="button" className="link-button" onClick={() => pick({ source: source.source, id: source.device_id })}><b>{source.name || source.device_id}</b></button>
              {source.name && <div><code className="sub">{source.device_id}</code></div>}</>
          ) },
          { id: 'online', header: 'Kết nối', cell: (source) => source.source === 'agent'
            ? <Pill tone={source.online ? 'green' : 'gray'}>{source.online ? 'Online' : 'Offline'}</Pill> : <span className="sub">—</span> },
          { id: 'lines', header: 'Số dòng', sortingField: 'lines', cell: (source) => source.lines.toLocaleString('vi-VN') },
          { id: 'last', header: 'Lần cuối', sortingField: 'last_seen', cell: (source) => formatShort(source.last_seen * 1000) },
        ]} />
      {picked && (
        <LogViewer key={picked.source + '/' + picked.id} picked={picked} title={selected?.name || picked.id} onClose={() => pick(undefined)} />
      )}
    </Page>
  );
}

function LogViewer({ picked, title, onClose }: { picked: Picked; title: string; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [needle] = useDebouncedValue(query.trim(), 300);
  const base = `/admin/logs/devices/${encodeURIComponent(picked.source)}/${encodeURIComponent(picked.id)}`;
  const paged = usePaged<DeviceLogLine>(needle ? `${base}?q=${encodeURIComponent(needle)}` : base, 0, 10_000);
  const items = paged.items;
  // Khung log nằm dưới bảng thiết bị: cuộn tới khi vừa chọn để người dùng thấy có gì xảy ra.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }); }, []);

  // Tải về các dòng đã hiện (cũ nhất trước) để đọc ngoài trình duyệt hoặc gửi kèm báo lỗi.
  const download = () => {
    const text = [...items ?? []].reverse().map((line) => `${formatTime(line.at * 1000)} ${line.line}`).join('\n') + '\n';
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    link.download = `pc-cloud-log-${picked.source}-${picked.id}-${new Date().toISOString().slice(0, 10)}.txt`;
    link.click();
    URL.revokeObjectURL(link.href);
  };

  return (
    <div ref={box}>
    <Section title={<>Log {sourceLabel[picked.source]?.toLowerCase() ?? picked.source}: {title}</>}
      description={<>Mã thiết bị <code>{picked.id}</code>. Mới nhất ở trên, tự làm mới 10 giây một lần.</>}
      actions={<>
        <Button variant="default" size="xs" disabled={!items?.length} onClick={download}>Tải về .txt</Button>
        <Button variant="subtle" color="gray" size="xs" onClick={onClose}>Đóng</Button>
      </>}>
      <Group gap="sm" mb="sm">
        <TextInput w={320} maw="100%" aria-label="Tìm trong log" placeholder="Tìm trong log…"
          leftSection={<Icon name="search" size={16} />} value={query} onChange={(event) => setQuery(event.currentTarget.value)} />
      </Group>
      <Paper withBorder radius="md" component="section" aria-label="Dòng log thiết bị">
        {!items ? <Empty>Đang tải…</Empty> : !items.length ? <Empty>{needle ? 'Không có dòng nào khớp.' : 'Thiết bị chưa gửi dòng log nào.'}</Empty> : (
          <ol className="log-lines">
            {items.map((line) => (
              <li key={line.id}><span className="log-time">{formatClock(line.at * 1000)}</span><span className="log-text">{line.line}</span></li>
            ))}
          </ol>
        )}
      </Paper>
      <PagedFooter paged={paged} />
    </Section>
    </div>
  );
}

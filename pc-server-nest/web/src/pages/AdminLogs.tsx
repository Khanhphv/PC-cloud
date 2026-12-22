import { Button, Group, Paper, SegmentedControl, TextInput } from '@mantine/core';
import { useState } from 'react';
import { api } from '../api';
import { Icon } from '../icons';
import { formatClock } from '../lib/format';
import { Empty, ErrorText, Page, Pill, Tone, usePoll } from '../ui';
import type { LogLevel, ServerLogEntry } from './admin-types';

type Filter = 'all' | 'warn' | 'error';
const levelTone: Record<LogLevel, Tone> = { log: 'gray', warn: 'yellow', error: 'red' };
const levelLabel: Record<LogLevel, string> = { log: 'Info', warn: 'Cảnh báo', error: 'Lỗi' };

// Log của chính pc-server: ring buffer trong RAM (RecentLogs), mất khi server khởi động lại.
export function LogsPage() {
  const { data, error, refresh } = usePoll(() => api<{ entries: ServerLogEntry[] }>('/admin/logs/server'), 10_000);
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const entries = data?.entries;
  const counts = { warn: entries?.filter((entry) => entry.level === 'warn').length ?? 0, error: entries?.filter((entry) => entry.level === 'error').length ?? 0 };
  const needle = query.trim().toLowerCase();
  const rows = entries?.filter((entry) => (filter === 'all' || entry.level === filter) && (!needle || entry.text.toLowerCase().includes(needle)));

  return (
    <Page title="Log server" description="500 dòng gần nhất pc-server ghi ra, giữ trong RAM nên mất khi server khởi động lại. Log đầy đủ xem bằng docker logs trên máy chủ."
      actions={<Button variant="default" onClick={() => void refresh()}>Làm mới</Button>}>
      <ErrorText>{error}</ErrorText>
      <Group gap="sm">
        <TextInput w={300} maw="100%" aria-label="Lọc log" placeholder="Lọc theo nội dung…" leftSection={<Icon name="search" size={16} />}
          value={query} onChange={(event) => setQuery(event.currentTarget.value)} />
        <div className="scroll-x">
          <SegmentedControl aria-label="Lọc mức" value={filter} onChange={(value) => setFilter(value as Filter)} data={[
            { value: 'all', label: `Tất cả ${entries?.length ?? 0}` }, { value: 'warn', label: `Cảnh báo ${counts.warn}` }, { value: 'error', label: `Lỗi ${counts.error}` },
          ]} />
        </div>
      </Group>
      <Paper withBorder radius="lg" component="section" className="table-card" aria-label="Dòng log">
        <LogList rows={rows} empty={entries?.length ? 'Không có dòng nào khớp.' : 'Server chưa ghi dòng log nào từ khi khởi động.'} />
      </Paper>
    </Page>
  );
}

function LogList({ rows, empty }: { rows: ServerLogEntry[] | undefined; empty: string }) {
  if (!rows) return <Empty>Đang tải…</Empty>;
  if (!rows.length) return <Empty>{empty}</Empty>;
  return (
    <ol className="log-lines">
      {rows.map((entry) => (
        <li key={entry.seq} className={entry.level === 'log' ? undefined : 'tone-' + entry.level}>
          <span className="log-time">{formatClock(entry.at_ms)}</span>
          <Pill tone={levelTone[entry.level]} dot={false}>{levelLabel[entry.level]}</Pill>
          <span className="log-text">{entry.text}</span>
        </li>
      ))}
    </ol>
  );
}

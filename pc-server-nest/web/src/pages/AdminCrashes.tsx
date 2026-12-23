import { Button, Paper } from '@mantine/core';
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { formatShort, formatTime } from '../lib/format';
import { PagedFooter, usePaged } from '../paged';
import { follow, navigate } from '../shell';
import { DataTable, Empty, ErrorText, Page, Pill, Section, usePoll } from '../ui';
import type { CrashGroup, CrashPage, CrashReport } from './admin-types';

const sourceLabel = { agent: 'Agent', client: 'App người thuê' } as const;

// Nhóm đang xem lấy từ URL (?id=…, id của một báo cáo trong nhóm) để gửi link được.
function idFromUrl(): string | undefined {
  const id = new URLSearchParams(location.search).get('id');
  return id && /^[1-9]\d{0,14}$/.test(id) ? id : undefined;
}

export function CrashesPage() {
  const { data, error } = usePoll(() => api<CrashGroup[]>('/admin/crashes'), 30_000);
  const [picked, setPicked] = useState(idFromUrl);
  useEffect(() => {
    const sync = () => setPicked(idFromUrl());
    addEventListener('popstate', sync);
    return () => removeEventListener('popstate', sync);
  }, []);
  const pick = (id: string | undefined) => {
    setPicked(id);
    navigate('/app/admin/crashes' + (id ? '?id=' + id : ''), true);
  };

  return (
    <Page title="Crash" description="App người thuê gửi khi khách bấm Gửi báo cáo; agent tự gửi lúc chạy lại. Các lần crash ở cùng một chỗ gom thành một dòng, giữ 90 ngày.">
      <ErrorText>{error}</ErrorText>
      <DataTable items={data} trackBy={(group) => String(group.id)} selected={picked} empty="Chưa có báo cáo crash nào." filterLabel="Lọc theo nơi crash, phiên bản…" columns={[
        { id: 'source', header: 'Nguồn', sortingField: 'source', cell: (group) => <Pill tone={group.source === 'agent' ? 'blue' : 'gray'} dot={false}>{sourceLabel[group.source]}</Pill> },
        { id: 'title', header: 'Nơi crash', sortingField: 'title', cell: (group) => <button type="button" className="link-button" onClick={() => pick(String(group.id))}><b>{group.title}</b></button> },
        { id: 'versions', header: 'Phiên bản', cell: (group) => group.versions.slice(0, 3).join(', ') + (group.versions.length > 3 ? '…' : '') },
        { id: 'reports', header: 'Số lần', sortingField: 'reports', cell: (group) => group.reports.toLocaleString('vi-VN') },
        { id: 'devices', header: 'Số máy', sortingField: 'devices', cell: (group) => group.devices.toLocaleString('vi-VN') },
        { id: 'last', header: 'Lần cuối', sortingField: 'last_at', cell: (group) => formatShort(group.last_at * 1000) },
      ]} />
      {picked && <CrashViewer key={picked} id={picked} onClose={() => pick(undefined)} />}
    </Page>
  );
}

function CrashViewer({ id, onClose }: { id: string; onClose: () => void }) {
  const paged = usePaged<CrashReport, CrashPage>('/admin/crashes/' + id, 0, 30_000);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }); }, []);
  const { first, items } = paged;
  return (
    <div ref={box}>
      <Section title={first?.title ?? 'Báo cáo crash'} description={first && sourceLabel[first.source] + ', báo cáo mới nhất ở trên.'}
        actions={<Button variant="subtle" color="gray" size="xs" onClick={onClose}>Đóng</Button>}>
        {!items ? (paged.error ? null : <Empty>Đang tải…</Empty>) : items.map((report) => {
          const logs = '/app/admin/device-logs?' + new URLSearchParams({ source: first!.source, id: report.device_id });
          return (
            <Paper key={report.id} withBorder radius="md" p="sm" mb="sm">
              <b>{report.name || report.device_id}</b> · bản {report.version} · {formatTime(report.at * 1000)} · <a href={logs} onClick={(event) => follow(event, logs)}>Log thiết bị</a>
              <pre className="crash-detail">{report.detail}</pre>
            </Paper>
          );
        })}
        <PagedFooter paged={paged} />
      </Section>
    </div>
  );
}

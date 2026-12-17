import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import SpaceBetween from '@cloudscape-design/components/space-between';
import { useEffect, useState } from 'react';
import { api } from '../api';
import { formatTime, formatVnd, sessionLabel } from '../lib/format';
import { DataTable, ErrorText, Page, Section, usePoll } from '../ui';

interface Offer { agent: string; name: string; minutes: number; price: number }
interface Grant { agent: string; name: string; minutes: number; attempt: string | null; deadline: number; wait_until: number }
interface History { agent: string; name: string; attempt: string; minutes: number; wait_until: number; deadline: number; phase: string }
interface Overview { offers: Offer[]; grants: Grant[]; history: History[] }

// Bản cài app client mới nhất (danh mục bản phát hành đã ký trên server).
function useClientRelease() {
  const [release, setRelease] = useState<{ version: string; url: string }>();
  useEffect(() => {
    fetch('/api/public/updates/client').then((r) => r.ok ? r.json() : undefined)
      .then((data) => data?.url?.startsWith('https://') && setRelease({ version: data.version, url: data.url }), () => undefined);
  }, []);
  return release;
}

export function RenterPage() {
  const { data, error } = usePoll(() => api<Overview>('/renter/overview'), 15_000);
  const release = useClientRelease();
  const now = Date.now();

  return (
    <Page title="Thuê máy">
      <ErrorText>{error}</ErrorText>
      <Section title="Mở máy">
        <SpaceBetween size="s">
          <span>Chọn máy và bắt đầu chơi trong app <strong>PC Cloud</strong> trên Windows, đăng nhập cùng tài khoản Discord này.</span>
          {release ? <Button variant="primary" href={release.url} iconName="download">Tải PC Cloud {release.version}</Button>
            : <Box color="text-body-secondary">Chưa có bản cài công khai — hỏi quản trị link cài đặt.</Box>}
        </SpaceBetween>
      </Section>
      <DataTable title="Máy đang sẵn sàng" items={data?.offers} trackBy="agent" empty="Hiện chưa có máy nào sẵn sàng." columns={[
        { id: 'name', header: 'Máy', cell: (o) => o.name, sortingField: 'name' },
        { id: 'price', header: 'Giá', cell: (o) => `${formatVnd(o.price)}/giờ`, sortingField: 'price' },
        { id: 'minutes', header: 'Lượt thử của bạn', cell: (o) => o.minutes > 0 ? `${o.minutes} phút` : 'Chưa có lượt' },
      ]} />
      <DataTable title="Lượt thử được cấp" items={data?.grants} trackBy="agent" empty="Bạn chưa được cấp lượt thử." columns={[
        { id: 'name', header: 'Máy', cell: (g) => g.name, sortingField: 'name' },
        { id: 'minutes', header: 'Thời lượng', cell: (g) => `${g.minutes} phút` },
        { id: 'state', header: 'Trạng thái', cell: (g) => sessionLabel({ deadline: g.deadline, wait_until: g.wait_until, phase: '' }, now) },
        { id: 'deadline', header: 'Hết hạn', cell: (g) => formatTime(g.deadline), sortingField: 'deadline' },
      ]} />
      <DataTable title="Lịch sử phiên" items={data?.history} trackBy="attempt" empty="Chưa có phiên nào." columns={[
        { id: 'name', header: 'Máy', cell: (h) => h.name, sortingField: 'name' },
        { id: 'minutes', header: 'Thời lượng', cell: (h) => `${h.minutes} phút` },
        { id: 'state', header: 'Trạng thái', cell: (h) => sessionLabel(h, now) },
        { id: 'deadline', header: 'Kết thúc', cell: (h) => formatTime(h.deadline), sortingField: 'deadline' },
        { id: 'attempt', header: 'Mã lần kết nối', cell: (h) => <code title="Gửi mã này khi báo lỗi">{h.attempt.slice(0, 12)}</code> },
      ]} />
    </Page>
  );
}

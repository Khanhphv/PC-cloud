import Alert from '@cloudscape-design/components/alert';
import Button from '@cloudscape-design/components/button';
import ColumnLayout from '@cloudscape-design/components/column-layout';
import Container from '@cloudscape-design/components/container';
import ExpandableSection from '@cloudscape-design/components/expandable-section';
import Form from '@cloudscape-design/components/form';
import FormField from '@cloudscape-design/components/form-field';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import KeyValuePairs from '@cloudscape-design/components/key-value-pairs';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Toggle from '@cloudscape-design/components/toggle';
import { FormEvent, useState } from 'react';
import { api } from '../api';
import { formatTime, formatVnd, phaseLabel, stateLabel } from '../lib/format';
import { Badge, DataTable, Empty, ErrorText, Notice, Page, useAction, usePoll } from '../ui';
import { LineChart } from './Chart';

export interface Pc {
  agent: string; name: string; hostname: string; owner: string; cpu: string; gpu: string; ram_mb: number;
  price: number; minutes: number; enabled: boolean; agent_version: string; sunshine_version: string;
  connect_mode: string; last_seen: number; lease: { attempt: string; phase: string; until: number } | null;
  online: boolean; ready: boolean; state: string; status: string; advice: string;
}

interface Metric { time: string; cpu_pct: number | null; gpu_util: number | null; rtt_avg_ms: number | null; idle_sec: number | null }
interface Network { time: string; public_ip: string; isp: string; nat_mapping: string; down_mbps: number; up_mbps: number; ping_ms: number }

const connectLabels: Record<string, string> = { public: 'IP public', tailscale: 'Tailscale', none: 'Chưa có đường vào' };

export function HostPage() {
  const { data, error, refresh } = usePoll(() => api<Pc[]>('/host/pcs'), 10_000);
  return (
    <Page title="PC của tôi">
      <ErrorText>{error}</ErrorText>
      {!data ? <Container><Empty>Đang tải…</Empty></Container> : data.length === 0
        ? <Container><Empty>Chưa có PC nào. Trên PC Windows đã cài PC Cloud, bấm biểu tượng ở khay hệ thống → Đăng nhập để liên kết PC.</Empty></Container>
        : data.map((pc) => <PcCard key={pc.agent} pc={pc} onChange={refresh} />)}
    </Page>
  );
}

function PcCard({ pc, onChange }: { pc: Pc; onChange: () => void }) {
  const [form, setForm] = useState({ name: pc.name, price: String(pc.price), minutes: String(pc.minutes), enabled: pc.enabled });
  const [monitoring, setMonitoring] = useState(false);
  const { busy, message, run, clear } = useAction();
  const specs = [pc.cpu, pc.gpu, pc.ram_mb ? `${Math.round(pc.ram_mb / 1024)} GB RAM` : ''].filter(Boolean).join(' · ');
  const minutes = Number(form.minutes);
  const errors = {
    name: !form.name.trim() ? 'Nhập tên hiển thị' : undefined,
    price: form.price === '' || !(Number(form.price) >= 0) ? 'Giá phải là số ≥ 0' : undefined,
    minutes: !(Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440) ? 'Số phút nguyên từ 1 đến 1440' : undefined,
  };
  const valid = !errors.name && !errors.price && !errors.minutes;

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!valid) return;
    void run(() => api(`/host/pcs/${encodeURIComponent(pc.agent)}`, 'PUT', {
      name: form.name, price: Number(form.price), minutes, enabled: form.enabled,
    }), 'Đã lưu cấu hình').then((ok) => ok && onChange());
  };
  const command = (name: 'network-test' | 'refresh', done: string) =>
    void run(() => api(`/host/pcs/${encodeURIComponent(pc.agent)}/${name}`, 'POST'), done);
  const clean = () => void run(() => api(`/host/pcs/${encodeURIComponent(pc.agent)}/clean`, 'POST', { attempt: pc.lease?.attempt }),
    'Đã xác nhận desktop sạch, PC quay lại danh sách cho thuê').then((ok) => ok && onChange());

  return (
    <Container header={
      <Header variant="h2" description={specs || undefined} actions={
        <SpaceBetween direction="horizontal" size="xs">
          <Button disabled={busy || !pc.online} onClick={() => command('network-test', 'Đã gửi lệnh test mạng')}>Test mạng</Button>
          <Button disabled={busy || !pc.online} onClick={() => command('refresh', 'Đã yêu cầu kiểm tra lại Sunshine')}>Kiểm tra lại Sunshine</Button>
        </SpaceBetween>
      }>{pc.name}</Header>
    }>
      <SpaceBetween size="l">
        {pc.advice && <Alert type="warning" header={pc.status}>{pc.advice}</Alert>}
        {pc.lease && (
          <Alert type="info" header={phaseLabel(pc.lease.phase)}
            action={pc.lease.phase === 'dirty' && <Button disabled={busy} onClick={clean}>Xác nhận đã khôi phục desktop sạch</Button>}>
            {pc.lease.phase === 'running' ? `Hết hạn ${formatTime(pc.lease.until)}` : undefined}
          </Alert>
        )}
        <Notice message={message} onDismiss={clear} />
        <KeyValuePairs columns={4} items={[
          { label: 'Trạng thái', value: <Badge state={pc.state}>{stateLabel(pc.state)}</Badge> },
          { label: 'Đường kết nối', value: connectLabels[pc.connect_mode] ?? '—' },
          { label: 'Agent', value: pc.agent_version || '—' },
          { label: 'Sunshine', value: pc.sunshine_version || '—' },
          { label: 'Lần cuối thấy', value: formatTime(pc.last_seen * 1000) },
          { label: 'Giá hiện tại', value: `${formatVnd(pc.price)}/giờ` },
        ]} />
        <ExpandableSection headerText="Cấu hình cho thuê" variant="footer">
          <form onSubmit={save}>
            <Form actions={<Button variant="primary" formAction="submit" loading={busy} disabled={!valid}>Lưu</Button>}>
              <ColumnLayout columns={4}>
                <FormField label="Tên hiển thị" errorText={errors.name}>
                  <Input value={form.name} onChange={({ detail }) => setForm({ ...form, name: [...detail.value].slice(0, 100).join('') })} />
                </FormField>
                <FormField label="Giá (VND/giờ)" errorText={errors.price}>
                  <Input type="number" value={form.price} onChange={({ detail }) => setForm({ ...form, price: detail.value })} />
                </FormField>
                <FormField label="Lượt thử (phút)" constraintText="Chỉ áp dụng cho lượt cấp sau." errorText={errors.minutes}>
                  <Input type="number" inputMode="numeric" value={form.minutes} onChange={({ detail }) => setForm({ ...form, minutes: detail.value })} />
                </FormField>
                <FormField label="Cho thuê">
                  <Toggle checked={form.enabled} onChange={({ detail }) => setForm({ ...form, enabled: detail.checked })}>Mở cho thuê</Toggle>
                </FormField>
              </ColumnLayout>
            </Form>
          </form>
        </ExpandableSection>
        <ExpandableSection headerText="Giám sát" variant="footer" expanded={monitoring}
          onChange={({ detail }) => setMonitoring(detail.expanded)}>
          {monitoring && <Monitoring agent={pc.agent} />}
        </ExpandableSection>
      </SpaceBetween>
    </Container>
  );
}

// Chỉ mount khi mở khối "Giám sát" để không poll số liệu của PC không ai xem.
function Monitoring({ agent }: { agent: string }) {
  const id = encodeURIComponent(agent);
  const metrics = usePoll(() => api<Metric[]>(`/host/pcs/${id}/metrics?hours=6`), 30_000);
  const network = usePoll(() => api<Network[]>(`/host/pcs/${id}/network`), 60_000);
  const rows = metrics.data ?? [];
  const series = (key: keyof Metric) => rows.map((row) => ({ time: row.time, value: row[key] as number | null }));

  return (
    <SpaceBetween size="l">
      <ColumnLayout columns={3}>
        <LineChart title="CPU" unit="%" max={100} points={series('cpu_pct')} />
        <LineChart title="GPU" unit="%" max={100} points={series('gpu_util')} />
        <LineChart title="RTT tới server" unit=" ms" points={series('rtt_avg_ms')} />
      </ColumnLayout>
      <ExpandableSection headerText="Bảng số liệu (30 điểm gần nhất)">
        <DataTable variant="embedded" filter={false} items={metrics.data && rows.slice(-30).reverse()} trackBy="time" empty="Chưa có số liệu." columns={[
          { id: 'time', header: 'Thời điểm', cell: (r) => r.time },
          { id: 'cpu', header: 'CPU %', cell: (r) => r.cpu_pct ?? '—' },
          { id: 'gpu', header: 'GPU %', cell: (r) => r.gpu_util ?? '—' },
          { id: 'rtt', header: 'RTT ms', cell: (r) => r.rtt_avg_ms ?? '—' },
          { id: 'idle', header: 'Idle (giây)', cell: (r) => r.idle_sec ?? '—' },
        ]} />
      </ExpandableSection>
      <DataTable title="Test mạng gần nhất" variant="embedded" filter={false} items={network.data?.slice(0, 5)} trackBy="time"
        empty="Chưa có kết quả test mạng." columns={[
          { id: 'time', header: 'Thời điểm', cell: (r) => r.time },
          { id: 'ip', header: 'IP / nhà mạng', cell: (r) => `${r.public_ip} ${r.isp}` },
          { id: 'nat', header: 'NAT', cell: (r) => r.nat_mapping || '—' },
          { id: 'down', header: 'Tải xuống', cell: (r) => `${r.down_mbps ?? '—'} Mbps` },
          { id: 'up', header: 'Tải lên', cell: (r) => `${r.up_mbps ?? '—'} Mbps` },
          { id: 'ping', header: 'Ping', cell: (r) => `${r.ping_ms ?? '—'} ms` },
        ]} />
    </SpaceBetween>
  );
}

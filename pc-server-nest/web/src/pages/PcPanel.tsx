import { Button, Stack, Text, Title } from '@mantine/core';
import { ReactNode, useState } from 'react';
import { api } from '../api';
import { Icon } from '../icons';
import { formatShort, formatTime, readiness, shortId } from '../lib/format';
import { t } from '../lib/i18n';
import { Pc, pcGroup, pcReason, pcSpecs, pcStatus } from '../lib/pcs';
import { Callout, CopyId, DataTable, Pill, usePoll } from '../ui';
import type { AttemptEvent } from './admin-types';
import { LineChart } from './Chart';

interface Metric { time: string; cpu_pct: number | null; gpu_util: number | null; rtt_avg_ms: number | null }
interface Network { time: string; public_ip: string; isp: string; nat_mapping: string; down_mbps: number; up_mbps: number; ping_ms: number }

export function PcPill({ pc }: { pc: Pc }) {
  const { tone, label } = pcStatus(pc);
  return <Pill tone={tone}>{label}</Pill>;
}

// Nội dung khung chi tiết một PC: quản trị (scope admin) và chủ máy (scope host) xem cùng bố cục.
// children: phần riêng của từng khu (form cấu hình, nút lệnh).
export function PcDetails({ pc, scope, children }: { pc: Pc; scope: 'admin' | 'host'; children: ReactNode }) {
  const status = pcStatus(pc);
  const group = pcGroup(pc);
  return (
    <Stack gap="md">
      <div>
        <Title order={3} fz={20}>{pc.name}</Title>
        <Text c="dimmed" fz={13}>{pcSpecs(pc) || t('panel.noHardware')}</Text>
        <Text c="dimmed" fz={13} component="div">
          <CopyId value={pc.agent} short={shortId(pc.agent)} />
          {scope === 'admin' && <Owner id={pc.owner} />}
          {' '}· agent {pc.agent_version || '—'}
        </Text>
      </div>
      <Callout tone={status.tone} title={status.label}>{group === 'ready' && !pc.advice ? undefined : pcReason(pc, Date.now(), scope === 'host')}</Callout>
      <section>
        <div className="eyebrow">{t('panel.readiness')}</div>
        <dl className="checks">
          {readiness(pc).map((check) => (
            <div key={check.label} className={check.ok ? 'tone-green' : check.pending ? 'tone-gray' : 'tone-yellow'}>
              <dt>{check.label}</dt>
              <dd><Icon name={check.ok ? 'check' : check.pending ? 'clock' : 'alert'} size={15} />{check.text}</dd>
            </div>
          ))}
          <div><dt>{t('panel.lastSeen')}</dt><dd>{formatTime(pc.last_seen * 1000)}</dd></div>
        </dl>
      </section>
      {children}
      <Charts pc={pc} scope={scope} />
      {scope === 'admin' ? <Events agent={pc.agent} /> : <NetworkTests agent={pc.agent} />}
    </Stack>
  );
}

function Charts({ pc, scope }: { pc: Pc; scope: 'admin' | 'host' }) {
  const { data } = usePoll(() => api<Metric[]>(`/${scope}/pcs/${encodeURIComponent(pc.agent)}/metrics?hours=6`), 30_000);
  const series = (key: 'cpu_pct' | 'gpu_util' | 'rtt_avg_ms') => (data ?? []).map((row) => ({ time: row.time, value: row[key] }));
  return (
    <section>
      <div className="eyebrow">{t('panel.charts')}</div>
      <LineChart title="GPU" unit="%" max={100} points={series('gpu_util')} />
      <LineChart title="CPU" unit="%" max={100} points={series('cpu_pct')} />
      <LineChart title={t('panel.rtt')} unit=" ms" points={series('rtt_avg_ms')} />
    </section>
  );
}

// i18n: chỉ quản trị
function Owner({ id }: { id: string }) {
  return <> · chủ {id ? <span title={id}>{shortId(id)}</span> : '—'}</>;
}

function Events({ agent }: { agent: string }) {
  const { data } = usePoll(() => api<Array<AttemptEvent & { attempt: string }>>(`/admin/pcs/${encodeURIComponent(agent)}/events`), 30_000);
  return (
    <section>
      <div className="eyebrow">Sự kiện gần đây</div>
      {data?.length === 0 && <Text c="dimmed" fz={13}>Chưa có sự kiện phiên nào.</Text>}
      <ul className="events">
        {data?.map((event, i) => (
          <li key={i}>
            <span className="sub" title={formatTime(event.at_ms)}>{formatShort(event.at_ms)}</span>
            <span><b>{event.source} · {event.kind}</b> <code className="sub">{event.attempt.slice(0, 12)}</code><br />{event.detail}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
// i18n: hết

// Chỉ tải khi mở để không poll số liệu không ai xem.
function NetworkTests({ agent }: { agent: string }) {
  const [open, setOpen] = useState(false);
  return (
    <section>
      <Button variant="subtle" size="compact-sm" color="gray" aria-expanded={open} onClick={() => setOpen(!open)}
        leftSection={<span className={open ? 'turn open' : 'turn'}><Icon name="chevron" size={14} /></span>}>{t('panel.network')}</Button>
      {open && <NetworkTable agent={agent} />}
    </section>
  );
}

function NetworkTable({ agent }: { agent: string }) {
  const { data } = usePoll(() => api<Network[]>(`/host/pcs/${encodeURIComponent(agent)}/network`), 60_000);
  return (
    <DataTable variant="embedded" filter={false} items={data?.slice(0, 5)} trackBy="time" empty={t('panel.noNetwork')} columns={[
      { id: 'time', header: t('panel.testTime'), cell: (r) => <>{r.time.slice(0, 16)}<br /><span className="sub">{r.public_ip} {r.isp}</span></> },
      { id: 'speed', header: t('panel.speed'), cell: (r) => `${r.down_mbps ?? '—'} / ${r.up_mbps ?? '—'} Mbps` },
      { id: 'ping', header: 'Ping', cell: (r) => <>{r.ping_ms ?? '—'} ms<br /><span className="sub">NAT {r.nat_mapping || '—'}</span></> },
    ]} />
  );
}

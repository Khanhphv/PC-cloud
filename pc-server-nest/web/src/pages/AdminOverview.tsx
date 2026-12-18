import { Anchor, Button } from '@mantine/core';
import { MouseEvent, ReactNode, useState } from 'react';
import { api } from '../api';
import { shortId } from '../lib/format';
import { attentionList, chartSummary, Day, frameRate, longOffline } from '../lib/overview';
import { countGroups, pcGroup, pcReason, pcSpecs, pcStatus } from '../lib/pcs';
import { canStop, remaining } from '../lib/sessions';
import { navigate } from '../shell';
import { Callout, DataTable, Empty, ErrorText, Page, Pill, Section, Stat, usePoll } from '../ui';
import type { Fleet, Session } from './admin-types';

export function OverviewPage() {
  const { data, error } = usePoll(async () => {
    const [fleet, sessions, day] = await Promise.all([api<Fleet>('/admin/pcs'), api<Session[]>('/admin/sessions'), api<Day>('/admin/overview')]);
    return { pcs: fleet.pcs, sessions, day };
  }, 10_000);
  const now = Date.now();
  const pcs = data?.pcs;
  const counts = pcs && countGroups(pcs);
  const attention = pcs && attentionList(pcs, now);
  const running = data?.sessions.filter(canStop);
  const offline = pcs ? longOffline(pcs, now) : 0;
  const day = data?.day;

  return (
    <Page title="Tổng quan" description={new Date(now).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', weekday: 'long', day: 'numeric', month: 'numeric', year: 'numeric' })}>
      <ErrorText>{error}</ErrorText>
      <div className="stats">
        <Stat label="PC online" value={pcs?.filter((pc) => pc.online).length} total={pcs?.length} hint={offline ? `${offline} máy offline quá 1 giờ` : 'Không có máy offline lâu'} />
        <Stat label="Đang cho thuê" value={counts?.renting} tone="blue" hint={`${counts?.ready ?? 0} máy đang sẵn sàng`} />
        <Stat label="Cần xử lý" value={attention?.length} tone="yellow" hint={counts && attention?.length ? `${counts.needs_action} lỗi · ${counts.cleaning} chờ dọn` : 'Không có việc chờ'} />
        <Stat label="Lên hình hôm nay" value={day?.framed} total={day && day.framed + day.failed} hint={day && frameRate(day)} />
      </div>
      <div className="overview-row">
        <Section title="Đội máy" actions={<SpaLink href="/app/admin/fleet">Mở Đội máy</SpaLink>}>
          {pcs?.length ? (
            <ul className="fleet-tiles">
              {pcs.map((pc) => {
                const { tone, label } = pcStatus(pc);
                return (
                  <li key={pc.agent} className={`tone-${tone}`} title={pcReason(pc, now)}>
                    <b>{pc.name}</b><span>{pcSpecs({ gpu: pc.gpu, cpu: '', ram_mb: 0 }) || 'GPU chưa rõ'}</span>
                    <strong><span className="pill-dot" />{pcGroup(pc) === 'renting' ? pcReason(pc, now) : label}</strong>
                  </li>
                );
              })}
            </ul>
          ) : <Empty>{pcs ? 'Chưa có PC nào đăng ký cho thuê.' : 'Đang tải…'}</Empty>}
        </Section>
        <Section title="Cần xử lý ngay">
          <div className="attention">
            {attention?.slice(0, 5).map(({ pc, tone, title, text }) => <Callout key={pc.agent} tone={tone} title={title}>{text}</Callout>)}
            {attention && attention.length > 5 && <SpaLink href="/app/admin/fleet">Còn {attention.length - 5} máy khác</SpaLink>}
            {attention?.length === 0 && <Empty>Mọi PC đang ổn.</Empty>}
          </div>
        </Section>
      </div>
      <div className="overview-row">
        <Section title="Lần kết nối hôm nay, theo giờ" description={day && chartSummary(day)}>
          {day && day.framed + day.failed > 0 && <HourChart day={day} />}
        </Section>
        <DataTable title="Phiên đang chạy" items={running} trackBy="attempt" filter={false} empty="Không có phiên nào đang chạy."
          actions={<SpaLink href="/app/admin/sessions">Tất cả</SpaLink>} columns={[
            { id: 'pc', header: 'PC · người thuê', cell: (s) => <><b>{s.name}</b><div className="sub" title={s.discord_id}>{shortId(s.discord_id)}</div></> },
            { id: 'left', header: 'Còn lại', cell: (s) => {
              const left = remaining(s, now);
              return left.text === '—' ? <Pill tone="gray">Chờ hình</Pill> : <span className={left.urgent ? 'urgent' : undefined}>{left.text}</span>;
            } },
          ]} />
      </div>
    </Page>
  );
}

function SpaLink({ href, children }: { href: string; children: ReactNode }) {
  const follow = (event: MouseEvent) => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(href);
  };
  return <Anchor href={href} onClick={follow} fz={13}>{children}</Anchor>;
}

const chart = { width: 720, height: 170, left: 28, top: 8, bottom: 20 };

// Cột chồng theo giờ: lên hình (xanh) + không lên hình (đỏ), kèm bảng số liệu.
function HourChart({ day }: { day: Day }) {
  const [hover, setHover] = useState<number>();
  const [table, setTable] = useState(false);
  // Trục chỉ ghi số nguyên: đỉnh trục là số chẵn.
  const peak = Math.max(...day.hours.map((h) => h.framed + h.failed));
  const top = Math.max(2, peak + (peak % 2));
  const slot = (chart.width - chart.left) / 24;
  const unit = (chart.height - chart.top - chart.bottom) / top;
  const base = chart.height - chart.bottom;
  const current = hover === undefined ? undefined : day.hours[hover];
  const bar = (x: number, bottom: number, height: number, rounded: boolean) => {
    const w = slot - 8;
    const r = rounded ? Math.min(4, height) : 0;
    return `M${x},${bottom}v${-(height - r)}q0,${-r} ${r},${-r}h${w - 2 * r}q${r},0 ${r},${r}v${height - r}z`;
  };
  return (
    <figure className="chart">
      <div className="legend"><span className="framed">Lên hình</span><span className="failed">Không lên hình</span></div>
      <div className="chart-plot">
        <svg viewBox={`0 0 ${chart.width} ${chart.height}`} role="img" aria-label={chartSummary(day)} onPointerLeave={() => setHover(undefined)}>
          {[0, top / 2, top].map((v) => (
            <g key={v}>
              <line className="grid" x1={chart.left} x2={chart.width} y1={base - v * unit} y2={base - v * unit} />
              <text className="axis" x={chart.left - 6} y={base - v * unit + 3} textAnchor="end">{v}</text>
            </g>
          ))}
          {day.hours.map((hour, i) => {
            const x = chart.left + i * slot + 4;
            const framed = hour.framed * unit;
            // Khe 2px giữa hai đoạn chồng nhau.
            const gap = hour.framed && hour.failed ? 2 : 0;
            return (
              <g key={i} onPointerEnter={() => setHover(i)}>
                <rect x={chart.left + i * slot} y={chart.top} width={slot} height={base - chart.top} className={hover === i ? 'slot active' : 'slot'} />
                {hour.framed > 0 && <path className="bar-framed" d={bar(x, base, framed, !hour.failed)} />}
                {hour.failed > 0 && <path className="bar-failed" d={bar(x, base - framed - gap, hour.failed * unit - gap, true)} />}
                {i % 6 === 0 && <text className="axis" x={x} y={chart.height - 5}>{i}h</text>}
              </g>
            );
          })}
        </svg>
        {current && (
          <div className="tooltip" style={{ left: `${Math.min(88, Math.max(12, ((chart.left + (hover! + 0.5) * slot) / chart.width) * 100))}%` }}>
            <strong>{hover}h–{hover! + 1}h</strong><span>{current.framed} lên hình · {current.failed} không lên hình</span>
          </div>
        )}
      </div>
      <Button size="compact-xs" variant="subtle" color="gray" aria-expanded={table} onClick={() => setTable(!table)}>{table ? 'Ẩn bảng số liệu' : 'Xem bảng số liệu'}</Button>
      {table && (
        <DataTable variant="embedded" filter={false} trackBy="hour" empty="Chưa có số liệu." items={day.hours.map((h, hour) => ({ ...h, hour: String(hour) })).filter((h) => h.framed + h.failed > 0)} columns={[
          { id: 'hour', header: 'Giờ', cell: (h) => `${h.hour}h` },
          { id: 'framed', header: 'Lên hình', cell: (h) => h.framed },
          { id: 'failed', header: 'Không lên hình', cell: (h) => h.failed },
        ]} />
      )}
    </figure>
  );
}

import { useMemo, useState } from 'react';
import { t } from '../lib/i18n';

export interface Point { time: string; value: number | null }

const width = 320;
const height = 110;
const pad = { left: 34, right: 8, top: 8, bottom: 18 };

// Biểu đồ đường 1 series (small multiples: mỗi số đo một biểu đồ, không dùng 2 trục y).
// Crosshair bám điểm gần nhất + tooltip; bảng số liệu đi kèm ở trang gọi.
export function LineChart({ title, unit, points, max }: { title: string; unit: string; points: Point[]; max?: number }) {
  const [hover, setHover] = useState<number>();
  const values = points.map((p) => p.value).filter((v): v is number => v !== null && Number.isFinite(v));
  const top = max ?? Math.max(1, ...values) * 1.1;
  const x = (i: number) => pad.left + (points.length <= 1 ? 0 : (i / (points.length - 1)) * (width - pad.left - pad.right));
  const y = (v: number) => pad.top + (1 - Math.min(v, top) / top) * (height - pad.top - pad.bottom);

  const path = useMemo(() => {
    let d = '';
    let pen = false;
    points.forEach((p, i) => {
      if (p.value === null || !Number.isFinite(p.value)) { pen = false; return; }
      d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`;
      pen = true;
    });
    return d;
  }, [points, top]);

  const nearest = (clientX: number, rect: DOMRect) => {
    const px = ((clientX - rect.left) / rect.width) * width;
    const i = Math.round(((px - pad.left) / (width - pad.left - pad.right)) * (points.length - 1));
    return Math.max(0, Math.min(points.length - 1, i));
  };
  const current = hover === undefined ? undefined : points[hover];
  const latest = values.at(-1);

  return (
    <figure className="chart">
      <figcaption><span>{title}</span><strong>{latest === undefined ? '—' : `${latest.toFixed(1)}${unit}`}</strong></figcaption>
      {points.length === 0 ? <p className="empty">{t('chart.empty')}</p> : (
        <div className="chart-plot">
          <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={t('chart.points', { title, count: points.length })}
            onPointerMove={(e) => setHover(nearest(e.clientX, e.currentTarget.getBoundingClientRect()))}
            onPointerLeave={() => setHover(undefined)}>
            {[0, 0.5, 1].map((f) => (
              <g key={f}>
                <line className="grid" x1={pad.left} x2={width - pad.right} y1={y(top * f)} y2={y(top * f)} />
                <text className="axis" x={pad.left - 4} y={y(top * f) + 3} textAnchor="end">{Math.round(top * f)}</text>
              </g>
            ))}
            <text className="axis" x={pad.left} y={height - 4}>{points[0]?.time.slice(11, 16)}</text>
            <text className="axis" x={width - pad.right} y={height - 4} textAnchor="end">{points.at(-1)?.time.slice(11, 16)}</text>
            <path className="series" d={path} />
            {current && current.value !== null && (
              <g>
                <line className="crosshair" x1={x(hover!)} x2={x(hover!)} y1={pad.top} y2={height - pad.bottom} />
                <circle className="marker" cx={x(hover!)} cy={y(current.value)} r={4} />
              </g>
            )}
          </svg>
          {current && (
            <div className="tooltip" style={{ left: `${(x(hover!) / width) * 100}%` }}>
              <strong>{current.value === null ? '—' : `${current.value.toFixed(1)}${unit}`}</strong>
              <span>{current.time.slice(11, 19)}</span>
            </div>
          )}
        </div>
      )}
    </figure>
  );
}

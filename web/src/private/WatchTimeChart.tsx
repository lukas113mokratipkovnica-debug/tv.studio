import { useId, useState } from 'react';

import type { Stats } from './client';
import { formatBucket, formatHours, formatInteger } from '../lib/format';

const WIDTH = 720;
const HEIGHT = 240;
const PAD = { top: 16, right: 12, bottom: 28, left: 44 };

function niceMax(value: number): number {
  if (value <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 2.5, 5, 10]) {
    if (value <= step * magnitude) return step * magnitude;
  }
  return 10 * magnitude;
}

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${formatInteger(seconds)} sec`;
  if (seconds < 3600) return `${formatInteger(Math.round(seconds / 60))} min`;
  return `${formatHours(seconds / 3600)} hr`;
}

/** Single-series bar chart of watch time per hour (24 hours) or per day (7/30 days). */
export function WatchTimeChart({ stats }: { stats: Stats }) {
  const [hover, setHover] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);
  const titleId = useId();
  const series = stats.series;
  const maxSeconds = Math.max(...series.map((p) => p.seconds), 0);
  // Pick a unit that keeps the axis readable for small totals.
  const unit = maxSeconds >= 3600 ? 'hours' : maxSeconds >= 60 ? 'minutes' : 'seconds';
  const divisor = unit === 'hours' ? 3600 : unit === 'minutes' ? 60 : 1;
  const top = niceMax(maxSeconds / divisor);
  const plotW = WIDTH - PAD.left - PAD.right;
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const slot = plotW / series.length;
  const gap = 2;
  const barW = Math.max(2, Math.min(28, slot - gap));
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * top);
  const labelEvery = series.length > 12 ? Math.ceil(series.length / 8) : 1;
  const empty = maxSeconds === 0;

  return (
    <figure className="chart" aria-labelledby={titleId}>
      <figcaption className="chart__header">
        <span id={titleId} className="chart__title">
          Watch time per {stats.bucket === 'hour' ? 'hour' : 'day'} ({unit}, UTC)
        </span>
        <button type="button" className="link-button" onClick={() => setShowTable((v) => !v)} aria-expanded={showTable}>
          {showTable ? 'Hide table' : 'Show as table'}
        </button>
      </figcaption>
      <div className="chart__plot">
        <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={`Watch time chart, ${series.length} bars`}>
          {ticks.map((t) => {
            const y = PAD.top + plotH - (t / top) * plotH;
            return (
              <g key={t}>
                <line x1={PAD.left} x2={WIDTH - PAD.right} y1={y} y2={y} className="chart__grid" />
                <text x={PAD.left - 8} y={y + 4} textAnchor="end" className="chart__axis">
                  {formatHours(t)}
                </text>
              </g>
            );
          })}
          {series.map((point, i) => {
            const value = point.seconds / divisor;
            const h = (value / top) * plotH;
            const x = PAD.left + i * slot + (slot - barW) / 2;
            const y = PAD.top + plotH - h;
            const r = Math.min(4, barW / 2, h);
            // Rounded data end at the top, square at the baseline.
            const d =
              h <= 0
                ? ''
                : `M${x},${PAD.top + plotH} V${y + r} Q${x},${y} ${x + r},${y} H${x + barW - r} Q${x + barW},${y} ${x + barW},${y + r} V${PAD.top + plotH} Z`;
            return (
              <g
                key={point.start}
                onPointerEnter={() => setHover(i)}
                onPointerLeave={() => setHover(null)}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
                tabIndex={0}
                aria-label={`${formatBucket(point.start, stats.bucket)}: ${formatDuration(point.seconds)}`}
              >
                <rect x={PAD.left + i * slot} y={PAD.top} width={slot} height={plotH} fill="transparent" />
                {d && <path d={d} className={`chart__bar${hover === i ? ' is-hover' : ''}`} />}
                {i % labelEvery === 0 && (
                  <text x={PAD.left + i * slot + slot / 2} y={HEIGHT - 8} textAnchor="middle" className="chart__axis">
                    {formatBucket(point.start, stats.bucket)}
                  </text>
                )}
              </g>
            );
          })}
          <line x1={PAD.left} x2={WIDTH - PAD.right} y1={PAD.top + plotH} y2={PAD.top + plotH} className="chart__baseline" />
        </svg>
        {hover !== null && series[hover] && (
          <div
            className="chart__tooltip"
            role="status"
            style={{ left: `${Math.min(88, Math.max(12, ((PAD.left + hover * slot + slot / 2) / WIDTH) * 100))}%` }}
          >
            <strong>{formatBucket(series[hover].start, stats.bucket)}</strong>
            <span>{formatDuration(series[hover].seconds)} watched</span>
          </div>
        )}
        {empty && <p className="chart__empty">No watch time in this period yet.</p>}
      </div>
      {showTable && (
        <table className="data-table">
          <thead>
            <tr>
              <th scope="col">{stats.bucket === 'hour' ? 'Hour (UTC)' : 'Day (UTC)'}</th>
              <th scope="col">Watch time</th>
            </tr>
          </thead>
          <tbody>
            {series.map((p) => (
              <tr key={p.start}>
                <td>{formatBucket(p.start, stats.bucket)}</td>
                <td>{formatDuration(p.seconds)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </figure>
  );
}

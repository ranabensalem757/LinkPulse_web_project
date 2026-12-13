import { LATENCY_RANGES, RANGE_MINUTES, axisLabels, formatAxisLabel } from './latency-range';

describe('latency ranges', () => {
  it('offers minute scales before the long ones', () => {
    expect(LATENCY_RANGES.map(r => r.value)).toEqual(['5m', '15m', '30m', '1h', '24h', '7d']);
    expect(RANGE_MINUTES['15m']).toBe(15);
  });

  it('adapts the axis labels to the scale', () => {
    const iso = new Date(2026, 11, 13, 9, 5, 30).toISOString();
    expect(formatAxisLabel(iso, '5m')).toBe('09:05:30');
    expect(formatAxisLabel(iso, '15m')).toBe('09:05');
    expect(formatAxisLabel(iso, '7d')).toBe('13/12');
  });

  it('spreads at most six labels over the real timestamps', () => {
    const start = new Date(2026, 11, 13, 9, 0).getTime();
    const points = Array.from({ length: 15 }, (_, i) => ({ timestamp: new Date(start + i * 60_000).toISOString() }));
    const labels = axisLabels(points, '15m');
    expect(labels.length).toBe(6);
    expect(labels[0]).toBe('09:00');
    expect(labels[5]).toBe('09:14');
    expect(axisLabels(points.slice(0, 1), '15m')).toEqual([]);
  });
});

/** Périodes proposées sur les courbes de latence (mêmes valeurs que l'API `?range=`). */
export type LatencyRange = '5m' | '15m' | '30m' | '1h' | '24h' | '7d';

export const LATENCY_RANGES: readonly { value: LatencyRange; label: string; title: string }[] = [
  { value: '5m', label: '5 min', title: '5 dernières minutes' },
  { value: '15m', label: '15 min', title: '15 dernières minutes' },
  { value: '30m', label: '30 min', title: '30 dernières minutes' },
  { value: '1h', label: '1 h', title: 'dernière heure' },
  { value: '24h', label: '24 h', title: '24 dernières heures' },
  { value: '7d', label: '7 j', title: '7 derniers jours' },
];

export const DEFAULT_LATENCY_RANGE: LatencyRange = '24h';

/** Durée couverte par chaque période, en minutes. */
export const RANGE_MINUTES: Record<LatencyRange, number> = {
  '5m': 5,
  '15m': 15,
  '30m': 30,
  '1h': 60,
  '24h': 24 * 60,
  '7d': 7 * 24 * 60,
};

export function rangeTitle(range: LatencyRange): string {
  return LATENCY_RANGES.find(r => r.value === range)?.title ?? '';
}

/** Libellé d'axe adapté à l'échelle : secondes pour 5 min, date pour 7 jours, sinon heure:minute. */
export function formatAxisLabel(iso: string, range: LatencyRange): string {
  const date = new Date(iso);
  if (range === '7d') return date.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });
  if (range === '5m') {
    return date.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }
  return date.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
}

/** Jusqu'à `count` étiquettes réparties sur les horodatages réels de la courbe. */
export function axisLabels(points: readonly { timestamp: string }[], range: LatencyRange, count = 6): string[] {
  if (points.length < 2) return [];
  const n = Math.min(count, points.length);
  return Array.from({ length: n }, (_, i) =>
    formatAxisLabel(points[Math.round((i * (points.length - 1)) / (n - 1))].timestamp, range),
  );
}

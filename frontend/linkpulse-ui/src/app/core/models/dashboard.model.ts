import { LatencyPoint } from './site.model';
import { LatencyRange } from './latency-range';

export interface DashboardSummary {
  globalAvailability: number;    // percentage
  avgResponseTimeMs: number;
  monitoredSitesCount: number;
  openIncidentsCount: number;
  hasActiveIncident: boolean;
  activeIncidentSiteName: string | null;
  activeIncidentId: string | null;
}

export interface LatencySeries {
  range: LatencyRange;
  points: LatencyPoint[];
  thresholdMs: number;
  /** Largeur d'une tranche de la courbe, en secondes (60 pour « 15 min »). */
  stepSeconds?: number;
}

export interface RecentEvent {
  id: string;
  timestamp: string;   // ISO
  type:
    | 'incident_opened'
    | 'incident_closed'
    | 'check_ok'
    | 'check_fail'
    | 'site_added'
    | 'site_paused'
    | 'site_resumed'
    | 'ssl_expiring';
  message: string;
  siteName: string;
  severity: 'info' | 'warning' | 'critical' | 'success';
}

export interface DiagnosticResult {
  siteId: string;
  siteName: string;
  siteUrl: string;
  ranAt: string;         // ISO
  dnsResolved: boolean;
  dnsLatencyMs: number | null;
  httpStatus: number | null;
  httpResponseTimeMs: number | null;
  tlsValid: boolean | null;
  tlsExpiry: string | null;
  probe: string;
  errorCategory: string | null;
  summary: string;
}

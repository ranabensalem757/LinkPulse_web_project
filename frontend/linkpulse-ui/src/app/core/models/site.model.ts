import { LatencyRange } from './latency-range';

export type StatusType = 'online' | 'offline' | 'paused' | 'unknown';

export interface Site {
  id: string;
  name: string;
  url: string;
  status: StatusType;
  responseTimeMs: number;
  availability30d: number;
  lastCheckedAt: string;
  /** Dernier code HTTP reçu (null si aucune réponse). */
  lastHttpStatus?: number | null;
  checkIntervalSeconds: number;
  isEnabled: boolean;
  region: string;
}

export interface LatencyPoint {
  timestamp: string;
  valueMs: number;
}

export interface CheckResult {
  id: string;
  siteId: string;
  checkedAt: string;
  success: boolean;
  httpStatus: number | null;
  responseTimeMs: number | null;
  probe: string;
  result: 'ok' | 'timeout' | 'http_error' | 'dns_error' | 'tls_error' | 'blocked';
  tlsExpiry: string | null;
}

export interface LatencySeries {
  range: LatencyRange;
  points: LatencyPoint[];
  thresholdMs: number;
  /** Largeur d'une tranche de la courbe, en secondes (60 pour « 15 min »). */
  stepSeconds?: number;
}

export interface AddSitePayload {
  name: string;
  url: string;
  checkIntervalSeconds: number;
}
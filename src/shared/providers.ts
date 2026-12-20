/**
 * Catálogo de fontes de dados, partilhado entre o cliente (modo "direct")
 * e o Worker (functions/api). Todas as fontes de telemetria falam o formato
 * readsb v2 (array `ac`), por isso trocar de fornecedor é só mudar a ordem.
 */

export interface LiveQuery {
  lat: number;
  lon: number;
  /** Raio em milhas náuticas (máx. MAX_RADIUS_NM). */
  distNm: number;
}

export interface TelemetryProvider {
  id: string;
  name: string;
  live(q: LiveQuery): string;
  callsign(cs: string): string;
  hex(hex: string): string;
}

export const MAX_RADIUS_NM = 250;
export const CALLSIGN_RE = /^[A-Z0-9]{2,8}$/;
export const HEX_RE = /^[0-9a-f]{6}$/;

const c = (n: number) => n.toFixed(2);
const d = (n: number) => Math.max(1, Math.min(MAX_RADIUS_NM, Math.ceil(n)));

/** Ordem = prioridade de failover. */
export const TELEMETRY_PROVIDERS: TelemetryProvider[] = [
  {
    id: 'adsblol',
    name: 'adsb.lol',
    live: (q) => `https://api.adsb.lol/v2/lat/${c(q.lat)}/lon/${c(q.lon)}/dist/${d(q.distNm)}`,
    callsign: (cs) => `https://api.adsb.lol/v2/callsign/${cs}`,
    hex: (h) => `https://api.adsb.lol/v2/hex/${h}`,
  },
  {
    id: 'adsbfi',
    name: 'adsb.fi',
    live: (q) => `https://opendata.adsb.fi/api/v3/lat/${c(q.lat)}/lon/${c(q.lon)}/dist/${d(q.distNm)}`,
    callsign: (cs) => `https://opendata.adsb.fi/api/v2/callsign/${cs}`,
    hex: (h) => `https://opendata.adsb.fi/api/v2/hex/${h}`,
  },
  {
    id: 'airplaneslive',
    name: 'airplanes.live',
    live: (q) => `https://api.airplanes.live/v2/point/${c(q.lat)}/${c(q.lon)}/${d(q.distNm)}`,
    callsign: (cs) => `https://api.airplanes.live/v2/callsign/${cs}`,
    hex: (h) => `https://api.airplanes.live/v2/hex/${h}`,
  },
];

export const ENRICH = {
  route: (cs: string) => `https://api.adsbdb.com/v0/callsign/${cs}`,
  airline: (icao: string) => `https://api.adsbdb.com/v0/airline/${icao}`,
  hexdbRoute: (cs: string) => `https://hexdb.io/api/v1/route/icao/${cs}`,
  hexdbAirport: (icao: string) => `https://hexdb.io/api/v1/airport/icao/${icao}`,
  aircraft: (hex: string) => `https://api.adsbdb.com/v0/aircraft/${hex}`,
  photo: (hex: string) => `https://api.planespotters.net/pub/photos/hex/${hex}`,
};

export function parseLiveQuery(lat: unknown, lon: unknown, dist: unknown): LiveQuery | null {
  const q = { lat: Number(lat), lon: Number(lon), distNm: Number(dist) };
  if (![q.lat, q.lon, q.distNm].every(Number.isFinite)) return null;
  if (Math.abs(q.lat) > 90 || Math.abs(q.lon) > 180 || q.distNm <= 0) return null;
  q.distNm = Math.min(q.distNm, MAX_RADIUS_NM);
  return q;
}

/** Status que justificam tentar o próximo fornecedor. */
const RETRYABLE = (s: number) => s === 403 || s === 408 || s === 429 || s >= 500;

/** Uma fonte que recusa (403) fica em pausa: insistir não ajuda e, no adsb.fi, conta para bloquear o IP. */
const BLOCKED_PAUSE_MS = 10 * 60_000;
/** Por host, até quando não pedir. Vive só na memória desta instância. */
export const blockedUntil = new Map<string, number>();

/** As fontes aceitam cerca de 1 pedido por segundo: depois de um 429 basta esperar um pouco. */
const RETRY_AFTER_429_MS = 1_200;

/** Início do corpo do erro, numa linha, para se perceber porque a fonte recusou. */
async function reason(res: Response): Promise<string> {
  const text = (await res.text().catch(() => '')).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return text ? ` (${text.slice(0, 120)})` : '';
}

/**
 * Tenta cada URL por ordem e devolve a primeira resposta não-retentável
 * (2xx ou 4xx definitivo como 404). Se todas falharem, repete uma vez a primeira
 * que só estava ocupada (429). Lança erro se ainda assim nenhuma responder.
 */
export async function fetchFirstOk(
  urls: string[],
  init: RequestInit = {},
  timeoutMs = 8000,
  retryDelayMs = RETRY_AFTER_429_MS,
): Promise<{ res: Response; index: number }> {
  const errors: string[] = [];
  let busy = -1;
  const attempt = async (index: number): Promise<Response | null> => {
    const url = urls[index]!;
    const host = new URL(url).host;
    if ((blockedUntil.get(host) ?? 0) > Date.now()) {
      errors.push(`${url} → em pausa (recusou há pouco)`);
      return null;
    }
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      if (!RETRYABLE(res.status)) return res;
      if (res.status === 403) blockedUntil.set(host, Date.now() + BLOCKED_PAUSE_MS);
      if (res.status === 429 && busy < 0) busy = index;
      errors.push(`${url} → HTTP ${res.status}${await reason(res)}`);
    } catch (e) {
      errors.push(`${url} → ${e instanceof Error ? e.message : String(e)}`);
    }
    return null;
  };

  for (const index of urls.keys()) {
    const res = await attempt(index);
    if (res) return { res, index };
  }
  if (busy >= 0) {
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    const res = await attempt(busy);
    if (res) return { res, index: busy };
  }
  throw new Error(`Todas as fontes falharam:\n${errors.join('\n')}`);
}

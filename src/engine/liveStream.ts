import { OhlcBar } from './types';

export interface LiveQuoteTick {
  symbol: string;
  yahooSymbol: string;
  price: number;
  prevClose: number;
  change: number;
  changePct: number;
  dayHigh?: number;
  dayLow?: number;
  dayVolume?: number;
  timestampMs: number;
  source:
    | 'FYERS_WS_1S'
    | 'FYERS_REST_QUOTE'
    | 'UPSTOX_REST_QUOTE'
    | 'ANGEL_REST_QUOTE'
    | 'DHAN_REST_QUOTE'
    | 'YAHOO_WS_STREAM'
    | 'YAHOO_QUOTE_POLL'
    | 'SNAPSHOT';
}

export type StreamServerMessage =
  | {
      type: 'stream:snapshot';
      serverTimeMs: number;
      quotes: Record<string, LiveQuoteTick>;
    }
  | {
      type: 'tick:batch';
      serverTimeMs: number;
      ticks: LiveQuoteTick[];
    };

export type StreamClientMessage = {
  type: 'stream:subscribe';
  focusSymbol: string;
  watchSymbols?: string[];
};

export interface DecodedYahooTick {
  id: string;
  price: number;
  timeMs?: number;
  changePercent?: number;
  dayVolume?: number;
  dayHigh?: number;
  dayLow?: number;
  change?: number;
  openPrice?: number;
  previousClose?: number;
}

function decodeBase64ToBytes(base64: string): Uint8Array | null {
  try {
    const cleaned = base64.trim();
    if (!cleaned || cleaned.length > 4096) return null;
    if (typeof Buffer !== 'undefined') {
      return new Uint8Array(Buffer.from(cleaned, 'base64'));
    }
    const binary = atob(cleaned);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function readVarintBigInt(
  bytes: Uint8Array,
  startOffset: number
): { value: bigint; nextOffset: number } | null {
  let value = 0n;
  let shift = 0n;
  let offset = startOffset;

  while (offset < bytes.length && shift <= 63n) {
    const b = bytes[offset++];
    value |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) {
      return { value, nextOffset: offset };
    }
    shift += 7n;
  }
  return null;
}

function decodeZigZag64(v: bigint): number {
  const signed = (v >> 1n) ^ -(v & 1n);
  return Number(signed);
}

/**
 * Pure protobuf wire decoder for Yahoo Finance real-time PricingData frames
 * emitted by wss://streamer.finance.yahoo.com (base64-encoded).
 */
export function decodeYahooPricingData(base64Payload: string): DecodedYahooTick | null {
  const bytes = decodeBase64ToBytes(base64Payload);
  if (!bytes || bytes.length < 4) return null;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const textDecoder = new TextDecoder('utf-8', { fatal: false });

  let id = '';
  let price: number | undefined;
  let timeMs: number | undefined;
  let changePercent: number | undefined;
  let dayVolume: number | undefined;
  let dayHigh: number | undefined;
  let dayLow: number | undefined;
  let change: number | undefined;
  let openPrice: number | undefined;
  let previousClose: number | undefined;

  let offset = 0;
  while (offset < bytes.length) {
    const tagRes = readVarintBigInt(bytes, offset);
    if (!tagRes) break;
    offset = tagRes.nextOffset;

    const tagNum = Number(tagRes.value);
    const fieldNumber = tagNum >>> 3;
    const wireType = tagNum & 0x07;

    if (wireType === 0) {
      const valRes = readVarintBigInt(bytes, offset);
      if (!valRes) break;
      offset = valRes.nextOffset;
      if (fieldNumber === 3) {
        const decoded = decodeZigZag64(valRes.value);
        if (Number.isFinite(decoded) && decoded > 0) {
          timeMs = decoded < 1e11 ? decoded * 1000 : decoded;
        }
      } else if (fieldNumber === 9) {
        const decoded = decodeZigZag64(valRes.value);
        if (Number.isFinite(decoded) && decoded >= 0) {
          dayVolume = Math.round(decoded);
        }
      }
    } else if (wireType === 1) {
      if (offset + 8 > bytes.length) break;
      offset += 8;
    } else if (wireType === 2) {
      const lenRes = readVarintBigInt(bytes, offset);
      if (!lenRes) break;
      offset = lenRes.nextOffset;
      const len = Number(lenRes.value);
      if (len < 0 || offset + len > bytes.length) break;
      if (fieldNumber === 1) {
        id = textDecoder.decode(bytes.subarray(offset, offset + len)).trim();
      }
      offset += len;
    } else if (wireType === 5) {
      if (offset + 4 > bytes.length) break;
      const val = view.getFloat32(offset, true);
      offset += 4;
      if (!Number.isFinite(val)) continue;
      if (fieldNumber === 2) price = Number(val.toFixed(2));
      else if (fieldNumber === 8) changePercent = Number(val.toFixed(2));
      else if (fieldNumber === 10) dayHigh = Number(val.toFixed(2));
      else if (fieldNumber === 11) dayLow = Number(val.toFixed(2));
      else if (fieldNumber === 12) change = Number(val.toFixed(2));
      else if (fieldNumber === 15) openPrice = Number(val.toFixed(2));
      else if (fieldNumber === 16) previousClose = Number(val.toFixed(2));
    } else {
      break;
    }
  }

  if (!id || price === undefined || !Number.isFinite(price) || price <= 0) {
    return null;
  }

  return {
    id,
    price,
    timeMs,
    changePercent,
    dayVolume,
    dayHigh,
    dayLow,
    change,
    openPrice,
    previousClose,
  };
}

/**
 * Idempotent, monotonic last-write-wins reducer for real-time quote updates.
 * Returns the same object reference when an incoming tick is stale or identical.
 */
export function mergeTickIntoQuotes(
  current: Record<string, LiveQuoteTick>,
  incoming: LiveQuoteTick
): Record<string, LiveQuoteTick> {
  const existing = current[incoming.symbol];
  if (existing) {
    if (incoming.timestampMs < existing.timestampMs) {
      return current;
    }
    if (
      incoming.timestampMs === existing.timestampMs &&
      incoming.price === existing.price &&
      incoming.changePct === existing.changePct &&
      incoming.dayVolume === existing.dayVolume
    ) {
      return current;
    }
  }
  return {
    ...current,
    [incoming.symbol]: incoming,
  };
}

export function mergeTickBatch(
  current: Record<string, LiveQuoteTick>,
  ticks: LiveQuoteTick[]
): Record<string, LiveQuoteTick> {
  if (ticks.length === 0) return current;
  let next = current;
  for (const tick of ticks) {
    next = mergeTickIntoQuotes(next, tick);
  }
  return next;
}

/**
 * Non-mutating patch that applies the latest live tick price to the rightmost
 * candlestick bar so the chart reflects real-time ticks without recalculating history.
 */
export function applyLiveTickToCandles(
  candles: OhlcBar[],
  tick: LiveQuoteTick | undefined
): OhlcBar[] {
  if (!tick || !Number.isFinite(tick.price) || tick.price <= 0 || candles.length === 0) {
    return candles;
  }
  const last = candles[candles.length - 1];
  const nextClose = Number(tick.price.toFixed(2));
  const nextHigh = Number(Math.max(last.high, nextClose).toFixed(2));
  const nextLow = Number(Math.min(last.low, nextClose).toFixed(2));
  const nextVolume =
    tick.dayVolume && tick.dayVolume > last.volume ? tick.dayVolume : last.volume;

  if (
    last.close === nextClose &&
    last.high === nextHigh &&
    last.low === nextLow &&
    last.volume === nextVolume
  ) {
    return candles;
  }

  const copy = candles.slice();
  copy[copy.length - 1] = {
    ...last,
    close: nextClose,
    high: nextHigh,
    low: nextLow,
    volume: nextVolume,
  };
  return copy;
}

/**
 * Deterministic millisecond-precision IST (UTC+05:30) formatter: HH:MM:SS.mmm
 */
export function formatIstTimeMs(ms: number): string {
  const safeMs = Number.isFinite(ms) ? ms : Date.now();
  const istDate = new Date(safeMs + 19_800_000); // +5h 30m
  const hh = String(istDate.getUTCHours()).padStart(2, '0');
  const mm = String(istDate.getUTCMinutes()).padStart(2, '0');
  const ss = String(istDate.getUTCSeconds()).padStart(2, '0');
  const mmm = String(istDate.getUTCMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${mmm}`;
}

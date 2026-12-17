import { LiveQuoteTick } from './liveStream';
import { NSE_FO_UNIVERSE } from './nseUniverse';
import { MarketDataSource, OhlcBar, SectorName } from './types';

export type NseSecurityType = 'EQ' | 'ETF' | 'SME' | 'BE' | 'INDEX' | 'OTHER';

export interface NseUniverseSecurity {
  symbol: string;
  yahooSymbol: string;
  name: string;
  series: string;
  securityType: NseSecurityType;
  isin: string;
  listingDate: string;
  marketLot: number;
  faceValue: number;
  sector: SectorName;
  industry: string;
  isFoCore: boolean;
  ltp: number | null;
  prevClose: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  change: number | null;
  changePct: number | null;
  volume: number | null;
  turnoverLakhs: number | null;
  trades: number | null;
  deliveryQty: number | null;
  deliveryPct: number | null;
  tradeDate: string | null;
}

export interface NseFullUniversePayload {
  source: 'NSE_ARCHIVES_LIVE' | 'CORE_FALLBACK';
  activeBroker?: string;
  liveFeedSource?: MarketDataSource;
  liveQuoteCount?: number;
  fetchedAt: string;
  bhavcopyDate: string | null;
  totalCount: number;
  equityCount: number;
  etfCount: number;
  pricedCount: number;
  advances: number;
  declines: number;
  unchanged: number;
  industries: string[];
  securities: NseUniverseSecurity[];
}

export interface NseBhavcopyRow {
  symbol: string;
  series: string;
  tradeDate: string;
  prevClose: number;
  open: number;
  high: number;
  low: number;
  lastPrice: number;
  closePrice: number;
  volume: number;
  turnoverLakhs: number;
  trades: number;
  deliveryQty: number | null;
  deliveryPct: number | null;
}

export type NseUniverseSortKey =
  | 'turnover'
  | 'changePct'
  | 'volume'
  | 'deliveryPct'
  | 'ltp'
  | 'symbol';

export type NseUniverseQuickFilter =
  | 'ALL'
  | 'EQ'
  | 'ETF'
  | 'FO_CORE'
  | 'GAINERS'
  | 'LOSERS'
  | 'HIGH_DELIVERY';

export interface NseUniverseQueryOptions {
  search?: string;
  quickFilter?: NseUniverseQuickFilter;
  industry?: string;
  sortBy?: NseUniverseSortKey;
  sortDir?: 'asc' | 'desc';
}

const VALID_NSE_SYMBOL_RE = /^[A-Z0-9&-]{1,24}$/;

export function isValidNseSymbolFormat(symbol: string): boolean {
  const s = symbol.trim().toUpperCase();
  return VALID_NSE_SYMBOL_RE.test(s);
}

/**
 * RFC-4180 compliant single CSV line parser supporting quoted commas & escaped quotes.
 */
export function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

function parseFiniteNumber(raw: string | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.trim();
  if (!cleaned || cleaned === '-' || cleaned.toUpperCase() === 'NA') return null;
  const n = Number(cleaned.replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

export function mapIndustryToSectorName(
  industryRaw: string | undefined,
  fallbackSector: SectorName = 'Infra & Telecom'
): SectorName {
  if (!industryRaw) return fallbackSector;
  const s = industryRaw.toLowerCase();
  if (s.includes('bank')) return 'Banking';
  if (s.includes('financial')) return 'Financials';
  if (s.includes('information technology') || s.includes('software') || s.includes('tech')) {
    return 'IT';
  }
  if (s.includes('auto')) return 'Auto';
  if (s.includes('health') || s.includes('pharma')) return 'Pharma';
  if (s.includes('oil') || s.includes('gas') || s.includes('power') || s.includes('energy')) {
    return 'Energy';
  }
  if (s.includes('fast moving') || s.includes('fmcg') || s.includes('consumer')) {
    return 'FMCG';
  }
  if (s.includes('metal') || s.includes('mining') || s.includes('steel')) {
    return 'Metals';
  }
  if (
    s.includes('telecom') ||
    s.includes('construct') ||
    s.includes('capital goods') ||
    s.includes('infra') ||
    s.includes('cement') ||
    s.includes('realty') ||
    s.includes('services')
  ) {
    return 'Infra & Telecom';
  }
  return fallbackSector;
}

export interface ParsedEquityEntry {
  symbol: string;
  name: string;
  series: string;
  listingDate: string;
  marketLot: number;
  isin: string;
  faceValue: number;
  securityType: NseSecurityType;
}

/**
 * Parses NSE's official EQUITY_L.csv and SME_EQUITY_L.csv master files.
 * Columns: SYMBOL, NAME OF COMPANY, SERIES, DATE OF LISTING, PAID UP VALUE, MARKET LOT, ISIN NUMBER, FACE VALUE
 */
export function parseNseEquityCsv(
  csvText: string,
  defaultType: NseSecurityType = 'EQ'
): ParsedEquityEntry[] {
  const lines = csvText.split(/\r?\n/);
  const out: ParsedEquityEntry[] = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const cols = parseCsvLine(line);
    if (cols.length < 2) continue;
    const symbol = (cols[0] ?? '').toUpperCase().trim();
    if (!isValidNseSymbolFormat(symbol)) continue;

    const name = (cols[1] ?? symbol).trim();
    const series = (cols[2] ?? defaultType).toUpperCase().trim();
    const listingDate = (cols[3] ?? '').trim();
    const marketLot = Math.max(1, Math.round(parseFiniteNumber(cols[5]) ?? 1));
    const isin = (cols[6] ?? '').trim();
    const faceValue = parseFiniteNumber(cols[7]) ?? 10;

    let securityType: NseSecurityType = defaultType;
    if (series === 'EQ') securityType = 'EQ';
    else if (series === 'BE' || series === 'BZ') securityType = 'BE';
    else if (series === 'SM' || series === 'ST') securityType = 'SME';

    out.push({
      symbol,
      name,
      series,
      listingDate,
      marketLot,
      isin,
      faceValue,
      securityType,
    });
  }
  return out;
}

/**
 * Parses NSE's official eq_etfseclist.csv ETF master file.
 * Columns: Symbol, Underlying Asset, SecurityName, DateofListing, MarketLot, ISINNumber, FaceValue, ...
 */
export function parseNseEtfCsv(csvText: string): ParsedEquityEntry[] {
  const lines = csvText.split(/\r?\n/);
  const out: ParsedEquityEntry[] = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const cols = parseCsvLine(line);
    if (cols.length < 3) continue;
    const symbol = (cols[0] ?? '').toUpperCase().trim();
    if (!isValidNseSymbolFormat(symbol)) continue;

    const underlying = (cols[1] ?? '').trim();
    const secName = (cols[2] ?? '').trim();
    const name = secName || (underlying ? `${underlying} ETF` : symbol);
    const listingDate = (cols[3] ?? '').trim();
    const marketLot = Math.max(1, Math.round(parseFiniteNumber(cols[4]) ?? 1));
    const isin = (cols[5] ?? '').trim();
    const faceValue = parseFiniteNumber(cols[6]) ?? 1;

    out.push({
      symbol,
      name,
      series: 'ETF',
      listingDate,
      marketLot,
      isin,
      faceValue,
      securityType: 'ETF',
    });
  }
  return out;
}

/**
 * Parses NSE Nifty Total Market / Nifty 500 industry classification CSV.
 * Columns: Company Name, Industry, Symbol, Series, ISIN Code
 */
export function parseNseIndustryCsv(csvText: string): Map<string, string> {
  const map = new Map<string, string>();
  const lines = csvText.split(/\r?\n/);
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const cols = parseCsvLine(line);
    if (cols.length < 3) continue;
    const industry = (cols[1] ?? '').trim();
    const symbol = (cols[2] ?? '').toUpperCase().trim();
    if (symbol && industry) {
      map.set(symbol, industry);
    }
  }
  return map;
}

/**
 * Parses NSE official sec_bhavdata_full_<DDMMYYYY>.csv (all traded NSE securities with OHLC, volume, turnover, delivery %).
 * Columns: SYMBOL, SERIES, DATE1, PREV_CLOSE, OPEN_PRICE, HIGH_PRICE, LOW_PRICE, LAST_PRICE, CLOSE_PRICE, AVG_PRICE, TTL_TRD_QNTY, TURNOVER_LACS, NO_OF_TRADES, DELIV_QTY, DELIV_PER
 */
export function parseNseBhavcopyCsv(csvText: string): {
  bhavcopyDate: string | null;
  rows: Map<string, NseBhavcopyRow>;
} {
  const rows = new Map<string, NseBhavcopyRow>();
  let bhavcopyDate: string | null = null;

  const lines = csvText.split(/\r?\n/);
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const cols = parseCsvLine(line);
    if (cols.length < 13) continue;

    const symbol = (cols[0] ?? '').toUpperCase().trim();
    const series = (cols[1] ?? '').toUpperCase().trim();
    if (!isValidNseSymbolFormat(symbol)) continue;

    // Prefer EQ / ETF primary series over secondary BE/BL/GC series if duplicate symbol exists
    const existing = rows.get(symbol);
    if (existing && existing.series === 'EQ' && series !== 'EQ') {
      continue;
    }

    const tradeDate = (cols[2] ?? '').trim();
    if (!bhavcopyDate && tradeDate) bhavcopyDate = tradeDate;

    const prevClose = parseFiniteNumber(cols[3]);
    const open = parseFiniteNumber(cols[4]);
    const high = parseFiniteNumber(cols[5]);
    const low = parseFiniteNumber(cols[6]);
    const lastPrice = parseFiniteNumber(cols[7]);
    const closePrice = parseFiniteNumber(cols[8]) ?? lastPrice;
    const volume = parseFiniteNumber(cols[10]) ?? 0;
    const turnoverLakhs = parseFiniteNumber(cols[11]) ?? 0;
    const trades = parseFiniteNumber(cols[12]) ?? 0;
    const deliveryQty = parseFiniteNumber(cols[13]);
    const deliveryPct = parseFiniteNumber(cols[14]);

    if (closePrice === null || closePrice <= 0) continue;

    rows.set(symbol, {
      symbol,
      series,
      tradeDate,
      prevClose: prevClose ?? closePrice,
      open: open ?? closePrice,
      high: high ?? closePrice,
      low: low ?? closePrice,
      lastPrice: lastPrice ?? closePrice,
      closePrice,
      volume: Math.max(0, Math.round(volume)),
      turnoverLakhs: Number(turnoverLakhs.toFixed(2)),
      trades: Math.max(0, Math.round(trades)),
      deliveryQty: deliveryQty !== null ? Math.max(0, Math.round(deliveryQty)) : null,
      deliveryPct: deliveryPct !== null ? Number(deliveryPct.toFixed(2)) : null,
    });
  }

  return { bhavcopyDate, rows };
}

/**
 * Merges NSE mainboard equities, SME equities, ETFs, industry tags, official Bhavcopy
 * session prices, and core F&O instruments into a unified, sorted 2,700+ universe payload.
 */
export function assembleNseFullUniverse(params: {
  equities: ParsedEquityEntry[];
  etfs: ParsedEquityEntry[];
  sme?: ParsedEquityEntry[];
  industryMap: Map<string, string>;
  bhavcopyRows: Map<string, NseBhavcopyRow>;
  bhavcopyDate: string | null;
  source: 'NSE_ARCHIVES_LIVE' | 'CORE_FALLBACK';
}): NseFullUniversePayload {
  const {
    equities,
    etfs,
    sme = [],
    industryMap,
    bhavcopyRows,
    bhavcopyDate,
    source,
  } = params;

  const coreMap = new Map(NSE_FO_UNIVERSE.map((m) => [m.symbol, m]));
  const combined = new Map<string, NseUniverseSecurity>();

  const upsert = (entry: ParsedEquityEntry) => {
    if (combined.has(entry.symbol)) return;
    const core = coreMap.get(entry.symbol);
    const bhav = bhavcopyRows.get(entry.symbol);
    const rawIndustry =
      industryMap.get(entry.symbol) ??
      (entry.securityType === 'ETF'
        ? 'Exchange Traded Fund'
        : core?.sector ?? 'NSE Listed Equity');

    const sector: SectorName = core
      ? core.sector
      : mapIndustryToSectorName(rawIndustry, 'Infra & Telecom');

    const ltp = bhav ? bhav.closePrice : null;
    const prevClose = bhav ? bhav.prevClose : null;
    const change =
      ltp !== null && prevClose !== null ? Number((ltp - prevClose).toFixed(2)) : null;
    const changePct =
      change !== null && prevClose !== null && prevClose > 0
        ? Number(((change / prevClose) * 100).toFixed(2))
        : null;

    combined.set(entry.symbol, {
      symbol: entry.symbol,
      yahooSymbol: core?.yahooSymbol ?? `${entry.symbol}.NS`,
      name: entry.name || core?.name || entry.symbol,
      series: bhav?.series || entry.series,
      securityType: entry.securityType,
      isin: entry.isin,
      listingDate: entry.listingDate,
      marketLot: core?.lotSize ?? entry.marketLot,
      faceValue: entry.faceValue,
      sector,
      industry: rawIndustry,
      isFoCore: Boolean(core),
      ltp,
      prevClose,
      open: bhav?.open ?? null,
      high: bhav?.high ?? null,
      low: bhav?.low ?? null,
      change,
      changePct,
      volume: bhav?.volume ?? null,
      turnoverLakhs: bhav?.turnoverLakhs ?? null,
      trades: bhav?.trades ?? null,
      deliveryQty: bhav?.deliveryQty ?? null,
      deliveryPct: bhav?.deliveryPct ?? null,
      tradeDate: bhav?.tradeDate ?? bhavcopyDate,
    });
  };

  for (const eq of equities) upsert(eq);
  for (const etf of etfs) upsert(etf);
  for (const s of sme) upsert(s);

  // Include any extra symbols traded in today's Bhavcopy (e.g. newly listed IPOs/ETFs not yet in EQUITY_L)
  for (const bhav of bhavcopyRows.values()) {
    if (combined.has(bhav.symbol)) continue;
    const allowedSeries = new Set(['EQ', 'BE', 'BZ', 'SM', 'ST']);
    if (!allowedSeries.has(bhav.series)) continue;
    upsert({
      symbol: bhav.symbol,
      name: bhav.symbol,
      series: bhav.series,
      listingDate: '',
      marketLot: 1,
      isin: '',
      faceValue: 10,
      securityType: bhav.series === 'SM' || bhav.series === 'ST' ? 'SME' : bhav.series === 'EQ' ? 'EQ' : 'BE',
    });
  }

  // Ensure every core F&O instrument (including NIFTY & BANKNIFTY) is present
  for (const core of NSE_FO_UNIVERSE) {
    if (combined.has(core.symbol)) continue;
    const isIndex = core.sector === 'Index';
    combined.set(core.symbol, {
      symbol: core.symbol,
      yahooSymbol: core.yahooSymbol,
      name: core.name,
      series: isIndex ? 'INDEX' : 'EQ',
      securityType: isIndex ? 'INDEX' : 'EQ',
      isin: '',
      listingDate: '',
      marketLot: core.lotSize,
      faceValue: 10,
      sector: core.sector,
      industry: isIndex ? 'NSE Benchmark Index' : core.sector,
      isFoCore: true,
      ltp: core.basePrice,
      prevClose: core.basePrice,
      open: core.basePrice,
      high: core.basePrice,
      low: core.basePrice,
      change: 0,
      changePct: 0,
      volume: null,
      turnoverLakhs: null,
      trades: null,
      deliveryQty: null,
      deliveryPct: null,
      tradeDate: bhavcopyDate,
    });
  }

  const securities = Array.from(combined.values()).sort((a, b) => {
    const tA = a.turnoverLakhs ?? -1;
    const tB = b.turnoverLakhs ?? -1;
    if (tB !== tA) return tB - tA;
    if (a.isFoCore !== b.isFoCore) return a.isFoCore ? -1 : 1;
    return a.symbol.localeCompare(b.symbol);
  });

  let equityCount = 0;
  let etfCount = 0;
  let pricedCount = 0;
  let advances = 0;
  let declines = 0;
  let unchanged = 0;
  const industrySet = new Set<string>();

  for (const sec of securities) {
    if (sec.securityType === 'ETF') etfCount++;
    else if (sec.securityType !== 'INDEX') equityCount++;

    if (sec.ltp !== null) pricedCount++;
    if (sec.changePct !== null) {
      if (sec.changePct > 0.01) advances++;
      else if (sec.changePct < -0.01) declines++;
      else unchanged++;
    }
    if (sec.industry) industrySet.add(sec.industry);
  }

  const industries = Array.from(industrySet).sort((a, b) => a.localeCompare(b));

  return {
    source,
    fetchedAt: new Date().toISOString(),
    bhavcopyDate,
    totalCount: securities.length,
    equityCount,
    etfCount,
    pricedCount,
    advances,
    declines,
    unchanged,
    industries,
    securities,
  };
}

export function filterAndSortNseUniverse(
  securities: NseUniverseSecurity[],
  options: NseUniverseQueryOptions
): NseUniverseSecurity[] {
  const q = (options.search ?? '').trim().toUpperCase();
  const quickFilter = options.quickFilter ?? 'ALL';
  const industry = options.industry ?? 'ALL';
  const sortBy = options.sortBy ?? 'turnover';
  const sortDir = options.sortDir ?? (sortBy === 'symbol' ? 'asc' : 'desc');

  const filtered = securities.filter((item) => {
    if (quickFilter === 'EQ' && item.securityType !== 'EQ') return false;
    if (quickFilter === 'ETF' && item.securityType !== 'ETF') return false;
    if (quickFilter === 'FO_CORE' && !item.isFoCore) return false;
    if (quickFilter === 'GAINERS' && (item.changePct === null || item.changePct <= 0)) {
      return false;
    }
    if (quickFilter === 'LOSERS' && (item.changePct === null || item.changePct >= 0)) {
      return false;
    }
    if (
      quickFilter === 'HIGH_DELIVERY' &&
      (item.deliveryPct === null || item.deliveryPct < 55 || (item.turnoverLakhs ?? 0) < 50)
    ) {
      return false;
    }

    if (industry !== 'ALL' && item.industry !== industry) return false;

    if (q) {
      const symHit = item.symbol.includes(q);
      const nameHit = item.name.toUpperCase().includes(q);
      const isinHit = item.isin.toUpperCase().includes(q);
      const indHit = item.industry.toUpperCase().includes(q);
      if (!symHit && !nameHit && !isinHit && !indHit) return false;
    }

    return true;
  });

  const dir = sortDir === 'asc' ? 1 : -1;
  return filtered.sort((a, b) => {
    // If user typed an exact symbol match, always bubble it to the very top
    if (q) {
      const aExact = a.symbol === q ? 2 : a.symbol.startsWith(q) ? 1 : 0;
      const bExact = b.symbol === q ? 2 : b.symbol.startsWith(q) ? 1 : 0;
      if (bExact !== aExact) return bExact - aExact;
    }

    if (sortBy === 'symbol') {
      return a.symbol.localeCompare(b.symbol) * dir;
    }

    const pick = (row: NseUniverseSecurity): number => {
      switch (sortBy) {
        case 'turnover':
          return row.turnoverLakhs ?? -Infinity;
        case 'changePct':
          return row.changePct ?? -Infinity;
        case 'volume':
          return row.volume ?? -Infinity;
        case 'deliveryPct':
          return row.deliveryPct ?? -Infinity;
        case 'ltp':
          return row.ltp ?? -Infinity;
        default:
          return row.turnoverLakhs ?? -Infinity;
      }
    };

    const va = pick(a);
    const vb = pick(b);
    if (va === vb) return a.symbol.localeCompare(b.symbol);
    if (va === -Infinity) return 1;
    if (vb === -Infinity) return -1;
    return (va - vb) * dir;
  });
}

export function mergeLiveQuotesIntoUniverse(
  universe: NseFullUniversePayload,
  liveQuotes: Record<string, LiveQuoteTick>,
  instruments?: Record<string, OhlcBar[]>,
  meta?: {
    activeBroker?: string;
    liveFeedSource?: MarketDataSource;
  }
): NseFullUniversePayload {
  const hasQuotes = Object.keys(liveQuotes).length > 0;
  const hasMetaChange =
    (meta?.activeBroker && meta.activeBroker !== universe.activeBroker) ||
    (meta?.liveFeedSource && meta.liveFeedSource !== universe.liveFeedSource);
  if (!hasQuotes && !instruments && !hasMetaChange) {
    return universe;
  }

  let changed = Boolean(hasMetaChange);
  let advances = 0;
  let declines = 0;
  let unchanged = 0;
  let pricedCount = 0;
  let liveQuoteCount = 0;

  const securities = universe.securities.map((sec) => {
    const tick = liveQuotes[sec.symbol];
    let updated = sec;

    if (tick && Number.isFinite(tick.price) && tick.price > 0) {
      const nextPrevClose = tick.prevClose > 0 ? tick.prevClose : sec.prevClose;
      const nextChange =
        nextPrevClose && nextPrevClose > 0
          ? Number((tick.price - nextPrevClose).toFixed(2))
          : tick.change;
      const nextHigh = tick.dayHigh && tick.dayHigh > 0 ? tick.dayHigh : sec.high;
      const nextLow = tick.dayLow && tick.dayLow > 0 ? tick.dayLow : sec.low;
      const nextVol = tick.dayVolume && tick.dayVolume > 0 ? tick.dayVolume : sec.volume;

      if (tick.source !== 'SNAPSHOT') {
        liveQuoteCount++;
      }

      if (
        sec.ltp !== tick.price ||
        sec.changePct !== tick.changePct ||
        sec.change !== nextChange ||
        sec.prevClose !== nextPrevClose ||
        sec.high !== nextHigh ||
        sec.low !== nextLow ||
        sec.volume !== nextVol
      ) {
        changed = true;
        updated = {
          ...sec,
          ltp: tick.price,
          change: nextChange,
          changePct: tick.changePct,
          prevClose: nextPrevClose,
          high: nextHigh,
          low: nextLow,
          volume: nextVol,
        };
      }
    } else {
      const bars = instruments?.[sec.symbol];
      if (bars && bars.length >= 2) {
        const last = bars[bars.length - 1];
        const prev = bars[bars.length - 2];
        if (last.close > 0) {
          const chg = Number((last.close - prev.close).toFixed(2));
          const chgPct =
            prev.close > 0 ? Number((((last.close - prev.close) / prev.close) * 100).toFixed(2)) : 0;
          const nextVol = last.volume > 0 ? last.volume : sec.volume;
          if (
            sec.ltp !== last.close ||
            sec.prevClose !== prev.close ||
            sec.change !== chg ||
            sec.changePct !== chgPct ||
            sec.volume !== nextVol
          ) {
            changed = true;
            updated = {
              ...sec,
              ltp: last.close,
              prevClose: prev.close,
              open: last.open,
              high: last.high,
              low: last.low,
              change: chg,
              changePct: chgPct,
              volume: nextVol,
            };
          }
        }
      }
    }

    if (updated.ltp !== null && updated.ltp > 0) pricedCount++;
    if (updated.changePct !== null) {
      if (updated.changePct > 0.01) advances++;
      else if (updated.changePct < -0.01) declines++;
      else unchanged++;
    }

    return updated;
  });

  if (!changed && universe.liveQuoteCount === liveQuoteCount) {
    return universe;
  }

  return {
    ...universe,
    activeBroker: meta?.activeBroker ?? universe.activeBroker,
    liveFeedSource: meta?.liveFeedSource ?? universe.liveFeedSource,
    liveQuoteCount,
    pricedCount,
    advances,
    declines,
    unchanged,
    securities,
  };
}


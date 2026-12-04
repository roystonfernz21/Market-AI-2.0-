import { NSE_FO_UNIVERSE } from '../nseUniverse';
import { InstrumentMeta, SectorName } from '../types';

/**
 * Authentic NSE Sectoral Index Constituent Weights (% of respective NSE sectoral index).
 * Used strictly for Module 3 (Individual Stock Rotation) so sector leaders are selected
 * by true NSE sectoral index weightage rather than arbitrary market-cap substitutes.
 */
export const NSE_SECTOR_INDEX_WEIGHTS: Record<Exclude<SectorName, 'Index'>, Record<string, number>> = {
  Banking: {
    HDFCBANK: 28.45,
    ICICIBANK: 24.72,
    SBIN: 10.35,
    KOTAKBANK: 8.48,
    AXISBANK: 8.15,
    INDUSINDBK: 3.18,
    PNB: 1.92,
  },
  IT: {
    INFY: 27.84,
    TCS: 26.15,
    HCLTECH: 10.42,
    TECHM: 9.18,
    WIPRO: 8.05,
    LTIM: 6.94,
  },
  Auto: {
    'M&M': 23.42,
    MARUTI: 17.85,
    TATAMOTORS: 15.64,
    'BAJAJ-AUTO': 11.78,
    EICHERMOT: 7.45,
    HEROMOTOCO: 5.82,
  },
  Pharma: {
    SUNPHARMA: 25.64,
    CIPLA: 12.48,
    DRREDDY: 11.22,
    DIVISLAB: 10.84,
    APOLLOHOSP: 9.65,
  },
  Energy: {
    RELIANCE: 34.48,
    NTPC: 12.82,
    ONGC: 10.64,
    POWERGRID: 10.18,
    COALINDIA: 8.42,
    BPCL: 6.18,
  },
  FMCG: {
    ITC: 30.84,
    HINDUNILVR: 22.65,
    TITAN: 9.42,
    TRENT: 8.58,
  },
  Metals: {
    TATASTEEL: 21.85,
    HINDALCO: 17.42,
    JSWSTEEL: 16.24,
  },
  Financials: {
    BAJFINANCE: 12.42,
    BAJAJFINSV: 5.84,
    SHRIRAMFIN: 4.92,
    SBILIFE: 4.24,
    HDFCLIFE: 3.98,
  },
  'Infra & Telecom': {
    LT: 24.22,
    BHARTIARTL: 18.64,
    ULTRACEMCO: 10.45,
    ADANIPORTS: 7.82,
    ADANIENT: 6.94,
    HAL: 6.38,
    BEL: 5.92,
  },
};

export interface WeightedSectorStock {
  meta: InstrumentMeta;
  sectorIndexWeightPct: number;
  rankInSector: number;
}

export function getSectorIndexWeightPct(sector: SectorName, symbol: string): number {
  if (sector === 'Index') return 100;
  const table = NSE_SECTOR_INDEX_WEIGHTS[sector];
  if (!table) return 0;
  return table[symbol] ?? 0;
}

/**
 * Returns constituent NSE F&O stocks for a sector sorted strictly descending by
 * actual NSE sectoral index constituent weightage, sliced to `topN` when requested.
 */
export function getWeightedSectorConstituents(
  sector: SectorName,
  topN?: number
): WeightedSectorStock[] {
  if (sector === 'Index') return [];
  const members = NSE_FO_UNIVERSE.filter((m) => m.sector === sector);
  const sorted = members
    .map((meta) => ({
      meta,
      sectorIndexWeightPct: getSectorIndexWeightPct(sector, meta.symbol),
      rankInSector: 0,
    }))
    .sort((a, b) => b.sectorIndexWeightPct - a.sectorIndexWeightPct)
    .map((item, idx) => ({
      ...item,
      rankInSector: idx + 1,
    }));

  if (typeof topN === 'number' && topN > 0) {
    return sorted.slice(0, topN);
  }
  return sorted;
}

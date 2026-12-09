import { InstrumentMeta, SectorName } from './types';

export const NSE_FO_UNIVERSE: InstrumentMeta[] = [
  // Indices
  { symbol: 'NIFTY', yahooSymbol: '^NSEI', name: 'Nifty 50 Index', sector: 'Index', lotSize: 75, strikeStep: 50, weightInPortfolio: 16, basePrice: 24780 },
  { symbol: 'BANKNIFTY', yahooSymbol: '^NSEBANK', name: 'Nifty Bank Index', sector: 'Index', lotSize: 30, strikeStep: 100, weightInPortfolio: 13, basePrice: 52480 },

  // Banking
  { symbol: 'HDFCBANK', yahooSymbol: 'HDFCBANK.NS', name: 'HDFC Bank Ltd', sector: 'Banking', lotSize: 550, strikeStep: 20, weightInPortfolio: 11, basePrice: 1748 },
  { symbol: 'ICICIBANK', yahooSymbol: 'ICICIBANK.NS', name: 'ICICI Bank Ltd', sector: 'Banking', lotSize: 700, strikeStep: 20, weightInPortfolio: 10, basePrice: 1312 },
  { symbol: 'SBIN', yahooSymbol: 'SBIN.NS', name: 'State Bank of India', sector: 'Banking', lotSize: 750, strikeStep: 10, weightInPortfolio: 8, basePrice: 842 },
  { symbol: 'AXISBANK', yahooSymbol: 'AXISBANK.NS', name: 'Axis Bank Ltd', sector: 'Banking', lotSize: 625, strikeStep: 20, weightInPortfolio: 7, basePrice: 1188 },
  { symbol: 'KOTAKBANK', yahooSymbol: 'KOTAKBANK.NS', name: 'Kotak Mahindra Bank', sector: 'Banking', lotSize: 400, strikeStep: 20, weightInPortfolio: 8, basePrice: 1815 },
  { symbol: 'INDUSINDBK', yahooSymbol: 'INDUSINDBK.NS', name: 'IndusInd Bank Ltd', sector: 'Banking', lotSize: 500, strikeStep: 20, weightInPortfolio: 6, basePrice: 1042 },
  { symbol: 'PNB', yahooSymbol: 'PNB.NS', name: 'Punjab National Bank', sector: 'Banking', lotSize: 8000, strikeStep: 2, weightInPortfolio: 5, basePrice: 106 },

  // IT
  { symbol: 'TCS', yahooSymbol: 'TCS.NS', name: 'Tata Consultancy Services', sector: 'IT', lotSize: 175, strikeStep: 50, weightInPortfolio: 10, basePrice: 4165 },
  { symbol: 'INFY', yahooSymbol: 'INFY.NS', name: 'Infosys Ltd', sector: 'IT', lotSize: 400, strikeStep: 20, weightInPortfolio: 9, basePrice: 1892 },
  { symbol: 'HCLTECH', yahooSymbol: 'HCLTECH.NS', name: 'HCL Technologies Ltd', sector: 'IT', lotSize: 350, strikeStep: 20, weightInPortfolio: 7, basePrice: 1845 },
  { symbol: 'WIPRO', yahooSymbol: 'WIPRO.NS', name: 'Wipro Ltd', sector: 'IT', lotSize: 1500, strikeStep: 5, weightInPortfolio: 6, basePrice: 298 },
  { symbol: 'TECHM', yahooSymbol: 'TECHM.NS', name: 'Tech Mahindra Ltd', sector: 'IT', lotSize: 600, strikeStep: 20, weightInPortfolio: 6, basePrice: 1712 },
  { symbol: 'LTIM', yahooSymbol: 'LTIM.NS', name: 'LTIMindtree Ltd', sector: 'IT', lotSize: 150, strikeStep: 100, weightInPortfolio: 6, basePrice: 6040 },

  // Energy & Power
  { symbol: 'RELIANCE', yahooSymbol: 'RELIANCE.NS', name: 'Reliance Industries Ltd', sector: 'Energy', lotSize: 500, strikeStep: 20, weightInPortfolio: 12, basePrice: 1326 },
  { symbol: 'ONGC', yahooSymbol: 'ONGC.NS', name: 'Oil & Natural Gas Corp', sector: 'Energy', lotSize: 1925, strikeStep: 5, weightInPortfolio: 6, basePrice: 268 },
  { symbol: 'NTPC', yahooSymbol: 'NTPC.NS', name: 'NTPC Ltd', sector: 'Energy', lotSize: 1500, strikeStep: 5, weightInPortfolio: 7, basePrice: 382 },
  { symbol: 'POWERGRID', yahooSymbol: 'POWERGRID.NS', name: 'Power Grid Corp of India', sector: 'Energy', lotSize: 1800, strikeStep: 5, weightInPortfolio: 6, basePrice: 326 },
  { symbol: 'COALINDIA', yahooSymbol: 'COALINDIA.NS', name: 'Coal India Ltd', sector: 'Energy', lotSize: 1050, strikeStep: 10, weightInPortfolio: 6, basePrice: 428 },
  { symbol: 'BPCL', yahooSymbol: 'BPCL.NS', name: 'Bharat Petroleum Corp', sector: 'Energy', lotSize: 1800, strikeStep: 5, weightInPortfolio: 5, basePrice: 312 },

  // Auto
  { symbol: 'M&M', yahooSymbol: 'M&M.NS', name: 'Mahindra & Mahindra Ltd', sector: 'Auto', lotSize: 200, strikeStep: 50, weightInPortfolio: 8, basePrice: 3045 },
  { symbol: 'TATAMOTORS', yahooSymbol: 'TATAMOTORS.NS', name: 'Tata Motors Ltd', sector: 'Auto', lotSize: 550, strikeStep: 10, weightInPortfolio: 7, basePrice: 896 },
  { symbol: 'MARUTI', yahooSymbol: 'MARUTI.NS', name: 'Maruti Suzuki India Ltd', sector: 'Auto', lotSize: 50, strikeStep: 200, weightInPortfolio: 8, basePrice: 11850 },
  { symbol: 'BAJAJ-AUTO', yahooSymbol: 'BAJAJ-AUTO.NS', name: 'Bajaj Auto Ltd', sector: 'Auto', lotSize: 75, strikeStep: 100, weightInPortfolio: 7, basePrice: 9420 },
  { symbol: 'EICHERMOT', yahooSymbol: 'EICHERMOT.NS', name: 'Eicher Motors Ltd', sector: 'Auto', lotSize: 175, strikeStep: 50, weightInPortfolio: 6, basePrice: 4860 },
  { symbol: 'HEROMOTOCO', yahooSymbol: 'HEROMOTOCO.NS', name: 'Hero MotoCorp Ltd', sector: 'Auto', lotSize: 150, strikeStep: 50, weightInPortfolio: 6, basePrice: 4720 },

  // Pharma & Healthcare
  { symbol: 'SUNPHARMA', yahooSymbol: 'SUNPHARMA.NS', name: 'Sun Pharmaceutical Ind', sector: 'Pharma', lotSize: 350, strikeStep: 20, weightInPortfolio: 8, basePrice: 1862 },
  { symbol: 'DRREDDY', yahooSymbol: 'DRREDDY.NS', name: "Dr. Reddy's Laboratories", sector: 'Pharma', lotSize: 625, strikeStep: 20, weightInPortfolio: 6, basePrice: 1284 },
  { symbol: 'CIPLA', yahooSymbol: 'CIPLA.NS', name: 'Cipla Ltd', sector: 'Pharma', lotSize: 325, strikeStep: 20, weightInPortfolio: 7, basePrice: 1540 },
  { symbol: 'DIVISLAB', yahooSymbol: 'DIVISLAB.NS', name: "Divi's Laboratories Ltd", sector: 'Pharma', lotSize: 100, strikeStep: 100, weightInPortfolio: 6, basePrice: 5890 },
  { symbol: 'APOLLOHOSP', yahooSymbol: 'APOLLOHOSP.NS', name: 'Apollo Hospitals Enterprise', sector: 'Pharma', lotSize: 125, strikeStep: 100, weightInPortfolio: 6, basePrice: 6980 },

  // Financials
  { symbol: 'BAJFINANCE', yahooSymbol: 'BAJFINANCE.NS', name: 'Bajaj Finance Ltd', sector: 'Financials', lotSize: 125, strikeStep: 100, weightInPortfolio: 9, basePrice: 7180 },
  { symbol: 'BAJAJFINSV', yahooSymbol: 'BAJAJFINSV.NS', name: 'Bajaj Finserv Ltd', sector: 'Financials', lotSize: 500, strikeStep: 20, weightInPortfolio: 7, basePrice: 1690 },
  { symbol: 'SHRIRAMFIN', yahooSymbol: 'SHRIRAMFIN.NS', name: 'Shriram Finance Ltd', sector: 'Financials', lotSize: 300, strikeStep: 50, weightInPortfolio: 6, basePrice: 3120 },
  { symbol: 'SBILIFE', yahooSymbol: 'SBILIFE.NS', name: 'SBI Life Insurance Co', sector: 'Financials', lotSize: 375, strikeStep: 20, weightInPortfolio: 6, basePrice: 1585 },
  { symbol: 'HDFCLIFE', yahooSymbol: 'HDFCLIFE.NS', name: 'HDFC Life Insurance Co', sector: 'Financials', lotSize: 1100, strikeStep: 10, weightInPortfolio: 6, basePrice: 678 },

  // Infra, Defence & Telecom
  { symbol: 'LT', yahooSymbol: 'LT.NS', name: 'Larsen & Toubro Ltd', sector: 'Infra & Telecom', lotSize: 150, strikeStep: 50, weightInPortfolio: 9, basePrice: 3695 },
  { symbol: 'BHARTIARTL', yahooSymbol: 'BHARTIARTL.NS', name: 'Bharti Airtel Ltd', sector: 'Infra & Telecom', lotSize: 475, strikeStep: 20, weightInPortfolio: 9, basePrice: 1648 },
  { symbol: 'ADANIPORTS', yahooSymbol: 'ADANIPORTS.NS', name: 'Adani Ports & SEZ Ltd', sector: 'Infra & Telecom', lotSize: 400, strikeStep: 20, weightInPortfolio: 7, basePrice: 1320 },
  { symbol: 'ADANIENT', yahooSymbol: 'ADANIENT.NS', name: 'Adani Enterprises Ltd', sector: 'Infra & Telecom', lotSize: 300, strikeStep: 50, weightInPortfolio: 7, basePrice: 2840 },
  { symbol: 'BEL', yahooSymbol: 'BEL.NS', name: 'Bharat Electronics Ltd', sector: 'Infra & Telecom', lotSize: 2850, strikeStep: 5, weightInPortfolio: 7, basePrice: 304 },
  { symbol: 'HAL', yahooSymbol: 'HAL.NS', name: 'Hindustan Aeronautics Ltd', sector: 'Infra & Telecom', lotSize: 150, strikeStep: 50, weightInPortfolio: 7, basePrice: 4460 },
  { symbol: 'ULTRACEMCO', yahooSymbol: 'ULTRACEMCO.NS', name: 'UltraTech Cement Ltd', sector: 'Infra & Telecom', lotSize: 50, strikeStep: 200, weightInPortfolio: 7, basePrice: 11420 },

  // Metals
  { symbol: 'HINDALCO', yahooSymbol: 'HINDALCO.NS', name: 'Hindalco Industries Ltd', sector: 'Metals', lotSize: 1400, strikeStep: 10, weightInPortfolio: 7, basePrice: 682 },
  { symbol: 'TATASTEEL', yahooSymbol: 'TATASTEEL.NS', name: 'Tata Steel Ltd', sector: 'Metals', lotSize: 5500, strikeStep: 5, weightInPortfolio: 6, basePrice: 156 },
  { symbol: 'JSWSTEEL', yahooSymbol: 'JSWSTEEL.NS', name: 'JSW Steel Ltd', sector: 'Metals', lotSize: 675, strikeStep: 20, weightInPortfolio: 6, basePrice: 968 },

  // FMCG & Consumer
  { symbol: 'ITC', yahooSymbol: 'ITC.NS', name: 'ITC Ltd', sector: 'FMCG', lotSize: 1600, strikeStep: 5, weightInPortfolio: 8, basePrice: 486 },
  { symbol: 'HINDUNILVR', yahooSymbol: 'HINDUNILVR.NS', name: 'Hindustan Unilever Ltd', sector: 'FMCG', lotSize: 300, strikeStep: 20, weightInPortfolio: 8, basePrice: 2495 },
  { symbol: 'TITAN', yahooSymbol: 'TITAN.NS', name: 'Titan Company Ltd', sector: 'FMCG', lotSize: 175, strikeStep: 50, weightInPortfolio: 7, basePrice: 3420 },
  { symbol: 'TRENT', yahooSymbol: 'TRENT.NS', name: 'Trent Ltd', sector: 'FMCG', lotSize: 100, strikeStep: 100, weightInPortfolio: 7, basePrice: 6840 },
];

export const SECTOR_BENCHMARK_SYMBOLS: Partial<Record<SectorName, string>> = {
  Banking: '^NSEBANK',
  IT: '^CNXIT',
  Auto: '^CNXAUTO',
  Pharma: '^CNXPHARMA',
  Energy: '^CNXENERGY',
  FMCG: '^CNXFMCG',
  Metals: '^CNXMETAL',
  Financials: '^CNXFIN',
  'Infra & Telecom': '^CNXINFRA',
};

export const ALLOWED_SYMBOLS = new Set<string>(NSE_FO_UNIVERSE.map((m) => m.symbol));

const coreUniverseMap = new Map<string, InstrumentMeta>(
  NSE_FO_UNIVERSE.map((item) => [item.symbol, item])
);
const dynamicInstrumentRegistry = new Map<string, InstrumentMeta>();
const directoryInstrumentRegistry = new Map<string, InstrumentMeta>();

export function computeStrikeStep(price: number): number {
  if (!Number.isFinite(price) || price <= 0) return 10;
  if (price >= 5000) return 100;
  if (price >= 1500) return 50;
  if (price >= 400) return 10;
  if (price >= 100) return 5;
  return 2;
}

export function createDefaultInstrumentMeta(
  rawSymbol: string,
  basePrice = 500,
  sector: SectorName = 'Infra & Telecom'
): InstrumentMeta {
  const symbol = rawSymbol.toUpperCase().trim();
  const safePrice = Number.isFinite(basePrice) && basePrice > 0 ? basePrice : 500;
  return {
    symbol,
    yahooSymbol: `${symbol}.NS`,
    name: symbol,
    sector,
    lotSize: 1,
    strikeStep: computeStrikeStep(safePrice),
    weightInPortfolio: 4,
    basePrice: safePrice,
  };
}

export function registerDynamicInstrumentMeta(meta: InstrumentMeta): void {
  const sym = meta.symbol.toUpperCase().trim();
  if (!sym || coreUniverseMap.has(sym)) return;
  dynamicInstrumentRegistry.set(sym, { ...meta, symbol: sym });
}

export function registerNseUniverseDirectory(
  securities: Array<{
    symbol: string;
    yahooSymbol: string;
    name: string;
    sector: SectorName;
    marketLot: number;
    ltp: number | null;
  }>
): void {
  for (const sec of securities) {
    const sym = sec.symbol.toUpperCase().trim();
    if (!sym || coreUniverseMap.has(sym)) continue;
    const price = sec.ltp && sec.ltp > 0 ? sec.ltp : 500;
    directoryInstrumentRegistry.set(sym, {
      symbol: sym,
      yahooSymbol: sec.yahooSymbol || `${sym}.NS`,
      name: sec.name || sym,
      sector: sec.sector || 'Infra & Telecom',
      lotSize: Math.max(1, sec.marketLot || 1),
      strikeStep: computeStrikeStep(price),
      weightInPortfolio: 4,
      basePrice: price,
    });
  }
}

export function getDynamicInstrumentMetas(): InstrumentMeta[] {
  return Array.from(dynamicInstrumentRegistry.values());
}

export function getAllActiveInstrumentMetas(extraMetas?: InstrumentMeta[]): InstrumentMeta[] {
  const map = new Map<string, InstrumentMeta>();
  for (const m of NSE_FO_UNIVERSE) map.set(m.symbol, m);
  for (const m of dynamicInstrumentRegistry.values()) {
    if (!map.has(m.symbol)) map.set(m.symbol, m);
  }
  if (extraMetas) {
    for (const m of extraMetas) {
      if (!map.has(m.symbol)) map.set(m.symbol, m);
    }
  }
  return Array.from(map.values());
}

export function getInstrumentMeta(symbol: string): InstrumentMeta | undefined {
  const sym = symbol.toUpperCase().trim();
  return (
    coreUniverseMap.get(sym) ??
    dynamicInstrumentRegistry.get(sym) ??
    directoryInstrumentRegistry.get(sym)
  );
}

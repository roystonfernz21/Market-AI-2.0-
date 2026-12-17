import { apiFetch, apiUrl, marketWebSocketUrl } from './engine/api';
import { useAuth } from './LoginGate';
import { BrokerConnectControl, UserBrokerConfigPayload } from './components/BrokerConnectControl';
import { PWAInstallButton } from './components/PWAInstallButton';
import { OfflineIndicator } from './components/OfflineIndicator';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BarChart3,
  Download,
  Grid2x2,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import {
  ALPHA_PRESET_STRATEGY_PREFIX,
  ALPHA_SCANNER_STRATEGY_ID,
  AlphaScannerConfig,
  AlphaStockScanResult,
  AlphaTradeHistoryRecord,
  DEFAULT_ALPHA_SCANNER_CONFIG,
  alphaConfigToCustomStrategy,
  applyAlphaScanToTradeSignals,
  loadActiveAlphaPresetId,
  loadAlphaPresets,
  loadAlphaTradeHistory,
  runAlphaScannerPipeline,
  sanitizeAlphaScannerConfig,
  saveActiveAlphaPresetId,
  saveAlphaPresets,
  saveAlphaTradeHistory,
} from './engine/alphaScanner';
import { buildSignalsCsv, downloadTextFile } from './engine/csvExport';
import {
  BUILTIN_CUSTOM_STRATEGIES,
  CustomStrategyRuleSet,
  evaluateSignalWithStrategy,
  sanitizeCustomStrategy,
  searchStocksAndOptions,
} from './engine/customStrategy';
import {
  buildBhavcopyAnchoredSeries,
  buildCompleteFallbackUniverse,
} from './engine/fallbackFeed';
import { calculateSectorRotation } from './engine/indicators';
import {
  LiveQuoteTick,
  StreamClientMessage,
  StreamServerMessage,
  formatIstTimeMs,
  mergeTickBatch,
} from './engine/liveStream';
import {
  NSE_FO_UNIVERSE,
  SECTOR_BENCHMARK_SYMBOLS,
  computeStrikeStep,
  registerDynamicInstrumentMeta,
  registerNseUniverseDirectory,
} from './engine/nseUniverse';
import { MarketNewsPayload } from './engine/newsSentiment';
import {
  analyzeInstrument,
  rankTradeSignals,
  refineSignalWithHourlyLevels,
} from './engine/signals';
import { DEFAULT_TRADING_AI_MODULES } from './engine/tradingAiModules';
import {
  ExecutionLogEntry,
  InstrumentMeta,
  MarketDataSource,
  MarketOverviewPayload,
  OhlcBar,
  PaperPosition,
  RiskProfile,
  SectorName,
  SectorRotationMetric,
  TimeframeKey,
  TradeMode,
  TradeSignal,
  isLiveMarketSource,
} from './engine/types';
import {
  NseFullUniversePayload,
  NseUniverseSecurity,
  assembleNseFullUniverse,
  filterAndSortNseUniverse,
  mergeLiveQuotesIntoUniverse,
} from './engine/nseFullUniverse';
import { RrgSectorsApiPayload } from './engine/stockMojoRrg';
import { TechnicalChartPanel } from './components/TechnicalChartPanel';
import { SignalsTableView } from './components/SignalsTableView';
import { HeatmapRotationView } from './components/HeatmapRotationView';
import { BacktestLabMode, BacktestLabView } from './components/BacktestLabView';
import { RiskManagerView } from './components/RiskManagerView';
import { ExecutionLogView } from './components/ExecutionLogView';
import { StrategyStudioView } from './components/StrategyStudioView';
import { AlphaScannerView } from './components/AlphaScannerView';
import { AlphaStrategyConfigPanel } from './components/alphaScanner/AlphaStrategyConfigPanel';
import { MarketPulseView } from './components/MarketPulseView';
import {
  NseSecurityDestination,
  NseUniverseScreenerView,
} from './components/NseUniverseScreenerView';
import { buildMarketPulseSnapshot } from './engine/marketPulse';

type NavTab = 'desk' | 'rotation' | 'strategies' | 'backtest' | 'portfolio';

const APP_LOGO_URL = `${import.meta.env.BASE_URL}market-ai-logo.svg`;
const BUNDLED_NSE_DIRECTORY_URL = `${import.meta.env.BASE_URL}nse-master-directory.json`;

const STRATEGIES_STORAGE_KEY = 'marketlab_custom_strategies_v1';
const CUSTOM_NSE_SYMBOLS_STORAGE_KEY = 'marketlab_custom_nse_symbols_v1';
const CORE_FO_SYMBOL_SET = new Set(NSE_FO_UNIVERSE.map((m) => m.symbol));

function loadSavedCustomNseSymbols(): string[] {
  try {
    const raw = window.localStorage.getItem(CUSTOM_NSE_SYMBOLS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return Array.from(
      new Set(
        parsed
          .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
          .map((s) => s.toUpperCase().trim())
          .filter((s) => !CORE_FO_SYMBOL_SET.has(s))
      )
    ).slice(0, 25);
  } catch {
    return [];
  }
}

function saveCustomNseSymbols(symbols: string[]): void {
  try {
    const clean = Array.from(
      new Set(
        symbols
          .map((s) => s.toUpperCase().trim())
          .filter((s) => s.length > 0 && !CORE_FO_SYMBOL_SET.has(s))
      )
    ).slice(0, 25);
    window.localStorage.setItem(CUSTOM_NSE_SYMBOLS_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // Ignore storage quota error
  }
}

function loadSavedStrategies(): CustomStrategyRuleSet[] {
  try {
    const raw = window.localStorage.getItem(STRATEGIES_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const sanitized = parsed.map((item) => sanitizeCustomStrategy(item));
        const existingIds = new Set(sanitized.map((s) => s.id));
        const missingBuiltins = BUILTIN_CUSTOM_STRATEGIES.filter((b) => !existingIds.has(b.id));
        return [...missingBuiltins, ...sanitized];
      }
    }
  } catch {
    // Fallback to built-in presets
  }
  return BUILTIN_CUSTOM_STRATEGIES;
}

function formatIstTime(date = new Date()): string {
  return date.toLocaleTimeString('en-IN', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

const CHART_INTERVAL_MAP: Record<TimeframeKey, string> = {
  '1W': '1wk',
  '1D': '1d',
  '1H': '60m',
  '30M': '30m',
  '15M': '15m',
  '5M': '5m',
  '1M': '1m',
};

export default function App() {
  const { user, logout } = useAuth();
  const [activeTab, setActiveTab] = useState<NavTab>('desk');
  const [deskSubTab, setDeskSubTab] = useState<'pulse' | 'chart' | 'alpha' | 'universe'>('pulse');
  const [strategySubTab, setStrategySubTab] = useState<'alpha_rules' | 'gemini_studio'>('alpha_rules');
  const [portfolioSubTab, setPortfolioSubTab] = useState<'risk_positions' | 'history_audit'>('risk_positions');
  const [backtestInitialMode, setBacktestInitialMode] = useState<BacktestLabMode>('SINGLE_STOCK');
  const [sidebarFolded, setSidebarFolded] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [tradeMode, setTradeMode] = useState<TradeMode>('OPTION');
  const [chartTimeframe, setChartTimeframe] = useState<TimeframeKey>('1D');
  const [chartCustomCandles, setChartCustomCandles] = useState<OhlcBar[] | null>(null);
  const [activeHourlyCandles, setActiveHourlyCandles] = useState<OhlcBar[] | null>(null);
  const [loadingChartTf, setLoadingChartTf] = useState(false);
  const [newsData, setNewsData] = useState<MarketNewsPayload | null>(null);
  const [loadingNews, setLoadingNews] = useState(false);

  const [marketData, setMarketData] = useState<MarketOverviewPayload | null>(null);
  const [fullNseUniverse, setFullNseUniverse] = useState<NseFullUniversePayload | null>(null);
  const fullNseUniverseRef = useRef<NseFullUniversePayload | null>(null);
  fullNseUniverseRef.current = fullNseUniverse;
  const [loadingFullUniverse, setLoadingFullUniverse] = useState(false);
  const [rrgSectorsPayload, setRrgSectorsPayload] = useState<RrgSectorsApiPayload | null>(null);
  const [loadingRrgSectors, setLoadingRrgSectors] = useState(false);
  const [loadingDynamicSymbol, setLoadingDynamicSymbol] = useState<string | null>(null);
  const [batchLoadingNse, setBatchLoadingNse] = useState(false);
  const [dynamicMetaMap, setDynamicMetaMap] = useState<Record<string, InstrumentMeta>>({});
  const dynamicInstrumentsRef = useRef<Record<string, OhlcBar[]>>({});
  const hydratedSavedCustomRef = useRef(false);
  const [liveQuotes, setLiveQuotes] = useState<Record<string, LiveQuoteTick>>({});
  const [brokerStatus, setBrokerStatus] = useState<UserBrokerConfigPayload | null>(null);
  const [brokerSyncVersion, setBrokerSyncVersion] = useState(0);
  const [dismissedBrokerErrAt, setDismissedBrokerErrAt] = useState<number>(0);
  const [lastTickMs, setLastTickMs] = useState<number | null>(null);
  const [streamPaused, setStreamPaused] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedSymbol, setSelectedSymbol] = useState<string>('NIFTY');

  // Top Stock, Option & Workspace Command Search state + Saved Custom Strategies state
  const topSearchInputRef = useRef<HTMLInputElement | null>(null);
  const [topSearchQuery, setTopSearchQuery] = useState('');
  const [topSearchOpen, setTopSearchOpen] = useState(false);
  const [savedStrategies, setSavedStrategies] = useState<CustomStrategyRuleSet[]>(() =>
    loadSavedStrategies()
  );
  const [activeSignalStrategyId, setActiveSignalStrategyId] = useState<string | null>(null);
  const [backtestStrategyId, setBacktestStrategyId] = useState<string | null>(null);

  // NSE Alpha Scanner (18-Step Engine) presets, active configuration & persisted trade history
  const [alphaPresets, setAlphaPresets] = useState<AlphaScannerConfig[]>(() => loadAlphaPresets());
  const [alphaConfig, setAlphaConfig] = useState<AlphaScannerConfig>(() => {
    const list = loadAlphaPresets();
    const activeId = loadActiveAlphaPresetId();
    return (
      list.find((p) => p.id === activeId) ??
      list[0] ??
      sanitizeAlphaScannerConfig(DEFAULT_ALPHA_SCANNER_CONFIG)
    );
  });
  const [alphaTradeHistory, setAlphaTradeHistory] = useState<AlphaTradeHistoryRecord[]>(() =>
    loadAlphaTradeHistory()
  );

  const handleSelectAlphaPreset = useCallback(
    (id: string) => {
      const found = alphaPresets.find((p) => p.id === id);
      if (!found) return;
      setAlphaConfig(found);
      saveActiveAlphaPresetId(found.id);
    },
    [alphaPresets]
  );

  const handleSaveAlphaPreset = useCallback((cfg: AlphaScannerConfig) => {
    setAlphaPresets((prev) => {
      const exists = prev.some((p) => p.id === cfg.id);
      const next = exists ? prev.map((p) => (p.id === cfg.id ? cfg : p)) : [cfg, ...prev];
      saveAlphaPresets(next);
      return next;
    });
    saveActiveAlphaPresetId(cfg.id);
  }, []);

  const handleDuplicateAlphaPreset = useCallback((cfg: AlphaScannerConfig) => {
    const copy: AlphaScannerConfig = {
      ...cfg,
      id: `alpha-copy-${Date.now()}`,
      name: `${cfg.name} (Copy)`,
      updatedAt: new Date().toISOString(),
      conditions: cfg.conditions.map((c) => ({ ...c })),
    };
    setAlphaPresets((prev) => {
      const next = [copy, ...prev];
      saveAlphaPresets(next);
      return next;
    });
    setAlphaConfig(copy);
    saveActiveAlphaPresetId(copy.id);
  }, []);

  const handleResetAlphaDefaults = useCallback(() => {
    const fresh = sanitizeAlphaScannerConfig(DEFAULT_ALPHA_SCANNER_CONFIG);
    setAlphaConfig(fresh);
    saveActiveAlphaPresetId(fresh.id);
    setAlphaPresets((prev) => {
      const exists = prev.some((p) => p.id === fresh.id);
      const next = exists ? prev.map((p) => (p.id === fresh.id ? fresh : p)) : [fresh, ...prev];
      saveAlphaPresets(next);
      return next;
    });
  }, []);

  const persistStrategies = useCallback((next: CustomStrategyRuleSet[]) => {
    setSavedStrategies(next);
    try {
      window.localStorage.setItem(STRATEGIES_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota error
    }
  }, []);

  const handleSaveStrategy = useCallback(
    (strategy: CustomStrategyRuleSet) => {
      setSavedStrategies((prev) => {
        const exists = prev.some((s) => s.id === strategy.id);
        const next = exists
          ? prev.map((s) => (s.id === strategy.id ? strategy : s))
          : [strategy, ...prev];
        try {
          window.localStorage.setItem(STRATEGIES_STORAGE_KEY, JSON.stringify(next));
        } catch {
          // Ignore storage error
        }
        return next;
      });
    },
    []
  );

  const handleDeleteStrategy = useCallback(
    (id: string) => {
      const next = savedStrategies.filter((s) => s.id !== id);
      if (next.length === 0) return;
      persistStrategies(next);
      if (activeSignalStrategyId === id) setActiveSignalStrategyId(null);
      if (backtestStrategyId === id) setBacktestStrategyId(null);
    },
    [savedStrategies, persistStrategies, activeSignalStrategyId, backtestStrategyId]
  );

  const wsRef = useRef<WebSocket | null>(null);
  const selectedSymbolRef = useRef<string>(selectedSymbol);
  selectedSymbolRef.current = selectedSymbol;
  const pendingTicksRef = useRef<Map<string, LiveQuoteTick>>(new Map());
  const rafIdRef = useRef<number | null>(null);

  const [riskProfile, setRiskProfile] = useState<RiskProfile>({
    accountCapital: 1_000_000,
    riskPerTradePct: 1.5,
    maxDailyLossPct: 3.0,
    maxOpenHeatPct: 6.0,
    maxSectorExposurePct: 35,
    minRiskReward: 1.5,
    sizingMethod: 'FIXED_FRACTIONAL',
  });

  const [dailyRealizedPnl, setDailyRealizedPnl] = useState<number>(0);
  const [openPositions, setOpenPositions] = useState<PaperPosition[]>([]);
  const [logs, setLogs] = useState<ExecutionLogEntry[]>([]);

  const appendLog = useCallback(
    (
      level: ExecutionLogEntry['level'],
      module: ExecutionLogEntry['module'],
      symbol: string,
      message: string,
      metadata: Record<string, string | number | boolean> = {}
    ) => {
      const entry: ExecutionLogEntry = {
        id: `LOG-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        timestamp: formatIstTime(),
        level,
        module,
        symbol,
        message,
        metadata,
      };
      setLogs((prev) => [entry, ...prev].slice(0, 150));
    },
    []
  );

  const loadMarketData = useCallback(
    async (force = false) => {
      try {
        if (force) setRefreshing(true);
        else setLoading(true);
        setErrorMsg(null);

        const res = await apiFetch(apiUrl(`/api/market/overview${force ? '?refresh=1' : ''}`));
        if (!res.ok) {
          if (res.status === 404) {
            // Static-only host (e.g. Netlify without Node server.ts): load deterministic client universe cleanly
            const fb = buildCompleteFallbackUniverse();
            const niftyBars = fb.instruments['NIFTY'];
            const bankBars = fb.instruments['BANKNIFTY'];
            const pct = (bars: OhlcBar[]) => {
              const last = bars[bars.length - 1];
              const prev = bars[Math.max(0, bars.length - 2)];
              return prev.close > 0 ? Number((((last.close - prev.close) / prev.close) * 100).toFixed(2)) : 0;
            };
            let advances = 0;
            let declines = 0;
            for (const m of NSE_FO_UNIVERSE) {
              if (m.sector === 'Index') continue;
              const b = fb.instruments[m.symbol];
              if (b && b.length >= 2) {
                if (b[b.length - 1].close >= b[b.length - 2].close) advances++;
                else declines++;
              }
            }
            setMarketData({
              source: 'CACHED_FALLBACK',
              asOf: new Date().toISOString(),
              niftyPrice: niftyBars[niftyBars.length - 1].close,
              niftyChangePct: pct(niftyBars),
              bankNiftyPrice: bankBars[bankBars.length - 1].close,
              bankNiftyChangePct: pct(bankBars),
              indiaVix: 14.12,
              advances,
              declines,
              instruments: fb.instruments,
              sectorBenchmarks: fb.sectorBenchmarks,
            });
            setErrorMsg(
              'Static host detected (/api/market/overview returned 404). Loaded offline NSE fallback universe — deploy server.ts on a Node host (Cloud Run, Render, or Railway) for live NSE streaming & Gemini Coach.'
            );
            return;
          }
          throw new Error(`Market API responded with status ${res.status}`);
        }
        const payload = (await res.json()) as MarketOverviewPayload;
        // Preserve any dynamically loaded NSE securities from the 2,700+ directory across 60s refreshes
        setMarketData({
          ...payload,
          instruments: {
            ...dynamicInstrumentsRef.current,
            ...payload.instruments,
          },
        });

        appendLog(
          'INFO',
          'DATA_FEED',
          'NSE_ALL',
          isLiveMarketSource(payload.source)
            ? `Synced live NSE F&O daily candles and sectoral indices (${payload.activeBroker ?? payload.source}).`
            : 'Loaded local NSE fallback dataset (upstream live feed throttled).',
          {
            source: payload.source,
            nifty: payload.niftyPrice,
            vix: payload.indiaVix,
            breadth: `${payload.advances}A/${payload.declines}D`,
          }
        );
      } catch (err) {
        setErrorMsg(
          err instanceof Error ? err.message : 'Unable to reach market data endpoint.'
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [appendLog]
  );

  const fetchBundledNseDirectory = useCallback(async (): Promise<NseFullUniversePayload | null> => {
    const candidates = Array.from(
      new Set([
        BUNDLED_NSE_DIRECTORY_URL,
        './nse-master-directory.json',
        '/nse-master-directory.json',
      ])
    );
    for (const url of candidates) {
      try {
        const res = await fetch(url, { cache: 'default' });
        if (!res.ok) continue;
        const text = await res.text();
        if (!text || !text.trimStart().startsWith('{')) continue;
        const parsed = JSON.parse(text) as NseFullUniversePayload;
        if (Array.isArray(parsed?.securities) && parsed.securities.length >= 500) {
          return parsed;
        }
      } catch {
        // Try next candidate URL
      }
    }
    return null;
  }, []);

  const loadFullNseUniverse = useCallback(
    async (forceRefresh = false) => {
      setLoadingFullUniverse(true);
      let loadedFullPayload: NseFullUniversePayload | null = fullNseUniverseRef.current;
      try {
        // 1. Instant local snapshot hydration (all 3,487 official NSE equities & ETFs)
        // Runs on initial load AND whenever the directory is still empty (even on manual Refresh!)
        if (!forceRefresh || !loadedFullPayload || loadedFullPayload.securities.length < 500) {
          const bundled = await fetchBundledNseDirectory();
          if (bundled) {
            registerNseUniverseDirectory(bundled.securities);
            loadedFullPayload = bundled;
            setFullNseUniverse((prev) =>
              prev &&
              prev.securities.length >= bundled.securities.length &&
              prev.source === 'NSE_ARCHIVES_LIVE' &&
              prev.fetchedAt >= bundled.fetchedAt
                ? prev
                : bundled
            );
          }
        }

        // 2. Live backend sync (upgrades prices/Bhavcopy when Render/Node API is reachable)
        const res = await apiFetch(
          apiUrl(forceRefresh ? '/api/market/nse-universe?refresh=1' : '/api/market/nse-universe')
        );
        const contentType = res.headers.get('content-type') ?? '';
        if (res.ok && contentType.includes('application/json')) {
          const payload = (await res.json()) as NseFullUniversePayload;
          if (Array.isArray(payload?.securities) && payload.securities.length >= 500) {
            registerNseUniverseDirectory(payload.securities);
            loadedFullPayload = payload;
            setFullNseUniverse(payload);
          }
        }
      } catch {
        // Keep bundled/previous full NSE snapshot if offline or backend throttled
      } finally {
        // 3. Guaranteed non-empty fallback so All NSE Directory never renders 0-0 of 0
        if (!loadedFullPayload || loadedFullPayload.securities.length === 0) {
          const coreFallback = assembleNseFullUniverse({
            equities: [],
            etfs: [],
            sme: [],
            industryMap: new Map(),
            bhavcopyRows: new Map(),
            bhavcopyDate: null,
            source: 'CORE_FALLBACK',
          });
          registerNseUniverseDirectory(coreFallback.securities);
          setFullNseUniverse((prev) =>
            prev && prev.securities.length > 0 ? prev : coreFallback
          );
        }
        setLoadingFullUniverse(false);
      }
    },
    [fetchBundledNseDirectory]
  );

  const [syncingUniverseQuotes, setSyncingUniverseQuotes] = useState(false);
  const universeWatchSymbolsRef = useRef<string[]>([]);
  const lastUniverseQuotesKeyRef = useRef<string>('');
  const universeQuotesTimerRef = useRef<number | null>(null);

  const syncVisibleUniverseQuotes = useCallback(
    async (symbols: string[], force = false) => {
      const clean = Array.from(
        new Set(symbols.map((s) => s.toUpperCase().trim()).filter(Boolean))
      ).slice(0, 50);
      if (clean.length === 0) return;

      universeWatchSymbolsRef.current = clean;
      const key = `${brokerSyncVersion}:${clean.join(',')}`;
      if (!force && lastUniverseQuotesKeyRef.current === key) return;
      lastUniverseQuotesKeyRef.current = key;

      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        const subMsg: StreamClientMessage = {
          type: 'stream:subscribe',
          focusSymbol: selectedSymbolRef.current,
          watchSymbols: clean,
        };
        ws.send(JSON.stringify(subMsg));
      }

      setSyncingUniverseQuotes(true);
      try {
        const res = await apiFetch(apiUrl('/api/market/nse-quotes'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ symbols: clean }),
        });
        const ct = res.headers.get('content-type') ?? '';
        if (res.ok && ct.includes('application/json')) {
          const payload = (await res.json()) as {
            source?: MarketDataSource;
            activeBroker?: string;
            quotes?: LiveQuoteTick[];
          };
          if (Array.isArray(payload.quotes) && payload.quotes.length > 0) {
            setLiveQuotes((prev) => mergeTickBatch(prev, payload.quotes!));
          }
        }
      } catch {
        // Non-fatal: table retains previous quotes or WebSocket ticks
      } finally {
        setSyncingUniverseQuotes(false);
      }
    },
    [brokerSyncVersion]
  );

  const handleVisibleUniverseSymbolsChange = useCallback(
    (symbols: string[]) => {
      universeWatchSymbolsRef.current = symbols.slice(0, 50);
      if (universeQuotesTimerRef.current !== null) {
        window.clearTimeout(universeQuotesTimerRef.current);
      }
      universeQuotesTimerRef.current = window.setTimeout(() => {
        universeQuotesTimerRef.current = null;
        void syncVisibleUniverseQuotes(universeWatchSymbolsRef.current, false);
      }, 220);
    },
    [syncVisibleUniverseQuotes]
  );

  useEffect(() => {
    if (brokerSyncVersion === 0) return;
    if (universeWatchSymbolsRef.current.length > 0) {
      void syncVisibleUniverseQuotes(universeWatchSymbolsRef.current, true);
    }
  }, [brokerSyncVersion, syncVisibleUniverseQuotes]);

  const liveQuotesRef = useRef<Record<string, LiveQuoteTick>>({});
  liveQuotesRef.current = liveQuotes;
  const universePollInFlightRef = useRef(false);

  // 1-second safety refresh when viewing Market Desk -> All NSE so table prices always tick live every 1s
  useEffect(() => {
    if (activeTab !== 'desk' || deskSubTab !== 'universe' || streamPaused) return;
    const timer = window.setInterval(() => {
      if (universePollInFlightRef.current) return;
      const syms = universeWatchSymbolsRef.current;
      if (syms.length === 0) return;

      const now = Date.now();
      const quotesMap = liveQuotesRef.current;
      const hasFreshWsTick = syms.some((s) => {
        const q = quotesMap[s];
        return q && q.source !== 'SNAPSHOT' && now - q.timestampMs <= 1400;
      });
      if (hasFreshWsTick) return;

      universePollInFlightRef.current = true;
      void syncVisibleUniverseQuotes(syms, true).finally(() => {
        universePollInFlightRef.current = false;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [activeTab, deskSubTab, streamPaused, syncVisibleUniverseQuotes]);

  const loadRrgSectors = useCallback(async (forceRefresh = false) => {
    setLoadingRrgSectors(true);
    try {
      const res = await apiFetch(
        apiUrl(forceRefresh ? '/api/market/rrg-sectors?refresh=1' : '/api/market/rrg-sectors')
      );
      const contentType = res.headers.get('content-type') ?? '';
      if (!res.ok || !contentType.includes('application/json')) return;
      const payload = (await res.json()) as RrgSectorsApiPayload;
      if (payload?.series && Object.keys(payload.series).length > 0) {
        setRrgSectorsPayload(payload);
      }
    } catch {
      // Keep previous RRG snapshot if transient failure
    } finally {
      setLoadingRrgSectors(false);
    }
  }, []);

  const navigateForDestination = useCallback(
    (sym: string, destination: NseSecurityDestination | 'stay') => {
      if (destination === 'stay') return;
      setSelectedSymbol(sym);
      if (destination === 'backtest') {
        setBacktestInitialMode('SINGLE_STOCK');
        setActiveTab('backtest');
      } else if (destination === 'risk') {
        setPortfolioSubTab('risk_positions');
        setActiveTab('portfolio');
      } else if (destination === 'alpha') {
        setDeskSubTab('alpha');
        setActiveTab('desk');
      } else if (destination === 'strategy') {
        setStrategySubTab('gemini_studio');
        setActiveTab('strategies');
      } else {
        setActiveTab('desk');
        setDeskSubTab('chart');
      }
    },
    []
  );

  const registerLoadedCandlesIntoWorkspace = useCallback(
    (
      loadedItems: Array<{
        symbol: string;
        candles: OhlcBar[];
        meta: InstrumentMeta;
      }>
    ) => {
      if (loadedItems.length === 0) return;
      const newInstrumentEntries: Record<string, OhlcBar[]> = {};
      const newMetaEntries: Record<string, InstrumentMeta> = {};

      for (const item of loadedItems) {
        const sym = item.symbol.toUpperCase().trim();
        dynamicInstrumentsRef.current[sym] = item.candles;
        newInstrumentEntries[sym] = item.candles;
        if (!CORE_FO_SYMBOL_SET.has(sym)) {
          newMetaEntries[sym] = item.meta;
          registerDynamicInstrumentMeta(item.meta);
        }
      }

      if (Object.keys(newMetaEntries).length > 0) {
        setDynamicMetaMap((prev) => {
          const merged = { ...prev, ...newMetaEntries };
          saveCustomNseSymbols(Object.keys(merged));
          return merged;
        });
      }

      setMarketData((prev) =>
        prev
          ? {
              ...prev,
              instruments: {
                ...prev.instruments,
                ...newInstrumentEntries,
              },
            }
          : prev
      );
    },
    []
  );

  const openAnyNseSecurity = useCallback(
    async (
      sec: NseUniverseSecurity,
      destination: NseSecurityDestination | 'stay' = 'chart'
    ) => {
      const sym = sec.symbol.toUpperCase().trim();
      const alreadyLoaded = Boolean(marketData?.instruments?.[sym]?.length);

      if (alreadyLoaded) {
        navigateForDestination(sym, destination);
        return;
      }

      setLoadingDynamicSymbol(sym);
      setErrorMsg(null);
      try {
        let candles: OhlcBar[] | null = null;
        let metaFromApi: {
          name?: string;
          sector?: SectorName;
          lotSize?: number;
          strikeStep?: number;
          yahooSymbol?: string;
        } | null = null;
        let usedBhavcopyFallback = false;

        let sourceFromApi: MarketDataSource = 'NSE_YAHOO_LIVE';

        try {
          const res = await apiFetch(
            apiUrl(`/api/market/candles?symbol=${encodeURIComponent(sym)}&interval=1d`)
          );
          const contentType = res.headers.get('content-type') ?? '';
          if (res.ok && contentType.includes('application/json')) {
            const data = (await res.json()) as {
              symbol: string;
              source?: MarketDataSource;
              candles?: OhlcBar[];
              meta?: {
                name: string;
                sector: SectorName;
                lotSize: number;
                strikeStep: number;
                yahooSymbol: string;
              };
            };
            if (Array.isArray(data.candles) && data.candles.length >= 30) {
              candles = data.candles;
              metaFromApi = data.meta ?? null;
              if (data.source) sourceFromApi = data.source;
            }
          }
        } catch {
          // Fall through to Bhavcopy-anchored series below
        }

        // If remote backend is on an older deploy (400 Unsupported NSE symbol) or Yahoo throttled,
        // anchor seamlessly to the stock's official NSE Bhavcopy OHLCV so all tools open cleanly with zero error
        if (!candles) {
          usedBhavcopyFallback = true;
          candles = buildBhavcopyAnchoredSeries({
            symbol: sym,
            sector: sec.sector,
            ltp: sec.ltp,
            prevClose: sec.prevClose,
            open: sec.open,
            high: sec.high,
            low: sec.low,
            volume: sec.volume,
            barsCount: 260,
          });
        }

        const latestClose = candles[candles.length - 1].close;
        const meta: InstrumentMeta = {
          symbol: sym,
          yahooSymbol: metaFromApi?.yahooSymbol ?? sec.yahooSymbol,
          name: metaFromApi?.name ?? sec.name,
          sector: metaFromApi?.sector ?? sec.sector,
          lotSize: metaFromApi?.lotSize ?? Math.max(1, sec.marketLot),
          strikeStep: metaFromApi?.strikeStep ?? computeStrikeStep(latestClose),
          weightInPortfolio: 5,
          basePrice: latestClose,
        };

        registerLoadedCandlesIntoWorkspace([{ symbol: sym, candles, meta }]);
        navigateForDestination(sym, destination);
        appendLog(
          'INFO',
          'DATA_FEED',
          sym,
          usedBhavcopyFallback
            ? `Loaded ${sym} (${sec.name}) anchored to official NSE Bhavcopy OHLCV.`
            : `Loaded live 2Y NSE daily candles for ${sym} (${sec.name}) via ${sourceFromApi}.`,
          {
            bars: candles.length,
            ltp: latestClose,
            sector: meta.sector,
            source: usedBhavcopyFallback ? 'NSE_BHAVCOPY_ANCHORED' : sourceFromApi,
          }
        );
      } finally {
        setLoadingDynamicSymbol(null);
      }
    },
    [marketData, navigateForDestination, registerLoadedCandlesIntoWorkspace, appendLog]
  );

  const batchLoadNseSecurities = useCallback(
    async (secs: NseUniverseSecurity[]) => {
      const pending = secs
        .filter((s) => {
          const sym = s.symbol.toUpperCase().trim();
          return sym.length > 0 && !marketData?.instruments?.[sym]?.length;
        })
        .slice(0, 20);
      if (pending.length === 0) return;

      setBatchLoadingNse(true);
      const secBySym = new Map(pending.map((s) => [s.symbol.toUpperCase().trim(), s]));
      try {
        const loadedItems: Array<{ symbol: string; candles: OhlcBar[]; meta: InstrumentMeta }> = [];

        // Try new single-request batch endpoint first
        let usedBatchApi = false;
        try {
          const res = await apiFetch(apiUrl('/api/market/candles-batch'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              symbols: pending.map((s) => s.symbol.toUpperCase().trim()),
              interval: '1d',
            }),
          });
          const ct = res.headers.get('content-type') ?? '';
          if (res.ok && ct.includes('application/json')) {
            type BatchCandleEntry = {
              symbol?: string;
              source?: string;
              candles: OhlcBar[];
              meta?: {
                name: string;
                sector: SectorName;
                lotSize: number;
                strikeStep: number;
                yahooSymbol: string;
              };
            };
            const payload = (await res.json()) as {
              items?: BatchCandleEntry[];
              results?: Record<string, BatchCandleEntry>;
            };

            const normalizedEntries: Array<{ sym: string; entry: BatchCandleEntry }> = [];
            if (Array.isArray(payload.items) && payload.items.length > 0) {
              for (const item of payload.items) {
                const sym = item.symbol?.toUpperCase().trim();
                if (sym) normalizedEntries.push({ sym, entry: item });
              }
            } else if (payload.results && Object.keys(payload.results).length > 0) {
              for (const [sym, entry] of Object.entries(payload.results)) {
                normalizedEntries.push({ sym: sym.toUpperCase().trim(), entry });
              }
            }

            if (normalizedEntries.length > 0) {
              usedBatchApi = true;
              for (const { sym, entry } of normalizedEntries) {
                if (!Array.isArray(entry.candles) || entry.candles.length < 30) continue;
                const sec = secBySym.get(sym);
                const latestClose = entry.candles[entry.candles.length - 1].close;
                loadedItems.push({
                  symbol: sym,
                  candles: entry.candles,
                  meta: {
                    symbol: sym,
                    yahooSymbol: entry.meta?.yahooSymbol ?? sec?.yahooSymbol ?? `${sym}.NS`,
                    name: entry.meta?.name ?? sec?.name ?? sym,
                    sector: entry.meta?.sector ?? sec?.sector ?? 'Index',
                    lotSize: entry.meta?.lotSize ?? Math.max(1, sec?.marketLot ?? 1),
                    strikeStep: entry.meta?.strikeStep ?? computeStrikeStep(latestClose),
                    weightInPortfolio: 5,
                    basePrice: latestClose,
                  },
                });
              }
            }
          }
        } catch {
          // Fall back to parallel individual /api/market/candles calls
        }

        if (!usedBatchApi) {
          const settled = await Promise.all(
            pending.slice(0, 10).map(async (sec) => {
              const sym = sec.symbol.toUpperCase().trim();
              try {
                const res = await apiFetch(
                  apiUrl(`/api/market/candles?symbol=${encodeURIComponent(sym)}&interval=1d`)
                );
                const ct = res.headers.get('content-type') ?? '';
                if (!res.ok || !ct.includes('application/json')) return null;
                const data = (await res.json()) as {
                  candles?: OhlcBar[];
                  meta?: {
                    name: string;
                    sector: SectorName;
                    lotSize: number;
                    strikeStep: number;
                    yahooSymbol: string;
                  };
                };
                if (!Array.isArray(data.candles) || data.candles.length < 30) return null;
                const latestClose = data.candles[data.candles.length - 1].close;
                return {
                  symbol: sym,
                  candles: data.candles,
                  meta: {
                    symbol: sym,
                    yahooSymbol: data.meta?.yahooSymbol ?? sec.yahooSymbol,
                    name: data.meta?.name ?? sec.name,
                    sector: data.meta?.sector ?? sec.sector,
                    lotSize: data.meta?.lotSize ?? Math.max(1, sec.marketLot),
                    strikeStep: data.meta?.strikeStep ?? computeStrikeStep(latestClose),
                    weightInPortfolio: 5,
                    basePrice: latestClose,
                  },
                };
              } catch {
                return null;
              }
            })
          );
          for (const item of settled) {
            if (item) loadedItems.push(item);
          }
        }

        // Fill any remaining symbols (e.g. if remote Render API hasn't redeployed yet) from official NSE Bhavcopy OHLCV
        const loadedSymSet = new Set(loadedItems.map((i) => i.symbol));
        for (const sec of pending.slice(0, 10)) {
          const sym = sec.symbol.toUpperCase().trim();
          if (loadedSymSet.has(sym)) continue;
          const fallbackBars = buildBhavcopyAnchoredSeries({
            symbol: sym,
            sector: sec.sector,
            ltp: sec.ltp,
            prevClose: sec.prevClose,
            open: sec.open,
            high: sec.high,
            low: sec.low,
            volume: sec.volume,
            barsCount: 260,
          });
          const latestClose = fallbackBars[fallbackBars.length - 1].close;
          loadedItems.push({
            symbol: sym,
            candles: fallbackBars,
            meta: {
              symbol: sym,
              yahooSymbol: sec.yahooSymbol,
              name: sec.name,
              sector: sec.sector,
              lotSize: Math.max(1, sec.marketLot),
              strikeStep: computeStrikeStep(latestClose),
              weightInPortfolio: 5,
              basePrice: latestClose,
            },
          });
        }

        if (loadedItems.length > 0) {
          registerLoadedCandlesIntoWorkspace(loadedItems);
          appendLog(
            'INFO',
            'DATA_FEED',
            'NSE_BATCH',
            `Batch-loaded ${loadedItems.length} NSE stocks into Signals, Alpha Scanner, Backtest, Strategy & Risk tools.`,
            { count: loadedItems.length, symbols: loadedItems.map((i) => i.symbol).join(', ') }
          );
        }
      } finally {
        setBatchLoadingNse(false);
      }
    },
    [marketData, registerLoadedCandlesIntoWorkspace, appendLog]
  );

  // Auto-rehydrate user's previously loaded custom NSE stocks once baseline data & directory are ready
  useEffect(() => {
    if (hydratedSavedCustomRef.current || !marketData || !fullNseUniverse) return;
    hydratedSavedCustomRef.current = true;
    const savedSyms = loadSavedCustomNseSymbols();
    if (savedSyms.length === 0) return;
    const bySym = new Map(fullNseUniverse.securities.map((s) => [s.symbol, s]));
    const secs = savedSyms
      .map((sym) => bySym.get(sym))
      .filter((s): s is NseUniverseSecurity => Boolean(s));
    if (secs.length > 0) {
      void batchLoadNseSecurities(secs);
    }
  }, [marketData, fullNseUniverse, batchLoadNseSecurities]);

  const inspectAnySymbol = useCallback(
    (rawSymbol: string) => {
      const sym = rawSymbol.toUpperCase().trim();
      if (!sym) return;
      if (marketData?.instruments?.[sym]?.length) {
        setSelectedSymbol(sym);
        setDeskSubTab('chart');
        setActiveTab('desk');
        return;
      }
      const match = fullNseUniverse?.securities.find((s) => s.symbol === sym);
      const sec: NseUniverseSecurity = match ?? {
        symbol: sym,
        yahooSymbol: `${sym}.NS`,
        name: sym,
        series: 'EQ',
        securityType: 'EQ',
        isin: '',
        listingDate: '',
        marketLot: 1,
        faceValue: 10,
        industry: 'NSE Equity',
        sector: 'Index',
        isFoCore: false,
        ltp: null,
        prevClose: null,
        open: null,
        high: null,
        low: null,
        change: null,
        changePct: null,
        volume: null,
        turnoverLakhs: null,
        trades: null,
        deliveryQty: null,
        deliveryPct: null,
        tradeDate: null,
      };
      void openAnyNseSecurity(sec, 'chart');
    },
    [marketData, fullNseUniverse, openAnyNseSecurity]
  );

  useEffect(() => {
    loadMarketData(false);
    void loadFullNseUniverse(false);
    const rrgWarmTimer = window.setTimeout(() => {
      void loadRrgSectors(false);
    }, 600);
    const interval = setInterval(() => {
      loadMarketData(false);
    }, 60_000);
    return () => {
      window.clearTimeout(rrgWarmTimer);
      clearInterval(interval);
    };
  }, [loadMarketData, loadFullNseUniverse, loadRrgSectors]);

  // If initial /api/market/rrg-sectors missed during Render cold-start/deploy, retry cleanly on entering Sector & Heatmap
  const lastRrgTabRetryRef = useRef<number>(0);
  useEffect(() => {
    if (activeTab !== 'rotation') return;
    if (rrgSectorsPayload && Object.keys(rrgSectorsPayload.series).length >= 20) return;
    if (loadingRrgSectors) return;
    const now = Date.now();
    if (now - lastRrgTabRetryRef.current < 8000) return;
    lastRrgTabRetryRef.current = now;
    void loadRrgSectors(false);
  }, [activeTab, rrgSectorsPayload, loadingRrgSectors, loadRrgSectors]);

  // If the full 3,487 NSE directory has not hydrated yet when opening All NSE tab, retry automatically
  const lastUniverseRetryRef = useRef<number>(0);
  useEffect(() => {
    if (activeTab !== 'desk' || deskSubTab !== 'universe') return;
    if (fullNseUniverse && fullNseUniverse.securities.length >= 500) return;
    if (loadingFullUniverse) return;
    const now = Date.now();
    if (now - lastUniverseRetryRef.current < 5000) return;
    lastUniverseRetryRef.current = now;
    void loadFullNseUniverse(false);
  }, [activeTab, deskSubTab, fullNseUniverse, loadingFullUniverse, loadFullNseUniverse]);

  // Real-time WebSocket market stream with requestAnimationFrame coalescing & auto-reconnect
  useEffect(() => {
    if (streamPaused) {
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      return;
    }

    let cancelled = false;
    let reconnectTimer: number | null = null;
    let backoffMs = 1000;

    const flushPendingTicks = () => {
      rafIdRef.current = null;
      if (pendingTicksRef.current.size === 0) return;
      const batch = Array.from(pendingTicksRef.current.values());
      pendingTicksRef.current.clear();

      let latestTs = 0;
      for (const t of batch) {
        if (t.timestampMs > latestTs) latestTs = t.timestampMs;
      }

      setLiveQuotes((prev) => mergeTickBatch(prev, batch));
      if (latestTs > 0) {
        setLastTickMs((prev) => (prev === null || latestTs > prev ? latestTs : prev));
      }
    };

    const scheduleFlush = () => {
      if (rafIdRef.current === null) {
        rafIdRef.current = window.requestAnimationFrame(flushPendingTicks);
      }
    };

    const connect = () => {
      if (cancelled) return;
      const url = marketWebSocketUrl();

      try {
        const ws = new WebSocket(url);
        wsRef.current = ws;

        ws.addEventListener('open', () => {
          backoffMs = 1000;
          const subMsg: StreamClientMessage = {
            type: 'stream:subscribe',
            focusSymbol: selectedSymbolRef.current,
            watchSymbols: universeWatchSymbolsRef.current,
          };
          ws.send(JSON.stringify(subMsg));
        });

        ws.addEventListener('message', (event) => {
          if (cancelled) return;
          try {
            const msg = JSON.parse(String(event.data)) as StreamServerMessage;
            if (msg.type === 'stream:snapshot' && msg.quotes) {
              for (const tick of Object.values(msg.quotes)) {
                pendingTicksRef.current.set(tick.symbol, tick);
              }
              scheduleFlush();
            } else if (msg.type === 'tick:batch' && Array.isArray(msg.ticks)) {
              for (const tick of msg.ticks) {
                pendingTicksRef.current.set(tick.symbol, tick);
              }
              scheduleFlush();
            }
          } catch {
            // Ignore malformed socket frames
          }
        });

        const handleCloseOrError = () => {
          if (wsRef.current === ws) {
            wsRef.current = null;
          }
          if (cancelled) return;
          if (reconnectTimer !== null) return;
          const delay = backoffMs;
          backoffMs = Math.min(10_000, backoffMs * 2);
          reconnectTimer = window.setTimeout(() => {
            reconnectTimer = null;
            connect();
          }, delay);
        };

        ws.addEventListener('close', handleCloseOrError);
        ws.addEventListener('error', handleCloseOrError);
      } catch {
        // Fallback retry handled by reconnect timer
      }
    };

    connect();

    return () => {
      cancelled = true;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
      }
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      pendingTicksRef.current.clear();
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [streamPaused, brokerSyncVersion]);

  // Prioritize the currently inspected NSE symbol & visible All-NSE page on the server WebSocket feed
  useEffect(() => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      const subMsg: StreamClientMessage = {
        type: 'stream:subscribe',
        focusSymbol: selectedSymbol,
        watchSymbols: universeWatchSymbolsRef.current,
      };
      ws.send(JSON.stringify(subMsg));
    }
  }, [selectedSymbol]);

  const dynamicMetasList = useMemo(() => Object.values(dynamicMetaMap), [dynamicMetaMap]);

  const loadedSymbolsSet = useMemo(
    () => new Set(Object.keys(marketData?.instruments ?? {})),
    [marketData?.instruments]
  );

  // Merge live WebSocket/broker quotes & loaded candle closes into the 3,487 NSE directory so breadth & prices stay live
  const linkedNseUniverse = useMemo<NseFullUniversePayload | null>(() => {
    if (!fullNseUniverse) return null;
    return mergeLiveQuotesIntoUniverse(fullNseUniverse, liveQuotes, marketData?.instruments, {
      activeBroker: brokerStatus?.broker ?? marketData?.activeBroker ?? fullNseUniverse.activeBroker,
      liveFeedSource:
        (brokerStatus?.activeFeedSource as MarketDataSource | undefined) ??
        fullNseUniverse.liveFeedSource,
    });
  }, [fullNseUniverse, marketData?.instruments, marketData?.activeBroker, liveQuotes, brokerStatus]);

  // Derive Sector Rotation + Base Multi-Factor Trade Signals whenever market data refreshes
  const { sectorMetrics, baseSignals } = useMemo(() => {
    if (!marketData) {
      return { sectorMetrics: [] as SectorRotationMetric[], baseSignals: [] as TradeSignal[] };
    }

    const allActiveMetas: InstrumentMeta[] = [...NSE_FO_UNIVERSE, ...dynamicMetasList];
    const niftyBars = marketData.instruments?.['NIFTY'] ?? [];
    const sectorList: SectorRotationMetric[] = [];
    const sectorMap = new Map<SectorName, SectorRotationMetric>();

    const sectors = Object.keys(SECTOR_BENCHMARK_SYMBOLS) as SectorName[];
    for (const sector of sectors) {
      const benchBars = marketData.sectorBenchmarks?.[sector];
      const benchSymbol = SECTOR_BENCHMARK_SYMBOLS[sector] ?? '^NSEI';
      const constituents = allActiveMetas.filter((m) => m.sector === sector);

      // Find top 1D performer in sector
      let leader = constituents[0]?.symbol ?? 'NIFTY';
      let bestPct = -Infinity;
      for (const c of constituents) {
        const bars = marketData.instruments?.[c.symbol];
        if (bars && bars.length >= 2) {
          const pct =
            ((bars[bars.length - 1].close - bars[bars.length - 2].close) /
              Math.max(1, bars[bars.length - 2].close)) *
            100;
          if (pct > bestPct) {
            bestPct = pct;
            leader = c.symbol;
          }
        }
      }

      if (benchBars && benchBars.length >= 25 && niftyBars.length >= 25) {
        const metric = calculateSectorRotation(
          sector,
          benchSymbol,
          benchBars,
          niftyBars,
          leader,
          constituents.length
        );
        sectorList.push(metric);
        sectorMap.set(sector, metric);
      }
    }

    const computedSignals: TradeSignal[] = [];
    for (const meta of allActiveMetas) {
      const bars = marketData.instruments[meta.symbol];
      if (!bars || bars.length < 30) continue;
      const metric = sectorMap.get(meta.sector);
      computedSignals.push(analyzeInstrument(meta, bars, metric));
    }

    // Rank all NSE instruments strictly #1..#N using 5-pillar composite score (1D Dot + RSI/Div + EMA Rev + EMA Brk + 1D OB)
    const rankedSignals = rankTradeSignals(computedSignals);

    return {
      sectorMetrics: sectorList.sort((a, b) => b.rsRatio - a.rsRatio),
      baseSignals: rankedSignals,
    };
  }, [marketData, dynamicMetasList]);

  const alphaUniverseInput = useMemo(
    () => ({
      instruments: marketData?.instruments ?? {},
      sectorBenchmarks: marketData?.sectorBenchmarks ?? {},
      extraMetas: dynamicMetasList,
      hourlyInstruments:
        activeHourlyCandles && activeHourlyCandles.length >= 25
          ? { [selectedSymbol]: activeHourlyCandles }
          : undefined,
      asOf: marketData?.asOf ?? new Date().toISOString(),
      dataFeedMode: (
        !isLiveMarketSource(marketData?.source)
          ? 'CACHED_FALLBACK'
          : lastTickMs !== null && !streamPaused
            ? 'LIVE_REALTIME'
            : 'DELAYED_POLL'
      ) as 'LIVE_REALTIME' | 'DELAYED_POLL' | 'CACHED_FALLBACK',
    }),
    [marketData, dynamicMetasList, activeHourlyCandles, selectedSymbol, lastTickMs, streamPaused]
  );

  // Run full 18-Step NSE Alpha Scanner pipeline whenever data or config updates
  const alphaScanOutput = useMemo(
    () => runAlphaScannerPipeline(alphaUniverseInput, alphaConfig),
    [alphaUniverseInput, alphaConfig]
  );

  // Convert all saved Alpha Scanner presets (with live active edits merged in) for Backtest Lab (Single Stock + Multi-Year Portfolio)
  const alphaPresetsAsStrategies = useMemo(() => {
    const mergedPresets = alphaPresets.some((p) => p.id === alphaConfig.id)
      ? alphaPresets.map((p) => (p.id === alphaConfig.id ? alphaConfig : p))
      : [alphaConfig, ...alphaPresets];
    return mergedPresets.map((preset) => alphaConfigToCustomStrategy(preset));
  }, [alphaPresets, alphaConfig]);

  const allBacktestStrategies = useMemo(
    () => [...alphaPresetsAsStrategies, ...savedStrategies],
    [alphaPresetsAsStrategies, savedStrategies]
  );

  const activeCustomSignalStrategy = useMemo(
    () => savedStrategies.find((s) => s.id === activeSignalStrategyId) ?? null,
    [savedStrategies, activeSignalStrategyId]
  );

  // Apply active NSE Alpha Scanner (default or any saved Alpha preset) OR saved custom strategy across all 51 stocks
  const signals = useMemo(() => {
    if (activeSignalStrategyId === ALPHA_SCANNER_STRATEGY_ID) {
      return applyAlphaScanToTradeSignals(baseSignals, alphaScanOutput);
    }
    if (activeSignalStrategyId?.startsWith(ALPHA_PRESET_STRATEGY_PREFIX)) {
      const presetId = activeSignalStrategyId.slice(ALPHA_PRESET_STRATEGY_PREFIX.length);
      const matchedPreset =
        presetId === alphaConfig.id
          ? alphaConfig
          : alphaPresets.find((p) => p.id === presetId) ?? alphaConfig;
      const scanForPreset =
        matchedPreset.id === alphaConfig.id
          ? alphaScanOutput
          : runAlphaScannerPipeline(alphaUniverseInput, matchedPreset);
      return applyAlphaScanToTradeSignals(baseSignals, scanForPreset);
    }
    if (!activeCustomSignalStrategy) return baseSignals;
    const secMap = new Map(sectorMetrics.map((m) => [m.sector, m]));
    const evaluated = baseSignals.map((sig) =>
      evaluateSignalWithStrategy(sig, activeCustomSignalStrategy, secMap.get(sig.sector))
    );
    return rankTradeSignals(evaluated);
  }, [
    baseSignals,
    activeSignalStrategyId,
    alphaScanOutput,
    alphaConfig,
    alphaPresets,
    alphaUniverseInput,
    activeCustomSignalStrategy,
    sectorMetrics,
  ]);

  // Unified instant search across ALL NSE F&O stocks, CE/PE option strikes, AND all 2,700+ NSE listed equities & ETFs
  const topSearchResults = useMemo(() => {
    const livePriceMap: Record<string, { price: number; changePct: number }> = {};
    for (const [sym, tick] of Object.entries(liveQuotes)) {
      livePriceMap[sym] = { price: tick.price, changePct: tick.changePct };
    }
    return searchStocksAndOptions(topSearchQuery, signals, livePriceMap, 8);
  }, [topSearchQuery, signals, liveQuotes]);

  const topUniverseSearchResults = useMemo(() => {
    const q = topSearchQuery.trim();
    if (!q || !linkedNseUniverse) return [];
    const loadedSet = new Set(signals.map((s) => s.symbol));
    return filterAndSortNseUniverse(linkedNseUniverse.securities, {
      search: q,
      sortBy: 'turnover',
      sortDir: 'desc',
    })
      .filter((sec) => !loadedSet.has(sec.symbol))
      .slice(0, 8);
  }, [topSearchQuery, linkedNseUniverse, signals]);

  const workspaceShortcuts = useMemo(() => {
    const all = [
      {
        id: 'ws-pulse',
        label: 'Market Pulse Intelligence',
        subtitle: 'Session mood, expected NIFTY/BANKNIFTY ranges, VIX & F&O order flow',
        run: () => {
          setActiveTab('desk');
          setDeskSubTab('pulse');
        },
      },
      {
        id: 'ws-universe',
        label: `All NSE Directory (${fullNseUniverse ? fullNseUniverse.totalCount.toLocaleString('en-IN') : '2,700+'})`,
        subtitle: 'Search & stream any NSE equity or ETF via your connected broker API & official Bhavcopy',
        run: () => {
          setActiveTab('desk');
          setDeskSubTab('universe');
        },
      },
      {
        id: 'ws-chart',
        label: 'Chart & Live Signals',
        subtitle: 'Technical candlesticks, Royston dots, Order Blocks & ranked table',
        run: () => {
          setActiveTab('desk');
          setDeskSubTab('chart');
        },
      },
      {
        id: 'ws-alpha',
        label: 'Alpha 18-Step Scanner',
        subtitle: 'Strict P1–P9 NSE options scanner & watchlist',
        run: () => {
          setActiveTab('desk');
          setDeskSubTab('alpha');
        },
      },
      {
        id: 'ws-rotation',
        label: 'Sector & Heatmap (RRG)',
        subtitle: 'StockMojo-style interactive RRG rotation trails & F&O breadth heatmap',
        run: () => setActiveTab('rotation'),
      },
      {
        id: 'ws-portfolio-bt',
        label: 'Multi-Year Portfolio Backtest',
        subtitle: 'Daily Buy/Sell execution tracker, equity curve & trade chart inspector',
        run: () => {
          setBacktestInitialMode('PORTFOLIO');
          setActiveTab('backtest');
        },
      },
      {
        id: 'ws-strategies',
        label: 'Strategy Builder & Gemini Coach',
        subtitle: 'Configure Alpha P1–P9 rules or teach custom indicator strategies',
        run: () => setActiveTab('strategies'),
      },
      {
        id: 'ws-portfolio',
        label: 'Portfolio & Risk Sizer',
        subtitle: 'Live paper positions, RSI Safety Net & audit log',
        run: () => setActiveTab('portfolio'),
      },
    ];
    const q = topSearchQuery.trim().toLowerCase();
    if (!q) return all;
    return all.filter(
      (item) =>
        item.label.toLowerCase().includes(q) || item.subtitle.toLowerCase().includes(q)
    );
  }, [topSearchQuery, fullNseUniverse]);

  // Global Ctrl+K / Cmd+K shortcut to jump straight into Command Search
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        topSearchInputRef.current?.focus();
        topSearchInputRef.current?.select();
        setTopSearchOpen(true);
      } else if (e.key === 'Escape' && topSearchOpen) {
        setTopSearchOpen(false);
        topSearchInputRef.current?.blur();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [topSearchOpen]);

  // Real-time Market Pulse Intelligence Snapshot (linked with full 3,487 NSE directory + dynamically loaded stocks)
  const marketPulse = useMemo(() => {
    if (!marketData) return null;
    return buildMarketPulseSnapshot({
      marketData,
      signals,
      sectors: sectorMetrics,
      liveQuotes,
      extraMetas: dynamicMetasList,
      fullUniverse: linkedNseUniverse,
    });
  }, [marketData, signals, sectorMetrics, liveQuotes, dynamicMetasList, linkedNseUniverse]);

  // Seed initial paper positions and initial signal logs once after first data load
  const [seeded, setSeeded] = useState(false);
  useEffect(() => {
    if (!seeded && signals.length > 3) {
      setSeeded(true);
      const topSignal = signals[0];
      setSelectedSymbol(topSignal.symbol);

      const seedSignals = signals.slice(0, 2);
      const initialPositions: PaperPosition[] = seedSignals.map((sig, idx) => {
        const isShort = sig.action === 'SELL';
        const entry = Number((sig.optionIdea.estimatedPremium * (idx === 0 ? 0.96 : 1.02)).toFixed(2));
        const curr = sig.optionIdea.estimatedPremium;
        const qty = sig.lotSize;
        const unrealized = (curr - entry) * qty;
        return {
          id: `POS-INIT-${idx + 1}`,
          symbol: sig.symbol,
          sector: sig.sector,
          direction: isShort ? 'SHORT' : 'LONG',
          instrumentType: 'OPTION',
          contractLabel: sig.optionIdea.contractLabel,
          lots: 1,
          lotSize: sig.lotSize,
          quantity: qty,
          entryPrice: entry,
          currentPrice: curr,
          stopLoss: Number((entry * 0.65).toFixed(2)),
          target: Number((entry * 1.6).toFixed(2)),
          underlyingEntryPrice: sig.entryPrice,
          underlyingStopLoss: sig.stopLoss,
          underlyingTarget: sig.target1,
          optionType: sig.optionIdea.optionType,
          strike: sig.optionIdea.strike,
          optionValidation: sig.optionIdea.validation,
          riskInr: sig.optionIdea.maxLossPerLot,
          unrealizedPnl: unrealized,
          openedAt: formatIstTime(),
        };
      });
      setOpenPositions(initialPositions);

      for (const sig of signals.slice(0, 3)) {
        appendLog(
          'SIGNAL',
          'SCANNER',
          sig.symbol,
          `${sig.action} swing setup detected (${sig.confidence}/100 confluence, ${sig.sectorQuadrant} sector).`,
          {
            ltp: sig.ltp,
            rsi: sig.rsi14,
            poc: sig.volumeProfile.poc,
            option: sig.optionIdea.contractLabel,
          }
        );
      }
    }
  }, [seeded, signals, appendLog]);

  const baseActiveSignal = useMemo(
    () => signals.find((s) => s.symbol === selectedSymbol) ?? signals[0] ?? null,
    [signals, selectedSymbol]
  );

  // Always fetch live Hourly (1H) candles for the selected stock so 1H Order Block levels anchor SL & Targets
  useEffect(() => {
    if (!baseActiveSignal) return;
    const controller = new AbortController();
    let active = true;
    setActiveHourlyCandles(null);

    const refreshParam = brokerSyncVersion > 0 ? '&refresh=1' : '';
    apiFetch(apiUrl(`/api/market/candles?symbol=${encodeURIComponent(baseActiveSignal.symbol)}&interval=60m${refreshParam}`),
      { signal: controller.signal }
    )
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('1H fetch failed'))))
      .then((data: { candles?: OhlcBar[] }) => {
        if (active && Array.isArray(data.candles) && data.candles.length >= 25) {
          setActiveHourlyCandles(data.candles);
        }
      })
      .catch(() => {
        if (active) setActiveHourlyCandles(null);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [baseActiveSignal?.symbol, brokerSyncVersion]);

  // Fetch fresh internet news sentiment for Overall Nifty 50 + currently selected NSE stock
  useEffect(() => {
    if (!baseActiveSignal) return;
    const controller = new AbortController();
    let active = true;
    setLoadingNews(true);

    apiFetch(apiUrl(`/api/market/news?symbol=${encodeURIComponent(baseActiveSignal.symbol)}`), {
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('News fetch failed'))))
      .then((data: MarketNewsPayload) => {
        if (active) setNewsData(data);
      })
      .catch(() => {
        // Keep previous Nifty news if transient error occurs
      })
      .finally(() => {
        if (active) setLoadingNews(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [baseActiveSignal?.symbol]);

  const activeSignal = useMemo(() => {
    if (!baseActiveSignal) return null;
    if (activeHourlyCandles && activeHourlyCandles.length >= 25) {
      return refineSignalWithHourlyLevels(baseActiveSignal, activeHourlyCandles);
    }
    return baseActiveSignal;
  }, [baseActiveSignal, activeHourlyCandles]);

  // Fetch alternate timeframe candles for Signals & Chart panel when chartTimeframe !== '1D'
  useEffect(() => {
    if (!baseActiveSignal) return;
    if (chartTimeframe === '1D') {
      setChartCustomCandles(null);
      setLoadingChartTf(false);
      return;
    }
    if (chartTimeframe === '1H' && activeHourlyCandles && activeHourlyCandles.length >= 25) {
      setChartCustomCandles(activeHourlyCandles);
      setLoadingChartTf(false);
      return;
    }

    const controller = new AbortController();
    let active = true;
    setLoadingChartTf(true);

    const refreshParam = brokerSyncVersion > 0 ? '&refresh=1' : '';
    apiFetch(apiUrl(`/api/market/candles?symbol=${encodeURIComponent(baseActiveSignal.symbol)}&interval=${CHART_INTERVAL_MAP[chartTimeframe]}${refreshParam}`),
      { signal: controller.signal }
    )
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('Candle fetch failed'))))
      .then((data: { candles?: OhlcBar[] }) => {
        if (active && Array.isArray(data.candles) && data.candles.length >= 25) {
          setChartCustomCandles(data.candles);
        }
      })
      .catch(() => {
        if (active) setChartCustomCandles(null);
      })
      .finally(() => {
        if (active) setLoadingChartTf(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [baseActiveSignal?.symbol, chartTimeframe, activeHourlyCandles, brokerSyncVersion]);

  const handleExportCsv = () => {
    if (signals.length === 0) return;
    const csv = buildSignalsCsv(signals);
    downloadTextFile(
      `marketlab-nse-signals-${new Date().toISOString().slice(0, 10)}.csv`,
      csv,
      'text/csv;charset=utf-8'
    );
    appendLog('INFO', 'EXECUTION', 'CSV_EXPORT', `Exported ${signals.length} ranked NSE signals to CSV.`, {
      rows: signals.length,
    });
  };

  const handleStageOrder = (
    sig: TradeSignal,
    instrumentType: 'STOCK' | 'FUTURES' | 'OPTION',
    lots: number,
    quantity: number,
    estimatedRiskInr: number
  ) => {
    const qty = instrumentType === 'STOCK' ? Math.max(1, quantity) : lots * sig.lotSize;
    const entry =
      instrumentType === 'OPTION' ? sig.optionIdea.estimatedPremium : sig.entryPrice;
    const simulatedSlippage = Number((entry * 0.0008).toFixed(2));
    const fillPrice = Number((entry + simulatedSlippage).toFixed(2));

    const contractLabel =
      instrumentType === 'OPTION'
        ? sig.optionIdea.contractLabel
        : instrumentType === 'STOCK'
          ? `${sig.symbol} EQ (Cash Swing)`
          : `${sig.symbol} FUT (Current Exp)`;

    const newPos: PaperPosition = {
      id: `POS-${Date.now()}`,
      symbol: sig.symbol,
      sector: sig.sector,
      direction: sig.action === 'SELL' ? 'SHORT' : 'LONG',
      instrumentType,
      contractLabel,
      lots: instrumentType === 'STOCK' ? 0 : lots,
      lotSize: instrumentType === 'STOCK' ? 1 : sig.lotSize,
      quantity: qty,
      entryPrice: fillPrice,
      currentPrice: entry,
      stopLoss:
        instrumentType === 'OPTION' ? Number((fillPrice * 0.65).toFixed(2)) : sig.stopLoss,
      target:
        instrumentType === 'OPTION' ? Number((fillPrice * 1.65).toFixed(2)) : sig.target1,
      underlyingEntryPrice: sig.entryPrice,
      underlyingStopLoss: sig.stopLoss,
      underlyingTarget: sig.target1,
      optionType: sig.optionIdea.optionType,
      strike: sig.optionIdea.strike,
      optionValidation: sig.optionIdea.validation,
      riskInr: estimatedRiskInr,
      unrealizedPnl: Number(((entry - fillPrice) * qty).toFixed(2)),
      openedAt: formatIstTime(),
    };

    setOpenPositions((prev) => [newPos, ...prev]);

    appendLog(
      'RISK_PASS',
      'RISK_ENGINE',
      sig.symbol,
      instrumentType === 'STOCK'
        ? `Pre-trade risk checks passed (${qty} shares, ₹${estimatedRiskInr.toLocaleString('en-IN')} risk).`
        : `Pre-trade risk checks passed (${lots} lot${lots > 1 ? 's' : ''}, ₹${estimatedRiskInr.toLocaleString('en-IN')} risk).`,
      {
        instrumentType,
        lots: newPos.lots,
        qty,
        riskInr: estimatedRiskInr,
        sizing: riskProfile.sizingMethod,
      }
    );

    appendLog(
      'ORDER_FILL',
      'EXECUTION',
      sig.symbol,
      `Staged paper ${instrumentType} order: ${newPos.contractLabel} @ ₹${fillPrice}.`,
      {
        fillPrice,
        slippageInr: simulatedSlippage,
        stopLoss: newPos.stopLoss,
        target: newPos.target,
      }
    );
  };

  const handleClosePosition = (id: string, closeReason = 'Manual close') => {
    const target = openPositions.find((p) => p.id === id);
    if (!target) return;
    setOpenPositions((prev) => prev.filter((p) => p.id !== id));
    setDailyRealizedPnl((prev) => Math.round(prev + target.unrealizedPnl));

    const tick = liveQuotes[target.symbol];
    const historyRecord: AlphaTradeHistoryRecord = {
      id: `HIST-${Date.now()}`,
      symbol: target.symbol,
      sector: target.sector,
      direction: target.direction,
      optionType:
        target.optionType ?? (target.direction === 'SHORT' ? 'PE' : 'CE'),
      contractLabel: target.contractLabel,
      strike: target.strike ?? target.optionValidation?.selectedStrike ?? 0,
      expiryDate: target.optionValidation?.expiryDate ?? 'Monthly Exp',
      lots: Math.max(1, target.lots),
      lotSize: target.lotSize,
      underlyingEntry: target.underlyingEntryPrice ?? target.entryPrice,
      underlyingExit: tick?.price ?? target.underlyingEntryPrice ?? target.currentPrice,
      optionEntryPremium: target.entryPrice,
      optionExitPremium: target.currentPrice,
      realizedPnlInr: Math.round(target.unrealizedPnl),
      openedAt: target.openedAt,
      closedAt: formatIstTime(),
      openReason: `Staged via ${activeSignalStrategyId === ALPHA_SCANNER_STRATEGY_ID ? alphaConfig.name : 'Scanner'}`,
      closeReason,
      closedBySafetyNet: closeReason.toLowerCase().includes('rsi'),
    };
    setAlphaTradeHistory((prev) => {
      const next = [historyRecord, ...prev].slice(0, 200);
      saveAlphaTradeHistory(next);
      return next;
    });

    appendLog(
      'ORDER_FILL',
      'EXECUTION',
      target.symbol,
      `Closed paper position ${target.contractLabel} (${closeReason}) with realized PnL ₹${Math.round(target.unrealizedPnl).toLocaleString('en-IN')}.`,
      {
        exitPrice: target.currentPrice,
        realizedPnl: Math.round(target.unrealizedPnl),
      }
    );
  };

  const handleTrackAlphaRecommendation = (stock: AlphaStockScanResult) => {
    const opt = stock.optionRecommendation;
    const isPe = stock.verdict === 'BUY PE';
    const entryPrem = opt?.estimatedPremium ?? Math.max(15, Number((stock.ltp * 0.025).toFixed(2)));
    const qty = stock.lotSize;
    const newPos: PaperPosition = {
      id: `POS-ALPHA-${Date.now()}`,
      symbol: stock.symbol,
      sector: stock.sector,
      direction: isPe ? 'SHORT' : 'LONG',
      instrumentType: 'OPTION',
      contractLabel: opt?.contractLabel ?? `${stock.symbol} ${isPe ? 'PE' : 'CE'}`,
      lots: 1,
      lotSize: stock.lotSize,
      quantity: qty,
      entryPrice: entryPrem,
      currentPrice: entryPrem,
      stopLoss: opt?.optionStopLossPremium ?? Number((entryPrem * 0.65).toFixed(2)),
      target: opt?.optionTargetPremium ?? Number((entryPrem * 1.65).toFixed(2)),
      underlyingEntryPrice: stock.tradePlan.entryPrice || stock.ltp,
      underlyingStopLoss: stock.tradePlan.stopLoss,
      underlyingTarget: stock.tradePlan.target1,
      optionType: isPe ? 'PE' : 'CE',
      strike: opt?.selectedStrike,
      optionValidation: opt?.validation,
      riskInr: opt?.totalLotValue ?? Math.round(entryPrem * qty),
      unrealizedPnl: 0,
      openedAt: formatIstTime(),
    };
    setOpenPositions((prev) => [newPos, ...prev]);
    appendLog(
      'ORDER_FILL',
      'EXECUTION',
      stock.symbol,
      `Tracked manual Alpha Scanner paper trade: ${newPos.contractLabel} @ ₹${entryPrem} (Score ${stock.finalScore}/100, R:R ${stock.tradePlan.riskReward1}:1).`,
      {
        score: stock.finalScore,
        verdict: stock.verdict,
        strike: opt?.selectedStrike ?? 0,
      }
    );
  };

  const navItems: Array<{
    id: NavTab;
    label: string;
    subtitle: string;
    icon: React.ReactNode;
    meta?: string;
  }> = [
    {
      id: 'desk',
      label: 'Market Desk',
      subtitle: 'Pulse, Chart & Alpha',
      icon: <Activity className="w-4 h-4 shrink-0" />,
      meta: `${alphaScanOutput.recommendations.length}`,
    },
    {
      id: 'rotation',
      label: 'Sector & Heatmap',
      subtitle: 'F&O Breadth & RRG Trajectory',
      icon: <Grid2x2 className="w-4 h-4 shrink-0" />,
    },
    {
      id: 'strategies',
      label: 'Strategy Builder',
      subtitle: 'Alpha P1–P9 & Gemini Coach',
      icon: <SlidersHorizontal className="w-4 h-4 shrink-0" />,
      meta: `${allBacktestStrategies.length}`,
    },
    {
      id: 'backtest',
      label: 'Backtest Lab',
      subtitle: 'Single, Portfolio & Validator',
      icon: <BarChart3 className="w-4 h-4 shrink-0" />,
    },
    {
      id: 'portfolio',
      label: 'Portfolio & Execution',
      subtitle: 'Risk Sizer, Positions & Audit',
      icon: <ShieldCheck className="w-4 h-4 shrink-0" />,
      meta: openPositions.length > 0 ? `${openPositions.length}` : undefined,
    },
  ];

  const activeNavItem = navItems.find((n) => n.id === activeTab) ?? navItems[0];
  const activeNavLabel = activeNavItem.label;

  const greenDotTodayCount = signals.filter((s) => s.royston.hasDailyGreenDotToday).length;
  const greenDot5DCount = signals.filter((s) => s.royston.hasRecentGreenDot5D).length;

  // Overlay real-time WebSocket quotes onto top NSE benchmark stats and open paper positions
  const liveBenchmarks = useMemo(() => {
    if (!marketData) return null;
    const niftyTick = liveQuotes['NIFTY'];
    const bankTick = liveQuotes['BANKNIFTY'];
    const vixTick = liveQuotes['INDIAVIX'];

    let advances = 0;
    let declines = 0;
    for (const meta of NSE_FO_UNIVERSE) {
      if (meta.sector === 'Index') continue;
      const tick = liveQuotes[meta.symbol];
      if (tick) {
        if (tick.change >= 0) advances++;
        else declines++;
        continue;
      }
      const bars = marketData.instruments[meta.symbol];
      if (!bars || bars.length < 2) continue;
      if (bars[bars.length - 1].close >= bars[bars.length - 2].close) advances++;
      else declines++;
    }

    return {
      niftyPrice: niftyTick?.price ?? marketData.niftyPrice,
      niftyChangePct: niftyTick?.changePct ?? marketData.niftyChangePct,
      bankNiftyPrice: bankTick?.price ?? marketData.bankNiftyPrice,
      bankNiftyChangePct: bankTick?.changePct ?? marketData.bankNiftyChangePct,
      indiaVix: vixTick?.price ?? marketData.indiaVix,
      advances,
      declines,
    };
  }, [marketData, liveQuotes]);

  const liveOpenPositions = useMemo(() => {
    if (openPositions.length === 0) return openPositions;
    const signalMap = new Map(signals.map((s) => [s.symbol, s]));
    return openPositions.map((pos) => {
      const tick = liveQuotes[pos.symbol];
      const baseSig = signalMap.get(pos.symbol);
      if (!tick) return pos;

      let currentPrice = pos.currentPrice;
      if (pos.instrumentType === 'OPTION' && baseSig && baseSig.ltp > 0) {
        const spotDelta = tick.price - baseSig.ltp;
        const delta = Math.abs(baseSig.optionIdea.delta || 0.52);
        const signedMove = pos.direction === 'LONG' ? spotDelta * delta : -spotDelta * delta;
        currentPrice = Number(Math.max(0.5, baseSig.optionIdea.estimatedPremium + signedMove).toFixed(2));
      } else {
        currentPrice = tick.price;
      }

      const pnlPerUnit =
        pos.instrumentType === 'OPTION'
          ? currentPrice - pos.entryPrice
          : pos.direction === 'LONG'
            ? currentPrice - pos.entryPrice
            : pos.entryPrice - currentPrice;

      return {
        ...pos,
        currentPrice,
        unrealizedPnl: Number((pnlPerUnit * pos.quantity).toFixed(2)),
      };
    });
  }, [openPositions, liveQuotes, signals]);

  const displayUpdateTime = useMemo(() => {
    if (lastTickMs !== null) {
      return `${formatIstTimeMs(lastTickMs)} IST`;
    }
    if (marketData?.asOf) {
      return `${formatIstTimeMs(new Date(marketData.asOf).getTime())} IST`;
    }
    return null;
  }, [lastTickMs, marketData?.asOf]);

  return (
    <div className="min-h-screen bg-[#0B111A] text-[#E2E8F0] flex">
      {/* Desktop Sidebar (supports Fold Menu to compact icon rail) */}
      <aside
        className={`hidden lg:flex lg:flex-col shrink-0 bg-[#0F172A] border-r border-[#1E293B] sticky top-0 h-screen transition-[width] duration-200 ${
          sidebarFolded ? 'w-[68px]' : 'w-60'
        }`}
      >
        <div
          className={`h-16 border-b border-[#1E293B] flex items-center ${
            sidebarFolded ? 'justify-center px-2' : 'justify-between px-3 gap-2'
          }`}
        >
          {!sidebarFolded && (
            <img
              src={APP_LOGO_URL}
              alt="Market AI Trading Intelligence"
              referrerPolicy="no-referrer"
              className="w-full max-w-[172px] h-auto object-contain"
            />
          )}
          <button
            type="button"
            onClick={() => setSidebarFolded((f) => !f)}
            aria-label={sidebarFolded ? 'Expand sidebar menu' : 'Fold sidebar menu'}
            title={sidebarFolded ? 'Expand menu' : 'Fold menu'}
            className="p-1.5 text-[#94A3B8] hover:text-white hover:bg-[#1E293B] rounded-md shrink-0 transition-colors"
          >
            {sidebarFolded ? (
              <PanelLeftOpen className="w-4 h-4" />
            ) : (
              <PanelLeftClose className="w-4 h-4" />
            )}
          </button>
        </div>

        <nav aria-label="Primary sections" className={`flex-1 ${sidebarFolded ? 'p-2' : 'p-3'} space-y-1`}>
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                title={sidebarFolded ? item.label : undefined}
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center ${
                  sidebarFolded ? 'justify-center px-2 py-2.5' : 'justify-between gap-2 px-3 py-2.5'
                } text-left rounded-md transition-colors ${
                  active
                    ? 'bg-[#2563EB] text-white'
                    : 'text-[#94A3B8] hover:text-white hover:bg-[#1E293B]/60'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  {item.icon}
                  {!sidebarFolded && (
                    <span className="min-w-0">
                      <span className="block text-sm font-medium leading-tight truncate">
                        {item.label}
                      </span>
                      <span
                        className={`block text-[10px] leading-tight mt-0.5 truncate ${
                          active ? 'text-white/75' : 'text-[#64748B]'
                        }`}
                      >
                        {item.subtitle}
                      </span>
                    </span>
                  )}
                </span>
                {!sidebarFolded && item.meta !== undefined && (
                  <span
                    className={`text-[11px] font-mono tabular-nums shrink-0 ${
                      active ? 'text-white/90' : 'text-[#64748B]'
                    }`}
                  >
                    {item.meta}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Global Execution Mode Switch (Stock vs Auto-Strike Option) */}
        {!sidebarFolded ? (
          <div className="px-3 pb-3">
            <div className="p-3 bg-[#0B111A] border border-[#1E293B] rounded-lg space-y-2">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-medium text-[#94A3B8]">Setup Trade Mode</span>
                <span className="font-mono text-[#38BDF8]">
                  {tradeMode === 'OPTION' ? 'Auto-Strike' : 'Cash EQ'}
                </span>
              </div>
              <div
                role="group"
                aria-label="Global trade mode"
                className="grid grid-cols-2 gap-1 p-1 bg-[#111827] border border-[#1E293B] rounded-md"
              >
                <button
                  type="button"
                  onClick={() => setTradeMode('STOCK')}
                  className={`py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                    tradeMode === 'STOCK'
                      ? 'bg-[#2563EB] text-white'
                      : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  Stock
                </button>
                <button
                  type="button"
                  onClick={() => setTradeMode('OPTION')}
                  className={`py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                    tradeMode === 'OPTION'
                      ? 'bg-[#089981] text-white'
                      : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  Option
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="px-2 pb-2">
            <button
              type="button"
              onClick={() => setTradeMode((m) => (m === 'OPTION' ? 'STOCK' : 'OPTION'))}
              title={`Trade mode: ${tradeMode} (click to switch)`}
              className={`w-full py-1.5 text-[10px] font-mono font-semibold rounded border transition-colors ${
                tradeMode === 'OPTION'
                  ? 'bg-[#089981]/20 border-[#089981]/60 text-[#34D399]'
                  : 'bg-[#2563EB]/20 border-[#2563EB]/60 text-[#93C5FD]'
              }`}
            >
              {tradeMode === 'OPTION' ? 'OPT' : 'EQ'}
            </button>
          </div>
        )}

        {/* Account Identity + Sign Out & Quiet Feed Metadata */}
        <div className={`${sidebarFolded ? 'p-2' : 'p-3.5'} border-t border-[#1E293B] space-y-2.5`}>
          {user && (
            <div
              className={`flex items-center ${
                sidebarFolded ? 'justify-center' : 'justify-between gap-2'
              }`}
            >
              {!sidebarFolded && (
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-white truncate">
                    {user.role === 'admin' ? 'Admin' : user.id.split('@')[0]}
                  </div>
                  <div className="text-[10px] font-mono text-[#64748B] truncate">
                    {user.role === 'admin' ? 'Admin Workspace' : user.id}
                  </div>
                </div>
              )}
              <button
                type="button"
                onClick={logout}
                title="Sign out"
                aria-label="Sign out"
                className={`inline-flex items-center gap-1.5 rounded-md border border-[#1E293B] bg-[#0B111A] hover:border-[#38BDF8] text-[#CBD5E1] hover:text-white transition-colors shrink-0 ${
                  sidebarFolded ? 'p-2' : 'px-2.5 py-1.5 text-[11px] font-medium'
                }`}
              >
                <LogOut className="w-3.5 h-3.5" />
                {!sidebarFolded && <span>Sign out</span>}
              </button>
            </div>
          )}

          {!sidebarFolded && (
            <div className="text-[11px] text-[#64748B] font-mono tabular-nums space-y-0.5 pt-1 border-t border-[#1E293B]/70">
              <div className="text-[#94A3B8]">
                {brokerStatus?.connected
                  ? brokerStatus.broker === 'UPSTOX'
                    ? 'Upstox Live'
                    : brokerStatus.broker === 'ANGEL_ONE'
                      ? 'Angel One Live'
                      : brokerStatus.broker === 'DHAN'
                        ? 'DhanHQ Live'
                        : 'Fyers 1s Live'
                  : isLiveMarketSource(marketData?.source)
                    ? 'Live NSE Feed'
                    : 'NSE Cached Feed'}{' '}
                · {NSE_FO_UNIVERSE.length + dynamicMetasList.length} Active
                {linkedNseUniverse
                  ? ` / ${linkedNseUniverse.totalCount.toLocaleString('en-IN')} NSE`
                  : ''}
              </div>
              {displayUpdateTime && <div>Updated {displayUpdateTime}</div>}
            </div>
          )}
        </div>
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/65"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative z-10 w-64 max-w-[80vw] bg-[#0F172A] border-r border-[#1E293B] flex flex-col">
            <div className="h-16 px-3 flex items-center justify-between border-b border-[#1E293B]">
              <img
                src={APP_LOGO_URL}
                alt="Market AI Trading Intelligence"
                referrerPolicy="no-referrer"
                className="w-full max-w-[180px] h-auto object-contain"
              />
              <button
                type="button"
                aria-label="Close navigation menu"
                onClick={() => setMobileNavOpen(false)}
                className="p-1.5 text-[#94A3B8] hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav aria-label="Mobile sections" className="p-3 space-y-1">
              {navItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveTab(item.id);
                    setMobileNavOpen(false);
                  }}
                  className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-md transition-colors ${
                    activeTab === item.id
                      ? 'bg-[#2563EB] text-white'
                      : 'text-[#94A3B8] hover:text-white hover:bg-[#1E293B]'
                  }`}
                >
                  {item.icon}
                  <span>{item.label}</span>
                </button>
              ))}
            </nav>
            <div className="px-3 mt-auto pb-4 space-y-3">
              <div className="p-2.5 bg-[#0B111A] border border-[#1E293B] rounded-md space-y-1.5">
                <span className="text-[11px] text-[#94A3B8] block">Setup Trade Mode</span>
                <div className="grid grid-cols-2 gap-1">
                  <button
                    type="button"
                    onClick={() => setTradeMode('STOCK')}
                    className={`py-1.5 text-xs font-medium rounded ${
                      tradeMode === 'STOCK' ? 'bg-[#2563EB] text-white' : 'text-[#94A3B8]'
                    }`}
                  >
                    Stock
                  </button>
                  <button
                    type="button"
                    onClick={() => setTradeMode('OPTION')}
                    className={`py-1.5 text-xs font-medium rounded ${
                      tradeMode === 'OPTION' ? 'bg-[#089981] text-white' : 'text-[#94A3B8]'
                    }`}
                  >
                    Option
                  </button>
                </div>
              </div>
              <PWAInstallButton className="w-full justify-center" />
              {user && (
                <button
                  type="button"
                  onClick={() => {
                    setMobileNavOpen(false);
                    logout();
                  }}
                  className="w-full py-2 px-3 rounded-md border border-[#1E293B] bg-[#0B111A] hover:border-[#38BDF8] text-xs font-medium text-[#E2E8F0] flex items-center justify-center gap-2"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Sign out ({user.role === 'admin' ? 'Admin' : user.id.split('@')[0]})</span>
                </button>
              )}
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Clean Single-Row Top Bar with Global Stock & Option Search */}
        <header className="h-14 px-4 sm:px-6 bg-[#0F172A]/95 border-b border-[#1E293B] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0 shrink-0">
            <button
              type="button"
              aria-label="Open navigation menu"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-1.5 text-[#94A3B8] hover:text-white rounded-md"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm truncate">
              <span className="text-[#64748B] hidden xl:inline">NSE F&amp;O</span>
              <span className="text-[#334155] hidden xl:inline" aria-hidden="true">
                /
              </span>
              <h1 className="font-semibold text-white truncate">{activeNavLabel}</h1>
            </div>
          </div>

          {/* Global Command Palette & Stock/Option Instant Search (Ctrl+K) */}
          <div className="relative flex-1 max-w-md hidden sm:block">
            <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <label htmlFor="top-stock-option-search" className="sr-only">
              Jump to workspace, NSE stock, or option contract
            </label>
            <input
              ref={topSearchInputRef}
              id="top-stock-option-search"
              type="text"
              value={topSearchQuery}
              onFocus={() => setTopSearchOpen(true)}
              onBlur={() => window.setTimeout(() => setTopSearchOpen(false), 180)}
              onChange={(e) => {
                setTopSearchQuery(e.target.value);
                setTopSearchOpen(true);
              }}
              placeholder={`Search all ${fullNseUniverse ? fullNseUniverse.totalCount.toLocaleString('en-IN') : '2,700+'} NSE stocks, ETFs, CE/PE strikes...`}
              className="w-full h-9 pl-8 pr-14 text-xs text-white bg-[#0B111A] border border-[#1E293B] focus:border-[#38BDF8] focus:outline-none rounded-md"
            />
            {topSearchQuery ? (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setTopSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-white"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            ) : (
              <kbd className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] font-mono text-[#64748B] border border-[#1E293B] bg-[#111827] px-1.5 py-0.5 rounded">
                Ctrl K
              </kbd>
            )}

            {topSearchOpen && (
              <div
                role="listbox"
                aria-label="Matching workspaces, stocks, and options"
                className="absolute z-50 left-0 right-0 mt-1.5 bg-[#0F172A] border border-[#334155] rounded-lg shadow-2xl max-h-96 overflow-y-auto divide-y divide-[#1E293B]"
              >
                {workspaceShortcuts.length > 0 && (
                  <div className="py-1">
                    <div className="px-3.5 py-1 text-[10px] font-mono uppercase tracking-wider text-[#64748B]">
                      Quick Workspaces
                    </div>
                    {workspaceShortcuts.map((ws) => (
                      <button
                        key={ws.id}
                        type="button"
                        role="option"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          ws.run();
                          setTopSearchQuery('');
                          setTopSearchOpen(false);
                        }}
                        className="w-full px-3.5 py-2 text-left hover:bg-[#1E293B]/80 flex items-center justify-between gap-2 transition-colors"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-white truncate">{ws.label}</div>
                          <div className="text-[11px] text-[#94A3B8] truncate">{ws.subtitle}</div>
                        </div>
                        <span className="text-[10px] font-mono text-[#38BDF8] shrink-0">JUMP</span>
                      </button>
                    ))}
                  </div>
                )}

                {topSearchResults.length === 0 &&
                topUniverseSearchResults.length === 0 &&
                workspaceShortcuts.length === 0 ? (
                  <div className="p-3 text-xs text-[#94A3B8]">
                    No matching workspace, NSE stock, ETF, or option contract found.
                  </div>
                ) : (
                  <>
                    {topSearchResults.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        role="option"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          setSelectedSymbol(item.symbol);
                          if (item.kind === 'OPTION') {
                            setTradeMode('OPTION');
                          }
                          setActiveTab('desk');
                          setDeskSubTab('chart');
                          setTopSearchQuery('');
                          setTopSearchOpen(false);
                        }}
                        className="w-full px-3.5 py-2.5 text-left hover:bg-[#1E293B]/80 flex items-center justify-between gap-3 transition-colors"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span
                              className={`text-[10px] font-mono font-semibold ${
                                item.kind === 'OPTION' ? 'text-[#38BDF8]' : 'text-[#93C5FD]'
                              }`}
                            >
                              {item.kind}
                            </span>
                            <span className="text-xs font-semibold text-white truncate">
                              {item.title}
                            </span>
                            {item.action && (
                              <span
                                className={`text-[10px] font-mono font-semibold ${
                                  item.action === 'BUY'
                                    ? 'text-[#089981]'
                                    : item.action === 'SELL'
                                      ? 'text-[#F23645]'
                                      : 'text-[#F59E0B]'
                                }`}
                              >
                                {item.action}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-[#94A3B8] truncate mt-0.5">
                            {item.subtitle}
                          </div>
                        </div>
                        <div className="text-right font-mono tabular-nums shrink-0">
                          <div className="text-xs text-white">
                            ₹{item.price.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                          </div>
                          <div
                            className={`text-[11px] ${
                              item.changePct >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                            }`}
                          >
                            {item.changePct >= 0 ? '+' : ''}
                            {item.changePct.toFixed(2)}%
                          </div>
                        </div>
                      </button>
                    ))}

                    {topUniverseSearchResults.length > 0 && (
                      <div className="py-1">
                        <div className="px-3.5 py-1 text-[10px] font-mono uppercase tracking-wider text-[#38BDF8]">
                          All NSE Listed Directory (Load Live On Demand)
                        </div>
                        {topUniverseSearchResults.map((sec) => (
                          <button
                            key={`univ-${sec.symbol}`}
                            type="button"
                            role="option"
                            onMouseDown={(e) => {
                              e.preventDefault();
                              void openAnyNseSecurity(sec, 'chart');
                              setTopSearchQuery('');
                              setTopSearchOpen(false);
                            }}
                            className="w-full px-3.5 py-2 text-left hover:bg-[#1E293B]/80 flex items-center justify-between gap-3 transition-colors"
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="text-[10px] font-mono font-semibold text-[#22C55E]">
                                  NSE {sec.series}
                                </span>
                                <span className="text-xs font-semibold text-white truncate">
                                  {sec.symbol}
                                </span>
                              </div>
                              <div className="text-[11px] text-[#94A3B8] truncate mt-0.5">
                                {sec.name} · {sec.industry}
                              </div>
                            </div>
                            <div className="text-right font-mono tabular-nums shrink-0">
                              <div className="text-xs text-white">
                                {sec.ltp !== null
                                  ? `₹${sec.ltp.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`
                                  : 'Load Live'}
                              </div>
                              {sec.changePct !== null && (
                                <div
                                  className={`text-[11px] ${
                                    sec.changePct >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                                  }`}
                                >
                                  {sec.changePct >= 0 ? '+' : ''}
                                  {sec.changePct.toFixed(2)}%
                                </div>
                              )}
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <BrokerConnectControl
              userId={user?.id ?? 'trader'}
              onStatusChange={setBrokerStatus}
              onConnectedRefresh={() => {
                setBrokerSyncVersion((v) => v + 1);
                void loadMarketData(true);
                void loadFullNseUniverse(true);
                void loadRrgSectors(true);
                const customSyms = Object.keys(dynamicInstrumentsRef.current).slice(0, 25);
                if (customSyms.length > 0) {
                  void apiFetch(apiUrl('/api/market/candles-batch'), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ symbols: customSyms, interval: '1d' }),
                  })
                    .then((res) => (res.ok ? res.json() : null))
                    .then((payload) => {
                      if (!Array.isArray(payload?.items)) return;
                      const updates: Array<{ symbol: string; candles: OhlcBar[]; meta: InstrumentMeta }> = [];
                      for (const item of payload.items) {
                        if (!item?.symbol || !Array.isArray(item.candles) || item.candles.length < 30) continue;
                        const existingMeta = dynamicMetaMap[item.symbol];
                        updates.push({
                          symbol: item.symbol,
                          candles: item.candles,
                          meta: existingMeta ?? {
                            symbol: item.symbol,
                            yahooSymbol: item.meta?.yahooSymbol ?? `${item.symbol}.NS`,
                            name: item.meta?.name ?? item.symbol,
                            sector: item.meta?.sector ?? 'Index',
                            lotSize: item.meta?.lotSize ?? 1,
                            strikeStep: item.meta?.strikeStep ?? 10,
                            weightInPortfolio: 5,
                            basePrice: item.candles[item.candles.length - 1].close,
                          },
                        });
                      }
                      if (updates.length > 0) registerLoadedCandlesIntoWorkspace(updates);
                    })
                    .catch(() => {
                      // Ignore background re-hydration error
                    });
                }
              }}
            />
            <PWAInstallButton />
            <button
              type="button"
              onClick={() => setStreamPaused((p) => !p)}
              aria-pressed={!streamPaused}
              className="h-9 px-3 text-xs font-medium text-[#E2E8F0] bg-[#111827] border border-[#1E293B] hover:border-[#334155] rounded-md transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              {streamPaused ? (
                <>
                  <Play className="w-3.5 h-3.5 text-[#22C55E]" />
                  <span className="hidden md:inline">Resume</span>
                </>
              ) : (
                <>
                  <Pause className="w-3.5 h-3.5 text-[#38BDF8]" />
                  <span className="hidden md:inline">Pause</span>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                void loadMarketData(true);
                void loadFullNseUniverse(true);
                void loadRrgSectors(true);
              }}
              disabled={refreshing}
              className="h-9 px-3 text-xs font-medium text-[#E2E8F0] bg-[#111827] border border-[#1E293B] hover:border-[#334155] rounded-md transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span className="hidden md:inline">{refreshing ? 'Syncing...' : 'Refresh NSE'}</span>
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              className="h-9 px-3 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-md transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Export CSV</span>
            </button>
          </div>
        </header>

        {/* Compact Single-Row Live NSE Market Ticker Bar (High Information Density, Zero Bloat) */}
        {marketData && liveBenchmarks && (
          <section
            aria-label="NSE Benchmark Summary"
            className="px-4 sm:px-6 py-2 bg-[#0B111A] border-b border-[#1E293B] overflow-x-auto shrink-0"
          >
            <div className="max-w-[1600px] mx-auto flex items-center gap-3.5 text-xs font-mono tabular-nums whitespace-nowrap">
              <div className="flex items-center gap-2">
                <span className="font-sans text-[11px] text-[#94A3B8]">NIFTY 50</span>
                <span className="font-semibold text-white">
                  {liveBenchmarks.niftyPrice.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                </span>
                <span
                  className={
                    liveBenchmarks.niftyChangePct >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                  }
                >
                  {liveBenchmarks.niftyChangePct >= 0 ? '+' : ''}
                  {liveBenchmarks.niftyChangePct.toFixed(2)}%
                </span>
              </div>

              <span className="text-[#1E293B]" aria-hidden="true">|</span>

              <div className="flex items-center gap-2">
                <span className="font-sans text-[11px] text-[#94A3B8]">BANK NIFTY</span>
                <span className="font-semibold text-white">
                  {liveBenchmarks.bankNiftyPrice.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                </span>
                <span
                  className={
                    liveBenchmarks.bankNiftyChangePct >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                  }
                >
                  {liveBenchmarks.bankNiftyChangePct >= 0 ? '+' : ''}
                  {liveBenchmarks.bankNiftyChangePct.toFixed(2)}%
                </span>
              </div>

              <span className="text-[#1E293B]" aria-hidden="true">|</span>

              <div className="flex items-center gap-2">
                <span className="font-sans text-[11px] text-[#94A3B8]">INDIA VIX</span>
                <span className="font-semibold text-white">
                  {liveBenchmarks.indiaVix.toFixed(2)}
                </span>
              </div>

              <span className="text-[#1E293B]" aria-hidden="true">|</span>

              <div className="flex items-center gap-1.5">
                <span className="font-sans text-[11px] text-[#94A3B8]">BREADTH</span>
                <span className="text-[#22C55E]">{liveBenchmarks.advances}↑</span>
                <span className="text-[#475569]">/</span>
                <span className="text-[#EF4444]">{liveBenchmarks.declines}↓</span>
              </div>

              <span className="text-[#1E293B]" aria-hidden="true">|</span>

              <div className="flex items-center gap-1.5">
                <span className="font-sans text-[11px] text-[#94A3B8]">GREEN DOTS</span>
                <span className="text-[#089981] font-semibold">{greenDotTodayCount} 1D</span>
                <span className="text-[#475569]">·</span>
                <span className="text-[#CBD5E1]">{greenDot5DCount} 5D</span>
              </div>

              <span className="text-[#1E293B]" aria-hidden="true">|</span>

              <div className="flex items-center gap-1.5">
                <span className="font-sans text-[11px] text-[#94A3B8]">NEWS</span>
                <span
                  className={
                    !newsData?.nifty
                      ? 'text-[#94A3B8]'
                      : newsData.nifty.verdict === 'POSITIVE'
                        ? 'text-[#22C55E]'
                        : newsData.nifty.verdict === 'NEGATIVE'
                          ? 'text-[#EF4444]'
                          : 'text-[#F59E0B]'
                  }
                >
                  {loadingNews && !newsData
                    ? 'Syncing...'
                    : newsData?.nifty
                      ? `${newsData.nifty.verdict} (${newsData.nifty.score >= 0 ? '+' : ''}${newsData.nifty.score})`
                      : 'NEUTRAL'}
                </span>
              </div>

              {fullNseUniverse && (
                <>
                  <span className="text-[#1E293B]" aria-hidden="true">|</span>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTab('desk');
                      setDeskSubTab('universe');
                    }}
                    className="flex items-center gap-1.5 hover:underline"
                  >
                    <span className="font-sans text-[11px] text-[#94A3B8]">NSE DIRECTORY</span>
                    <span className="text-[#38BDF8] font-semibold">
                      {fullNseUniverse.totalCount.toLocaleString('en-IN')} Stocks &amp; ETFs
                    </span>
                    {fullNseUniverse.bhavcopyDate && (
                      <span className="text-[#64748B]">({fullNseUniverse.bhavcopyDate})</span>
                    )}
                  </button>
                </>
              )}
            </div>
          </section>
        )}

        {/* Main Workspace Viewport */}
        <main className="flex-1 p-4 sm:p-5 pb-24 lg:pb-6 space-y-5 max-w-[1600px] w-full mx-auto">
          {brokerStatus?.connected &&
            brokerStatus.lastBrokerError &&
            (brokerStatus.lastBrokerErrorAt ?? 1) > dismissedBrokerErrAt && (
              <div
                role="alert"
                className="p-3.5 bg-[#F59E0B]/15 border border-[#F59E0B]/50 rounded-lg flex items-center justify-between gap-4 text-xs sm:text-sm text-[#FDE68A]"
              >
                <span>
                  Broker Live Feed Alert ({brokerStatus.broker ?? 'Broker'}): {brokerStatus.lastBrokerError} Open Broker Setup to refresh your daily token.
                </span>
                <button
                  type="button"
                  aria-label="Dismiss broker alert"
                  onClick={() => setDismissedBrokerErrAt(brokerStatus.lastBrokerErrorAt ?? Date.now())}
                  className="p-1.5 text-[#FDE68A] hover:text-white rounded-md shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

          {errorMsg && (
            <div
              role="alert"
              className="p-4 bg-[#7F1D1D]/30 border border-[#DC2626]/50 rounded-lg flex items-center justify-between gap-4 text-sm text-[#FCA5A5]"
            >
              <span>{errorMsg}</span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => loadMarketData(true)}
                  className="px-3 py-1.5 text-xs font-medium bg-[#DC2626] text-white rounded-md whitespace-nowrap"
                >
                  Retry Feed
                </button>
                <button
                  type="button"
                  aria-label="Dismiss error alert"
                  onClick={() => setErrorMsg(null)}
                  className="p-1.5 text-[#FCA5A5] hover:text-white rounded-md"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* Loading Skeleton */}
          {loading && !marketData ? (
            <div className="space-y-4">
              <div className="h-[420px] bg-[#111827] border border-[#1E293B] rounded-lg animate-pulse" />
              <div className="h-64 bg-[#111827] border border-[#1E293B] rounded-lg animate-pulse" />
            </div>
          ) : (
            <>
              {/* ==================== WORKSPACE 1: MARKET DESK (PULSE + CHART & SIGNALS + ALPHA 18-STEP SCANNER) ==================== */}
              {activeTab === 'desk' && activeSignal && (
                <div className="space-y-5">
                  <section
                    aria-label="Market Desk Workspace Controls"
                    className="bg-[#111827] border border-[#1E293B] rounded-lg px-4 py-2.5 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div
                      role="tablist"
                      aria-label="Market Desk views"
                      className="flex flex-wrap items-center gap-1 p-1 bg-[#0B111A] border border-[#1E293B] rounded-md"
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={deskSubTab === 'pulse'}
                        onClick={() => setDeskSubTab('pulse')}
                        className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                          deskSubTab === 'pulse'
                            ? 'bg-[#2563EB] text-white'
                            : 'text-[#94A3B8] hover:text-white'
                        }`}
                      >
                        Market Pulse{marketPulse ? ` (${marketPulse.moodScore})` : ''}
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={deskSubTab === 'chart'}
                        onClick={() => setDeskSubTab('chart')}
                        className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                          deskSubTab === 'chart'
                            ? 'bg-[#2563EB] text-white'
                            : 'text-[#94A3B8] hover:text-white'
                        }`}
                      >
                        Chart &amp; Live Signals
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={deskSubTab === 'alpha'}
                        onClick={() => setDeskSubTab('alpha')}
                        className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                          deskSubTab === 'alpha'
                            ? 'bg-[#089981] text-white'
                            : 'text-[#94A3B8] hover:text-white'
                        }`}
                      >
                        Alpha 18-Step Scanner ({alphaScanOutput.recommendations.length} Trades · {alphaScanOutput.watchlistStocks.length} Watch)
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={deskSubTab === 'universe'}
                        onClick={() => setDeskSubTab('universe')}
                        className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                          deskSubTab === 'universe'
                            ? 'bg-[#2563EB] text-white'
                            : 'text-[#94A3B8] hover:text-white'
                        }`}
                      >
                        All NSE ({fullNseUniverse ? fullNseUniverse.totalCount.toLocaleString('en-IN') : '2,700+'})
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <label htmlFor="signals-active-strategy" className="text-[11px] font-medium text-[#94A3B8]">
                        Active Strategy
                      </label>
                      <select
                        id="signals-active-strategy"
                        value={activeSignalStrategyId ?? ''}
                        onChange={(e) => setActiveSignalStrategyId(e.target.value || null)}
                        className={`h-8 px-2.5 text-xs rounded-md border focus:outline-none max-w-[260px] ${
                          activeSignalStrategyId
                            ? 'bg-[#1D4ED8]/20 border-[#38BDF8] text-[#38BDF8] font-medium'
                            : 'bg-[#0B111A] border-[#1E293B] text-white'
                        }`}
                      >
                        <option value="">Default Quant 5-Pillar</option>
                        {alphaPresetsAsStrategies.map((st) => (
                          <option key={st.id} value={st.id}>
                            {st.name}
                          </option>
                        ))}
                        {savedStrategies.map((st) => (
                          <option key={st.id} value={st.id}>
                            Studio: {st.name}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => {
                          setStrategySubTab(
                            activeSignalStrategyId?.startsWith(ALPHA_PRESET_STRATEGY_PREFIX)
                              ? 'alpha_rules'
                              : 'gemini_studio'
                          );
                          setActiveTab('strategies');
                        }}
                        className="h-8 px-2.5 text-xs font-medium text-[#CBD5E1] bg-[#0B111A] border border-[#1E293B] hover:border-[#38BDF8]/60 hover:text-white rounded-md transition-colors whitespace-nowrap shrink-0"
                      >
                        Edit Rules
                      </button>
                    </div>
                  </section>

                  {deskSubTab === 'pulse' && marketPulse ? (
                    <MarketPulseView
                      pulse={marketPulse}
                      onInspectSymbol={inspectAnySymbol}
                      onOpenSectorRotation={() => setActiveTab('rotation')}
                      onOpenAlphaScanner={() => setDeskSubTab('alpha')}
                      onOpenAllNseDirectory={() => setDeskSubTab('universe')}
                    />
                  ) : deskSubTab === 'universe' ? (
                    <NseUniverseScreenerView
                      universe={linkedNseUniverse}
                      loading={loadingFullUniverse}
                      loadingSymbol={loadingDynamicSymbol}
                      batchLoading={batchLoadingNse}
                      loadedSymbols={loadedSymbolsSet}
                      liveQuotes={liveQuotes}
                      brokerStatus={brokerStatus}
                      syncingQuotes={syncingUniverseQuotes}
                      streamPaused={streamPaused}
                      lastTickMs={lastTickMs}
                      onToggleStreamPaused={() => setStreamPaused((p) => !p)}
                      signals={signals}
                      onRefreshUniverse={() => {
                        void loadFullNseUniverse(true);
                        if (universeWatchSymbolsRef.current.length > 0) {
                          void syncVisibleUniverseQuotes(universeWatchSymbolsRef.current, true);
                        }
                      }}
                      onBatchLoadSecurities={(secs) => void batchLoadNseSecurities(secs)}
                      onVisibleSymbolsChange={handleVisibleUniverseSymbolsChange}
                      onOpenSecurity={(sec, destination) => void openAnyNseSecurity(sec, destination)}
                    />
                  ) : deskSubTab === 'chart' ? (
                    <>
                      <TechnicalChartPanel
                        signal={activeSignal}
                        liveQuote={liveQuotes[activeSignal.symbol]}
                        tradeMode={tradeMode}
                        timeframe={chartTimeframe}
                        onTimeframeChange={setChartTimeframe}
                        customCandles={chartCustomCandles}
                        loadingTimeframe={loadingChartTf}
                        newsData={newsData}
                        loadingNews={loadingNews}
                        onSendToRisk={(sig) => {
                          setSelectedSymbol(sig.symbol);
                          setPortfolioSubTab('risk_positions');
                          setActiveTab('portfolio');
                        }}
                        onRunBacktestForSymbol={(sym) => {
                          setSelectedSymbol(sym);
                          setBacktestInitialMode('SINGLE_STOCK');
                          setActiveTab('backtest');
                        }}
                      />
                      <SignalsTableView
                        signals={signals}
                        liveQuotes={liveQuotes}
                        fullUniverse={linkedNseUniverse}
                        loadingSymbol={loadingDynamicSymbol}
                        selectedSymbol={activeSignal.symbol}
                        tradeMode={tradeMode}
                        onSelectSymbol={(sym) => setSelectedSymbol(sym)}
                        onLoadNseSecurity={(sec) => void openAnyNseSecurity(sec, 'chart')}
                      />
                    </>
                  ) : (
                    <AlphaScannerView
                      scanOutput={alphaScanOutput}
                      config={alphaConfig}
                      isActiveSignalsStrategy={
                        activeSignalStrategyId === ALPHA_SCANNER_STRATEGY_ID ||
                        activeSignalStrategyId === `${ALPHA_PRESET_STRATEGY_PREFIX}${alphaConfig.id}`
                      }
                      lastUpdateDisplay={displayUpdateTime}
                      openPositionsCount={liveOpenPositions.length}
                      fullUniverse={linkedNseUniverse}
                      loadedSymbols={loadedSymbolsSet}
                      liveQuotes={liveQuotes}
                      loadingSymbol={loadingDynamicSymbol}
                      onAddNseStockToScanner={(sec) => void openAnyNseSecurity(sec, 'stay')}
                      onActivateAsSignalsStrategy={() => {
                        setActiveSignalStrategyId(`${ALPHA_PRESET_STRATEGY_PREFIX}${alphaConfig.id}`);
                        setDeskSubTab('chart');
                      }}
                      onRunInBacktestLab={() => {
                        handleSaveAlphaPreset(alphaConfig);
                        setBacktestStrategyId(`${ALPHA_PRESET_STRATEGY_PREFIX}${alphaConfig.id}`);
                        setBacktestInitialMode('SINGLE_STOCK');
                        setActiveTab('backtest');
                      }}
                      onOpenStrategyConfig={() => {
                        setStrategySubTab('alpha_rules');
                        setActiveTab('strategies');
                      }}
                      onOpenPortfolioPositions={() => {
                        setPortfolioSubTab('risk_positions');
                        setActiveTab('portfolio');
                      }}
                      onInspectSymbolOnChart={inspectAnySymbol}
                      onTrackPaperRecommendation={handleTrackAlphaRecommendation}
                    />
                  )}
                </div>
              )}

              {/* ==================== WORKSPACE 2: SECTOR & HEATMAP (STOCKMOJO RRG + TRAJECTORY + HEATMAP) ==================== */}
              {activeTab === 'rotation' && (
                <HeatmapRotationView
                  signals={signals}
                  sectors={sectorMetrics}
                  alphaSectorRankings={alphaScanOutput.sectorRankings}
                  instruments={marketData?.instruments ?? {}}
                  sectorBenchmarks={marketData?.sectorBenchmarks ?? {}}
                  rrgPayload={rrgSectorsPayload}
                  loadingRrg={loadingRrgSectors}
                  onRefreshRrg={() => void loadRrgSectors(true)}
                  fullUniverse={linkedNseUniverse}
                  onInspectSymbol={inspectAnySymbol}
                  onOpenSecurity={(sec) => void openAnyNseSecurity(sec, 'chart')}
                />
              )}

              {/* ==================== WORKSPACE 3: STRATEGY BUILDER (ALPHA P1–P9 + GEMINI STUDIO) ==================== */}
              {activeTab === 'strategies' && (
                <div className="space-y-5">
                  <section
                    aria-label="Strategy Builder Hub"
                    className="bg-[#111827] border border-[#1E293B] rounded-lg px-4 py-2.5 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div
                      role="tablist"
                      aria-label="Strategy Builder engines"
                      className="flex items-center gap-1 p-1 bg-[#0B111A] border border-[#1E293B] rounded-md"
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={strategySubTab === 'alpha_rules'}
                        onClick={() => setStrategySubTab('alpha_rules')}
                        className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                          strategySubTab === 'alpha_rules'
                            ? 'bg-[#2563EB] text-white'
                            : 'text-[#94A3B8] hover:text-white'
                        }`}
                      >
                        Alpha 18-Step Rules ({alphaPresets.length} Presets)
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={strategySubTab === 'gemini_studio'}
                        onClick={() => setStrategySubTab('gemini_studio')}
                        className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                          strategySubTab === 'gemini_studio'
                            ? 'bg-[#089981] text-white'
                            : 'text-[#94A3B8] hover:text-white'
                        }`}
                      >
                        Gemini Coach &amp; Custom Rules ({savedStrategies.length} Saved)
                      </button>
                    </div>
                    <span className="text-xs text-[#94A3B8]">
                      Every saved strategy here is instantly available on Market Desk and in all 3 Backtest Lab sections
                    </span>
                  </section>

                  {strategySubTab === 'alpha_rules' ? (
                    <AlphaStrategyConfigPanel
                      config={alphaConfig}
                      presets={alphaPresets}
                      onChangeConfig={setAlphaConfig}
                      onSelectPreset={handleSelectAlphaPreset}
                      onSavePreset={handleSaveAlphaPreset}
                      onDuplicatePreset={handleDuplicateAlphaPreset}
                      onResetDefaults={handleResetAlphaDefaults}
                      onTestInBacktestLab={(cfg) => {
                        setBacktestStrategyId(`${ALPHA_PRESET_STRATEGY_PREFIX}${cfg.id}`);
                        setBacktestInitialMode('SINGLE_STOCK');
                        setActiveTab('backtest');
                      }}
                      onActivateOnDesk={(cfg) => {
                        setActiveSignalStrategyId(`${ALPHA_PRESET_STRATEGY_PREFIX}${cfg.id}`);
                        setDeskSubTab('alpha');
                        setActiveTab('desk');
                      }}
                    />
                  ) : (
                    <StrategyStudioView
                      savedStrategies={savedStrategies}
                      activeStrategyId={activeSignalStrategyId}
                      baseSignals={baseSignals}
                      sectorMetrics={sectorMetrics}
                      fullUniverse={linkedNseUniverse}
                      loadedSymbols={loadedSymbolsSet}
                      liveQuotes={liveQuotes}
                      loadingSymbol={loadingDynamicSymbol}
                      onAddNseStockToPreview={(sec) => void openAnyNseSecurity(sec, 'stay')}
                      onSaveStrategy={handleSaveStrategy}
                      onDeleteStrategy={handleDeleteStrategy}
                      onActivateForSignals={(id) => {
                        setActiveSignalStrategyId(id);
                        setDeskSubTab('chart');
                        setActiveTab('desk');
                      }}
                      onRunInBacktest={(id) => {
                        setBacktestStrategyId(id);
                        setBacktestInitialMode('SINGLE_STOCK');
                        setActiveTab('backtest');
                      }}
                    />
                  )}
                </div>
              )}

              {/* ==================== WORKSPACE 4: BACKTEST LAB (SINGLE, MULTI-YEAR PORTFOLIO & ALPHA VALIDATOR) ==================== */}
              {activeTab === 'backtest' && (
                <BacktestLabView
                  signals={signals}
                  initialSymbol={selectedSymbol}
                  initialLabMode={backtestInitialMode}
                  tradeMode={tradeMode}
                  onChangeTradeMode={setTradeMode}
                  fallbackInstruments={marketData?.instruments ?? {}}
                  fallbackSectors={marketData?.sectorBenchmarks ?? {}}
                  alphaUniverse={alphaUniverseInput}
                  activeAlphaConfig={alphaConfig}
                  savedStrategies={allBacktestStrategies}
                  selectedStrategyId={backtestStrategyId}
                  onSelectStrategyId={setBacktestStrategyId}
                  fullUniverse={linkedNseUniverse}
                  loadedSymbols={loadedSymbolsSet}
                  liveQuotes={liveQuotes}
                  loadingSymbol={loadingDynamicSymbol}
                  onLoadNseSecurity={(sec) => openAnyNseSecurity(sec, 'stay')}
                  brokerSyncVersion={brokerSyncVersion}
                  onLogBacktest={(sym, ret, trades, sharpe) =>
                    appendLog(
                      'INFO',
                      'BACKTEST',
                      sym,
                      `Completed walk-forward backtest: ${ret >= 0 ? '+' : ''}${ret}% return across ${trades} trades (Sharpe/PF ${sharpe}).`,
                      { returnPct: ret, trades, sharpe }
                    )
                  }
                />
              )}

              {/* ==================== WORKSPACE 5: PORTFOLIO & EXECUTION (RISK, LIVE POSITIONS, HISTORY & AUDIT LOG) ==================== */}
              {activeTab === 'portfolio' && (
                <div className="space-y-5">
                  <section
                    aria-label="Portfolio and Execution Views"
                    className="bg-[#111827] border border-[#1E293B] rounded-lg px-4 py-2.5 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div
                      role="tablist"
                      aria-label="Portfolio and Execution views"
                      className="flex items-center gap-1 p-1 bg-[#0B111A] border border-[#1E293B] rounded-md"
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={portfolioSubTab === 'risk_positions'}
                        onClick={() => setPortfolioSubTab('risk_positions')}
                        className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                          portfolioSubTab === 'risk_positions'
                            ? 'bg-[#2563EB] text-white'
                            : 'text-[#94A3B8] hover:text-white'
                        }`}
                      >
                        Risk Sizer &amp; Live Positions ({liveOpenPositions.length} Open)
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={portfolioSubTab === 'history_audit'}
                        onClick={() => setPortfolioSubTab('history_audit')}
                        className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                          portfolioSubTab === 'history_audit'
                            ? 'bg-[#089981] text-white'
                            : 'text-[#94A3B8] hover:text-white'
                        }`}
                      >
                        Trade History &amp; Audit Log ({alphaTradeHistory.length} Closed · {logs.length} Events)
                      </button>
                    </div>
                    <span className="text-xs font-mono text-[#94A3B8]">
                      Inverse RSI({alphaConfig.rsiDivergence.period}) Safety Net:{' '}
                      <span className={alphaConfig.safetyNet.enabled ? 'text-[#22C55E]' : 'text-[#F59E0B]'}>
                        {alphaConfig.safetyNet.enabled ? 'ACTIVE (1D OR 1W)' : 'OFF'}
                      </span>
                    </span>
                  </section>

                  {portfolioSubTab === 'risk_positions' ? (
                    <RiskManagerView
                      signals={signals}
                      liveQuotes={liveQuotes}
                      selectedSymbol={selectedSymbol}
                      onSelectSymbol={(sym) => setSelectedSymbol(sym)}
                      onInspectSymbol={inspectAnySymbol}
                      fullUniverse={linkedNseUniverse}
                      loadedSymbols={loadedSymbolsSet}
                      loadingSymbol={loadingDynamicSymbol}
                      onLoadNseSecurity={(sec) => openAnyNseSecurity(sec, 'risk')}
                      tradeMode={tradeMode}
                      onChangeTradeMode={setTradeMode}
                      riskProfile={riskProfile}
                      onUpdateRiskProfile={setRiskProfile}
                      openPositions={liveOpenPositions}
                      dailyRealizedPnl={dailyRealizedPnl}
                      onChangeDailyPnl={setDailyRealizedPnl}
                      moduleConfig={
                        activeCustomSignalStrategy?.tradingAiModules ?? {
                          ...DEFAULT_TRADING_AI_MODULES,
                          rsiDivergence: {
                            ...DEFAULT_TRADING_AI_MODULES.rsiDivergence,
                            period: alphaConfig.rsiDivergence.period,
                            lookback: alphaConfig.rsiDivergence.lookback,
                            minLength: alphaConfig.rsiDivergence.minLength,
                            uRef: alphaConfig.rsiDivergence.uRef,
                            lRef: alphaConfig.rsiDivergence.lRef,
                            channelFill: alphaConfig.rsiDivergence.channelFill,
                          },
                          rsiSafetyNet: {
                            enabled: alphaConfig.safetyNet.enabled,
                            dailyExitEnabled: alphaConfig.safetyNet.dailyExitEnabled,
                            weeklyExitEnabled: alphaConfig.safetyNet.weeklyExitEnabled,
                            exitLogic: 'DAILY_OR_WEEKLY',
                            autoExecuteOrders: false,
                          },
                          optionsStrike: {
                            enabled: alphaConfig.options.enabled,
                            strikeOffsetPct: alphaConfig.options.strikeOffsetPct,
                            validateLiquidity: alphaConfig.options.validateLiquidity,
                            minVolume: alphaConfig.options.minVolume,
                            minOpenInterest: alphaConfig.options.minOpenInterest,
                            maxBidAskSpreadPct: alphaConfig.options.maxBidAskSpreadPct,
                          },
                        }
                      }
                      onStageOrder={handleStageOrder}
                      onClosePosition={handleClosePosition}
                    />
                  ) : (
                    <div className="space-y-6">
                      {/* Persisted Closed Trade History Ledger */}
                      <section className="bg-[#111827] border border-[#1E293B] rounded-lg overflow-hidden">
                        <div className="px-4 py-3 border-b border-[#1E293B] flex items-center justify-between gap-2">
                          <div>
                            <h2 className="text-sm font-semibold text-white">
                              Closed Trade History ({alphaTradeHistory.length})
                            </h2>
                            <p className="text-xs text-[#94A3B8]">
                              Persisted audit trail of every closed paper position, including Safety Net exit triggers
                            </p>
                          </div>
                        </div>
                        <div className="overflow-x-auto">
                          <table className="w-full text-left border-collapse text-xs">
                            <thead>
                              <tr className="border-b border-[#1E293B] bg-[#0B111A] text-[11px] text-[#94A3B8] uppercase">
                                <th className="py-2 px-3">Contract</th>
                                <th className="py-2 px-3">Opened → Closed</th>
                                <th className="py-2 px-3 text-right">Underlying</th>
                                <th className="py-2 px-3 text-right">Option Prem</th>
                                <th className="py-2 px-3">Close Reason</th>
                                <th className="py-2 px-3 text-right">Realized P&amp;L</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-[#1E293B] font-mono tabular-nums">
                              {alphaTradeHistory.length === 0 ? (
                                <tr>
                                  <td colSpan={6} className="py-6 text-center font-sans text-[#64748B]">
                                    No closed trades recorded yet. Closing any open position in Risk Sizer &amp; Live Positions logs its entry and exit audit here.
                                  </td>
                                </tr>
                              ) : (
                                alphaTradeHistory.map((h) => (
                                  <tr key={h.id} className="hover:bg-[#1E293B]/35">
                                    <td className="py-2 px-3 font-sans font-semibold text-white">
                                      {h.contractLabel}
                                    </td>
                                    <td className="py-2 px-3 text-[#94A3B8]">
                                      {h.openedAt} → {h.closedAt}
                                    </td>
                                    <td className="py-2 px-3 text-right text-[#CBD5E1]">
                                      ₹{h.underlyingEntry.toFixed(1)} → ₹{h.underlyingExit.toFixed(1)}
                                    </td>
                                    <td className="py-2 px-3 text-right text-[#CBD5E1]">
                                      ₹{h.optionEntryPremium.toFixed(1)} → ₹{h.optionExitPremium.toFixed(1)}
                                    </td>
                                    <td className="py-2 px-3 font-sans text-[#CBD5E1] max-w-[260px] truncate">
                                      {h.closedBySafetyNet ? (
                                        <span className="text-[#FCA5A5]">{h.closeReason}</span>
                                      ) : (
                                        h.closeReason
                                      )}
                                    </td>
                                    <td
                                      className={`py-2 px-3 text-right font-semibold ${
                                        h.realizedPnlInr >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                                      }`}
                                    >
                                      {h.realizedPnlInr < 0 ? '-' : '+'}₹
                                      {Math.abs(Math.round(h.realizedPnlInr)).toLocaleString('en-IN')}
                                    </td>
                                  </tr>
                                ))
                              )}
                            </tbody>
                          </table>
                        </div>
                      </section>

                      <ExecutionLogView logs={logs} />
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </main>

        {/* Mobile Native-Style Bottom Tab Navigation (iOS & Android) */}
        <nav
          aria-label="Mobile quick tabs"
          className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-[#0F172A]/95 backdrop-blur-md border-t border-[#1E293B] pb-[env(safe-area-inset-bottom)]"
        >
          <div className="grid grid-cols-5 h-14">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              const shortLabel =
                item.id === 'desk'
                  ? 'Desk'
                  : item.id === 'rotation'
                    ? 'Sectors'
                    : item.id === 'strategies'
                      ? 'Strategy'
                      : item.id === 'backtest'
                        ? 'Backtest'
                        : 'Portfolio';
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors ${
                    active ? 'text-[#38BDF8]' : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  <span className={active ? 'text-[#38BDF8]' : 'text-[#94A3B8]'}>{item.icon}</span>
                  <span className="leading-none truncate max-w-full px-0.5">{shortLabel}</span>
                </button>
              );
            })}
          </div>
        </nav>

        <OfflineIndicator />
      </div>
    </div>
  );
}

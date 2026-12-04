import {
  AlphaScannerConfig,
  AlphaTradeHistoryRecord,
  ConditionRuleConfig,
  DEFAULT_ALPHA_CONDITIONS,
  DEFAULT_ALPHA_SCANNER_CONFIG,
} from './types';

const ALPHA_PRESETS_KEY = 'marketlab_alpha_scanner_presets_v1';
const ALPHA_ACTIVE_ID_KEY = 'marketlab_alpha_scanner_active_v1';
const ALPHA_HISTORY_KEY = 'marketlab_alpha_trade_history_v1';

export function sanitizeAlphaScannerConfig(raw: unknown): AlphaScannerConfig {
  const base = DEFAULT_ALPHA_SCANNER_CONFIG;
  if (!raw || typeof raw !== 'object') {
    return {
      ...base,
      conditions: DEFAULT_ALPHA_CONDITIONS.map((c) => ({ ...c })),
    };
  }
  const obj = raw as Partial<AlphaScannerConfig>;

  // Ensure all 9 condition IDs exist cleanly
  const rawCondMap = new Map<string, Partial<ConditionRuleConfig>>();
  if (Array.isArray(obj.conditions)) {
    for (const c of obj.conditions) {
      if (c && typeof c.id === 'string') rawCondMap.set(c.id, c);
    }
  }

  const conditions: ConditionRuleConfig[] = DEFAULT_ALPHA_CONDITIONS.map((def) => {
    const incoming = rawCondMap.get(def.id);
    if (!incoming) return { ...def };
    return {
      ...def,
      enabled: typeof incoming.enabled === 'boolean' ? incoming.enabled : def.enabled,
      priority:
        typeof incoming.priority === 'number' && incoming.priority >= 1 && incoming.priority <= 9
          ? Math.round(incoming.priority)
          : def.priority,
      weight:
        typeof incoming.weight === 'number' && incoming.weight >= 0 && incoming.weight <= 100
          ? Math.round(incoming.weight)
          : def.weight,
      mandatory: typeof incoming.mandatory === 'boolean' ? incoming.mandatory : def.mandatory,
      timeframe: incoming.timeframe ?? def.timeframe,
    };
  });

  return {
    id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : `alpha-${Date.now()}`,
    name: typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : base.name,
    description: typeof obj.description === 'string' ? obj.description : base.description,
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : new Date().toISOString(),
    conditions,
    marketDirection: { ...base.marketDirection, ...(obj.marketDirection ?? {}) },
    sectorRotation: { ...base.sectorRotation, ...(obj.sectorRotation ?? {}) },
    stockRotation: { ...base.stockRotation, ...(obj.stockRotation ?? {}) },
    orderBlock: { ...base.orderBlock, ...(obj.orderBlock ?? {}) },
    volumeConfirmation: { ...base.volumeConfirmation, ...(obj.volumeConfirmation ?? {}) },
    rsiDivergence: { ...base.rsiDivergence, ...(obj.rsiDivergence ?? {}), source: 'close', type: 'REGULAR' },
    targetSl: { ...base.targetSl, ...(obj.targetSl ?? {}) },
    options: { ...base.options, ...(obj.options ?? {}) },
    safetyNet: {
      ...base.safetyNet,
      ...(obj.safetyNet ?? {}),
      exitLogic: 'DAILY_OR_WEEKLY',
      autoExecuteOrders: false, // Strictly non-overridable recommendation-only guardrail
    },
  };
}

export function loadAlphaPresets(): AlphaScannerConfig[] {
  try {
    const raw = window.localStorage.getItem(ALPHA_PRESETS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const sanitized = parsed.map((item) => sanitizeAlphaScannerConfig(item));
        if (!sanitized.some((s) => s.id === DEFAULT_ALPHA_SCANNER_CONFIG.id)) {
          return [sanitizeAlphaScannerConfig(DEFAULT_ALPHA_SCANNER_CONFIG), ...sanitized];
        }
        return sanitized;
      }
    }
  } catch {
    // Fallback to default
  }
  return [sanitizeAlphaScannerConfig(DEFAULT_ALPHA_SCANNER_CONFIG)];
}

export function saveAlphaPresets(presets: AlphaScannerConfig[]): void {
  try {
    window.localStorage.setItem(ALPHA_PRESETS_KEY, JSON.stringify(presets));
  } catch {
    // Ignore storage quota issues
  }
}

export function loadActiveAlphaPresetId(): string {
  try {
    const id = window.localStorage.getItem(ALPHA_ACTIVE_ID_KEY);
    if (id) return id;
  } catch {
    // Fallback
  }
  return DEFAULT_ALPHA_SCANNER_CONFIG.id;
}

export function saveActiveAlphaPresetId(id: string): void {
  try {
    window.localStorage.setItem(ALPHA_ACTIVE_ID_KEY, id);
  } catch {
    // Ignore
  }
}

export function loadAlphaTradeHistory(): AlphaTradeHistoryRecord[] {
  try {
    const raw = window.localStorage.getItem(ALPHA_HISTORY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed as AlphaTradeHistoryRecord[];
    }
  } catch {
    // Fallback
  }
  return [];
}

export function saveAlphaTradeHistory(records: AlphaTradeHistoryRecord[]): void {
  try {
    window.localStorage.setItem(ALPHA_HISTORY_KEY, JSON.stringify(records.slice(0, 200)));
  } catch {
    // Ignore
  }
}

export function parseImportedAlphaConfigJson(
  jsonText: string
): { config: AlphaScannerConfig | null; error: string | null } {
  try {
    const parsed = JSON.parse(jsonText);
    if (!parsed || typeof parsed !== 'object') {
      return { config: null, error: 'JSON root must be a configuration object.' };
    }
    const sanitized = sanitizeAlphaScannerConfig(parsed);
    sanitized.id = `alpha-import-${Date.now()}`;
    sanitized.updatedAt = new Date().toISOString();
    return { config: sanitized, error: null };
  } catch (err) {
    return {
      config: null,
      error: err instanceof Error ? `Invalid JSON: ${err.message}` : 'Invalid JSON format.',
    };
  }
}

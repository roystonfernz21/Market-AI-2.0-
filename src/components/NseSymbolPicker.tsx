import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Loader2, Search } from 'lucide-react';
import {
  NseFullUniversePayload,
  NseUniverseSecurity,
  filterAndSortNseUniverse,
} from '../engine/nseFullUniverse';
import { LiveQuoteTick } from '../engine/liveStream';

interface NseSymbolPickerProps {
  universe: NseFullUniversePayload | null;
  loadedSymbols: Set<string>;
  liveQuotes?: Record<string, LiveQuoteTick>;
  value?: string;
  placeholder?: string;
  ariaLabel?: string;
  loadingSymbol?: string | null;
  mode?: 'select' | 'add';
  className?: string;
  onSelectSecurity: (sec: NseUniverseSecurity) => void;
}

export const NseSymbolPicker: React.FC<NseSymbolPickerProps> = ({
  universe,
  loadedSymbols,
  liveQuotes,
  value,
  placeholder,
  ariaLabel = 'Search all NSE securities',
  loadingSymbol = null,
  mode = 'select',
  className = '',
  onSelectSecurity,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const totalCount = universe?.totalCount ?? 0;

  const matches = useMemo(() => {
    if (!universe?.securities.length) return [];
    const q = query.trim();
    if (!q) {
      // Show currently loaded symbols first, then top NSE turnover leaders
      const loaded: NseUniverseSecurity[] = [];
      const topOthers: NseUniverseSecurity[] = [];
      for (const sec of universe.securities) {
        if (loadedSymbols.has(sec.symbol)) {
          if (loaded.length < 10) loaded.push(sec);
        } else if (topOthers.length < 14) {
          topOthers.push(sec);
        }
        if (loaded.length >= 10 && topOthers.length >= 14) break;
      }
      return [...loaded, ...topOthers].slice(0, 20);
    }
    return filterAndSortNseUniverse(universe.securities, {
      search: q,
      quickFilter: 'ALL',
      industry: 'ALL',
      sortBy: 'turnover',
      sortDir: 'desc',
    }).slice(0, 20);
  }, [universe, query, loadedSymbols]);

  const activeSec = useMemo(() => {
    if (!value || !universe) return null;
    return universe.securities.find((s) => s.symbol === value) ?? null;
  }, [value, universe]);

  const handleChoose = (sec: NseUniverseSecurity) => {
    onSelectSecurity(sec);
    setQuery('');
    setOpen(false);
  };

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      {mode === 'select' && !open ? (
        <button
          type="button"
          aria-label={ariaLabel}
          onClick={() => {
            setOpen(true);
            window.setTimeout(() => inputRef.current?.focus(), 0);
          }}
          className="w-full h-9 px-2.5 bg-[#0B111A] border border-[#1E293B] hover:border-[#38BDF8]/60 rounded-md text-left flex items-center justify-between gap-2 text-xs text-white transition-colors"
        >
          <span className="truncate flex items-center gap-1.5 min-w-0">
            {loadingSymbol ? (
              <Loader2 className="w-3.5 h-3.5 text-[#38BDF8] animate-spin shrink-0" />
            ) : (
              <Search className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
            )}
            <span className="font-mono font-semibold text-white">{value || 'Select NSE Stock'}</span>
            {activeSec && (
              <span className="text-[#94A3B8] truncate hidden sm:inline">
                · {activeSec.name}
              </span>
            )}
          </span>
          <span className="flex items-center gap-1 text-[10px] font-mono text-[#64748B] shrink-0">
            {totalCount > 0 ? `${totalCount.toLocaleString('en-IN')} NSE` : 'NSE'}
            <ChevronDown className="w-3.5 h-3.5 text-[#64748B]" />
          </span>
        </button>
      ) : (
        <div className="relative">
          {loadingSymbol ? (
            <Loader2 className="w-3.5 h-3.5 text-[#38BDF8] animate-spin absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          ) : (
            <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          )}
          <input
            ref={inputRef}
            type="search"
            value={query}
            onFocus={() => setOpen(true)}
            onChange={(e) => {
              setQuery(e.target.value);
              setOpen(true);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setOpen(false);
                setQuery('');
              } else if (e.key === 'Enter' && matches.length > 0) {
                e.preventDefault();
                handleChoose(matches[0]);
              }
            }}
            aria-label={ariaLabel}
            placeholder={
              placeholder ??
              `Search all ${totalCount > 0 ? totalCount.toLocaleString('en-IN') : '3,400+'} NSE stocks & ETFs...`
            }
            className="w-full h-9 pl-8 pr-3 text-xs bg-[#0B111A] border border-[#38BDF8]/60 rounded-md text-white placeholder-[#64748B] focus:outline-none"
          />
        </div>
      )}

      {open && (
        <div className="absolute left-0 right-0 min-w-[300px] mt-1 bg-[#0B111A] border border-[#334155] rounded-lg shadow-2xl z-50 overflow-hidden">
          <div className="px-3 py-1.5 border-b border-[#1E293B] flex items-center justify-between text-[10px] font-mono text-[#64748B]">
            <span>
              {query.trim()
                ? `${matches.length} matches across ${totalCount.toLocaleString('en-IN')} NSE`
                : `All ${totalCount.toLocaleString('en-IN')} NSE Stocks & ETFs`}
            </span>
            <span>Enter to load live</span>
          </div>

          <div className="max-h-72 overflow-y-auto divide-y divide-[#1E293B]/60">
            {matches.length === 0 ? (
              <div className="px-3 py-5 text-center text-xs text-[#64748B]">
                No matching NSE security found.
              </div>
            ) : (
              matches.map((sec) => {
                const isLoaded = loadedSymbols.has(sec.symbol);
                const tick = liveQuotes?.[sec.symbol];
                const ltp = tick?.price ?? sec.ltp;
                const chg = tick?.changePct ?? sec.changePct;
                const isSelected = value === sec.symbol;
                return (
                  <button
                    key={sec.symbol}
                    type="button"
                    onClick={() => handleChoose(sec)}
                    className={`w-full px-3 py-2 text-left hover:bg-[#111827] transition-colors flex items-center justify-between gap-2 ${
                      isSelected ? 'bg-[#1E3A8A]/25' : ''
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-mono font-semibold text-white">
                          {sec.symbol}
                        </span>
                        {sec.isFoCore ? (
                          <span className="text-[10px] font-mono text-[#38BDF8]">F&amp;O</span>
                        ) : sec.securityType === 'ETF' ? (
                          <span className="text-[10px] font-mono text-[#A855F7]">ETF</span>
                        ) : null}
                        {isLoaded && (
                          <span className="text-[10px] font-mono text-[#22C55E] inline-flex items-center gap-0.5">
                            <Check className="w-2.5 h-2.5" />
                            Loaded
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-[#94A3B8] truncate">
                        {sec.name} · {sec.sector}
                      </div>
                    </div>

                    <div className="text-right font-mono tabular-nums shrink-0">
                      <div className="text-xs text-white">
                        {ltp !== null
                          ? `₹${ltp.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
                          : '—'}
                      </div>
                      {chg !== null && (
                        <div
                          className={`text-[10px] ${
                            chg >= 0 ? 'text-[#22C55E]' : 'text-[#EF4444]'
                          }`}
                        >
                          {chg >= 0 ? '+' : ''}
                          {chg.toFixed(2)}%
                        </div>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};

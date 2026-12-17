import React, { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  KeyRound,
  Link2,
  PlugZap,
  ShieldCheck,
  Trash2,
  Unplug,
  X,
} from 'lucide-react';
import {
  apiFetch,
  apiUrl,
  formatNetworkErrorMessage,
  getApiBaseUrl,
  resolveBrokerCallbackUrl,
} from '../engine/api';

export type SupportedBrokerId = 'FYERS' | 'UPSTOX' | 'ANGEL_ONE' | 'DHAN';

export interface UserBrokerConfigPayload {
  userId: string;
  configured: boolean;
  broker: SupportedBrokerId | null;
  clientId: string;
  clientIdMasked: string;
  clientCode?: string;
  hasSecretKey: boolean;
  hasAccessToken: boolean;
  tokenLikelyFresh: boolean;
  profileName?: string;
  fyId?: string;
  autoConnect: boolean;
  tokenSavedAt?: number;
  updatedAt?: number;
  connected: boolean;
  usingServerFallback: boolean;
  streamActive: boolean;
  subscribedCount: number;
  lastTickAt: number | null;
  feedMode: 'FYERS_1S' | 'UPSTOX_LIVE' | 'ANGEL_ONE_LIVE' | 'DHAN_LIVE' | 'YAHOO_FALLBACK';
  lastBrokerError?: string;
  lastBrokerErrorAt?: number;
  lastLiveQuoteAt?: number | null;
  activeFeedSource?: string;
  redirectUri: string;
  serverFyersFallbackAvailable: boolean;
  serverFyersClientIdHint?: string;
}

interface BrokerConnectControlProps {
  userId: string;
  onStatusChange?: (status: UserBrokerConfigPayload | null) => void;
  onConnectedRefresh?: () => void;
}

interface BrokerMeta {
  id: SupportedBrokerId;
  shortLabel: string;
  name: string;
  badge: string;
  supportsOAuth: boolean;
  clientIdLabel: string;
  clientIdPlaceholder: string;
  secretLabel?: string;
  secretPlaceholder?: string;
  clientCodeLabel?: string;
  clientCodePlaceholder?: string;
  tokenLabel: string;
  tokenPlaceholder: string;
  portalUrl: string;
  portalLabel: string;
  hint: string;
}

const BROKER_OPTIONS: BrokerMeta[] = [
  {
    id: 'FYERS',
    shortLabel: 'Fyers 1s',
    name: 'Fyers API v3',
    badge: '1-Sec WebSocket',
    supportsOAuth: true,
    clientIdLabel: 'Fyers App ID (Client ID)',
    clientIdPlaceholder: 'e.g. ABCD1234-100',
    secretLabel: 'Fyers Secret Key',
    secretPlaceholder: 'Paste Secret Key from myapi.fyers.in',
    tokenLabel: 'Access Token (optional — auto-saved via OAuth login)',
    tokenPlaceholder: 'Leave blank to use 1-click Fyers Login, or paste token directly',
    portalUrl: 'https://myapi.fyers.in/dashboard/',
    portalLabel: 'Fyers MyAPI',
    hint: 'Register the Redirect URL in your Fyers App. Your App ID, Secret Key, and daily token stay encrypted on your account.',
  },
  {
    id: 'UPSTOX',
    shortLabel: 'Upstox',
    name: 'Upstox API v2',
    badge: 'OAuth + Quotes',
    supportsOAuth: true,
    clientIdLabel: 'Upstox API Key',
    clientIdPlaceholder: 'Paste Upstox API Key',
    secretLabel: 'Upstox API Secret',
    secretPlaceholder: 'Paste Upstox API Secret',
    tokenLabel: 'Access Token (optional — auto-saved via OAuth login)',
    tokenPlaceholder: 'Leave blank to use 1-click Upstox Login, or paste token directly',
    portalUrl: 'https://account.upstox.com/developer/apps',
    portalLabel: 'Upstox Developer',
    hint: 'Set the Redirect URL in Upstox Developer Apps. Credentials & token are saved encrypted per user.',
  },
  {
    id: 'ANGEL_ONE',
    shortLabel: 'Angel One',
    name: 'Angel One SmartAPI',
    badge: 'SmartAPI JWT',
    supportsOAuth: false,
    clientIdLabel: 'SmartAPI API Key',
    clientIdPlaceholder: 'Paste Angel One SmartAPI Key',
    clientCodeLabel: 'Angel One Client Code',
    clientCodePlaceholder: 'e.g. A123456',
    tokenLabel: 'SmartAPI JWT Access Token',
    tokenPlaceholder: 'Paste your daily SmartAPI JWT token',
    portalUrl: 'https://smartapi.angelbroking.com/',
    portalLabel: 'SmartAPI Portal',
    hint: 'Your API Key, Client Code, and JWT token stay encrypted on your account across logins.',
  },
  {
    id: 'DHAN',
    shortLabel: 'DhanHQ',
    name: 'DhanHQ v2',
    badge: 'Dhan Live API',
    supportsOAuth: false,
    clientIdLabel: 'Dhan Client ID',
    clientIdPlaceholder: 'e.g. 1100123456',
    tokenLabel: 'Dhan Access Token',
    tokenPlaceholder: 'Paste your DhanHQ v2 Access Token',
    portalUrl: 'https://web.dhan.co/',
    portalLabel: 'Dhan Web',
    hint: 'Generate an Access Token from DhanHQ API Console. It is saved encrypted to your account.',
  },
];

function getTrustedOAuthOrigins(): Set<string> {
  const origins = new Set<string>([window.location.origin]);
  try {
    const apiBase = apiUrl('/auth/callback');
    if (apiBase.startsWith('http://') || apiBase.startsWith('https://')) {
      origins.add(new URL(apiBase).origin);
    }
  } catch {
    // Same-origin fallback
  }
  return origins;
}

function getSkipStorageKey(userId: string): string {
  return `marketlab_broker_prompt_skipped:${userId.toLowerCase()}`;
}

export const BrokerConnectControl: React.FC<BrokerConnectControlProps> = ({
  userId,
  onStatusChange,
  onConnectedRefresh,
}) => {
  const [config, setConfig] = useState<UserBrokerConfigPayload | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [isPostLoginPrompt, setIsPostLoginPrompt] = useState(false);

  const [selectedBroker, setSelectedBroker] = useState<SupportedBrokerId>('FYERS');
  const [clientId, setClientId] = useState('');
  const [secretKey, setSecretKey] = useState('');
  const [clientCode, setClientCode] = useState('');
  const [accessToken, setAccessToken] = useState('');

  const [saving, setSaving] = useState(false);
  const [oauthConnecting, setOauthConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [backendOutdated, setBackendOutdated] = useState(false);

  const formatOutdatedBackendMessage = useCallback(() => {
    const base = getApiBaseUrl();
    const target = base ? ` (${base})` : '';
    return `The API server${target} returned HTTP 404 for /api/broker/config because it is running an older backend build. Trigger "Manual Deploy → Deploy latest commit" on Render (using Docker or "tsx server.ts") after pushing your latest GitHub changes.`;
  }, []);

  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const initialPromptCheckedRef = useRef<boolean>(false);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const hydrateFormFromConfig = useCallback((data: UserBrokerConfigPayload) => {
    if (data.configured && data.broker) {
      setSelectedBroker(data.broker);
      setClientId(data.clientId || '');
      setClientCode(data.clientCode || '');
      // Never populate masked secrets back into input; leaving blank preserves server-saved secrets
      setSecretKey('');
      setAccessToken('');
    }
  }, []);

  const fetchConfig = useCallback(
    async (hydrate = false): Promise<UserBrokerConfigPayload | null> => {
      try {
        const res = await apiFetch(apiUrl('/api/broker/config'));
        if (res.status === 404) {
          setBackendOutdated(true);
          return null;
        }
        const ct = res.headers.get('content-type') ?? '';
        if (!res.ok || !ct.includes('application/json')) return null;
        setBackendOutdated(false);
        const data = (await res.json()) as UserBrokerConfigPayload;
        setConfig(data);
        onStatusChange?.(data);
        if (hydrate) {
          hydrateFormFromConfig(data);
        }
        return data;
      } catch {
        return null;
      }
    },
    [hydrateFormFromConfig, onStatusChange]
  );

  // Check saved broker on login: auto-prompt once per login session ONLY if user has not saved a broker yet
  useEffect(() => {
    initialPromptCheckedRef.current = false;
    void fetchConfig(true).then((data) => {
      if (!data || initialPromptCheckedRef.current) return;
      initialPromptCheckedRef.current = true;
      if (!data.configured && !data.connected) {
        const skipped = window.sessionStorage.getItem(getSkipStorageKey(userId)) === '1';
        if (!skipped) {
          setIsPostLoginPrompt(true);
          setModalOpen(true);
        }
      }
    });

    const timer = window.setInterval(() => {
      void fetchConfig(false);
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [fetchConfig, userId]);

  useEffect(() => {
    const handleEsc = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && modalOpen) {
        setModalOpen(false);
        setIsPostLoginPrompt(false);
      }
    };
    document.addEventListener('keydown', handleEsc);
    return () => document.removeEventListener('keydown', handleEsc);
  }, [modalOpen]);

  useEffect(() => {
    const trustedOrigins = getTrustedOAuthOrigins();
    const handleMessage = (event: MessageEvent) => {
      if (!trustedOrigins.has(event.origin)) return;
      if (popupRef.current && event.source !== popupRef.current) return;
      if (event.data?.provider !== 'FYERS' && event.data?.provider !== 'UPSTOX') return;

      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        stopPolling();
        popupRef.current = null;
        setOauthConnecting(false);
        setErrorMsg(null);
        setNoticeMsg('Connected! Your broker credentials & live token are saved to your account.');
        void fetchConfig(true).then((next) => {
          if (next?.connected) {
            onConnectedRefresh?.();
          }
        });
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        stopPolling();
        popupRef.current = null;
        setOauthConnecting(false);
        setErrorMsg(
          typeof event.data?.error === 'string' && event.data.error.trim()
            ? event.data.error
            : 'Broker OAuth login failed.'
        );
      }
    };
    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      stopPolling();
    };
  }, [fetchConfig, onConnectedRefresh, stopPolling]);

  const activeMeta = BROKER_OPTIONS.find((b) => b.id === selectedBroker) ?? BROKER_OPTIONS[0];
  const sameBrokerSaved = Boolean(config?.configured && config.broker === selectedBroker);

  const persistBrokerCredentials = async (): Promise<UserBrokerConfigPayload | null> => {
    const trimmedId = clientId.trim();
    if (!trimmedId) {
      setErrorMsg(`Please enter your ${activeMeta.clientIdLabel}.`);
      return null;
    }

    setSaving(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await apiFetch(apiUrl('/api/broker/config'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          broker: selectedBroker,
          clientId: trimmedId,
          secretKey: secretKey.trim() || undefined,
          clientCode: clientCode.trim() || undefined,
          accessToken: accessToken.trim() || undefined,
          autoConnect: true,
        }),
      });
      if (res.status === 404) {
        setBackendOutdated(true);
        setErrorMsg(formatOutdatedBackendMessage());
        return null;
      }
      const ct = res.headers.get('content-type') ?? '';
      if (!ct.includes('application/json')) {
        setErrorMsg(
          `Unable to save broker details (HTTP ${res.status || 'error'}). Please wait a moment for the API server and try again.`
        );
        return null;
      }
      setBackendOutdated(false);
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        config?: UserBrokerConfigPayload;
        verification?: { verified?: boolean; note?: string };
      };
      if (!res.ok || !data.ok || !data.config) {
        setErrorMsg(data.error || `Unable to save broker details (HTTP ${res.status}).`);
        return null;
      }

      setConfig(data.config);
      onStatusChange?.(data.config);
      setSecretKey('');
      setAccessToken('');
      setIsPostLoginPrompt(false);
      window.sessionStorage.setItem(getSkipStorageKey(userId), '1');

      if (data.verification?.note) {
        setNoticeMsg(data.verification.note);
      } else {
        setNoticeMsg('Broker details encrypted and saved to your account.');
      }

      if (data.config.connected) {
        onConnectedRefresh?.();
      }
      return data.config;
    } catch (err) {
      setErrorMsg(formatNetworkErrorMessage(err, 'Unable to save broker details.'));
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleFormSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await persistBrokerCredentials();
  };

  const handleStartOAuth = async () => {
    if (!activeMeta.supportsOAuth) return;
    setErrorMsg(null);
    setNoticeMsg(null);

    // If user typed/edited App ID or Secret Key, save them to their encrypted vault first
    const hasEnteredCreds = clientId.trim().length > 0;
    const canUseServerFallback =
      selectedBroker === 'FYERS' && !hasEnteredCreds && Boolean(config?.serverFyersFallbackAvailable);

    if (hasEnteredCreds) {
      const saved = await persistBrokerCredentials();
      if (!saved) return;
      if (!saved.hasSecretKey && !canUseServerFallback) {
        setErrorMsg(`Enter and save your ${activeMeta.secretLabel ?? 'Secret Key'} before starting OAuth login.`);
        return;
      }
    } else if (!canUseServerFallback) {
      setErrorMsg(
        `Enter your ${activeMeta.clientIdLabel} and ${activeMeta.secretLabel ?? 'Secret Key'} first.`
      );
      return;
    }

    setOauthConnecting(true);
    try {
      const res = await apiFetch(
        apiUrl(`/api/broker/oauth/url?broker=${encodeURIComponent(selectedBroker)}`)
      );
      const data = (await res.json().catch(() => ({}))) as {
        url?: string;
        launchUrl?: string;
        error?: string;
      };
      const popupTargetUrl = data.launchUrl || data.url;
      if (!res.ok || !popupTargetUrl) {
        setOauthConnecting(false);
        setErrorMsg(data.error || 'Unable to generate broker OAuth URL.');
        return;
      }

      const popup = window.open(popupTargetUrl, 'market_ai_broker_oauth', 'width=600,height=720');
      if (!popup) {
        setOauthConnecting(false);
        setErrorMsg('Popup was blocked. Please allow popups for this site and try again.');
        return;
      }

      popupRef.current = popup;
      stopPolling();
      pollTimerRef.current = window.setInterval(async () => {
        if (!popup.closed) return;
        stopPolling();
        popupRef.current = null;
        setOauthConnecting(false);
        const next = await fetchConfig(true);
        if (next?.connected) {
          setNoticeMsg('Connected! Your broker token has been saved to your account.');
          onConnectedRefresh?.();
        }
      }, 500);
    } catch (err) {
      setOauthConnecting(false);
      setErrorMsg(formatNetworkErrorMessage(err, 'Unable to start broker OAuth.'));
    }
  };

  const handleClearToken = async () => {
    setDisconnecting(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await apiFetch(apiUrl('/api/broker/disconnect'), {
        method: 'POST',
      });
      const data = (await res.json().catch(() => ({}))) as { config?: UserBrokerConfigPayload };
      if (data.config) {
        setConfig(data.config);
        onStatusChange?.(data.config);
      } else {
        await fetchConfig(true);
      }
      setNoticeMsg('Daily token cleared. Your App ID and Secret Key remain saved.');
      onConnectedRefresh?.();
    } catch (err) {
      setErrorMsg(formatNetworkErrorMessage(err, 'Unable to clear broker token.'));
    } finally {
      setDisconnecting(false);
    }
  };

  const handleRemoveBroker = async () => {
    setDisconnecting(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      let res: Response;
      try {
        res = await apiFetch(apiUrl('/api/broker/config'), { method: 'DELETE' });
        if (res.status === 404 || res.status === 405) {
          res = await apiFetch(apiUrl('/api/broker/remove'), { method: 'POST' });
        }
      } catch {
        res = await apiFetch(apiUrl('/api/broker/remove'), { method: 'POST' });
      }
      const data = (await res.json().catch(() => ({}))) as { config?: UserBrokerConfigPayload };
      if (!res.ok) {
        setErrorMsg('Unable to remove saved broker details.');
        return;
      }
      if (data.config) {
        setConfig(data.config);
        onStatusChange?.(data.config);
      } else {
        await fetchConfig(false);
      }
      setClientId('');
      setSecretKey('');
      setClientCode('');
      setAccessToken('');
      setNoticeMsg('Saved broker details removed from your account.');
      onConnectedRefresh?.();
    } catch (err) {
      setErrorMsg(formatNetworkErrorMessage(err, 'Unable to remove saved broker details.'));
    } finally {
      setDisconnecting(false);
    }
  };

  const handleSkipForNow = () => {
    window.sessionStorage.setItem(getSkipStorageKey(userId), '1');
    setIsPostLoginPrompt(false);
    setModalOpen(false);
  };

  const callbackUrl = resolveBrokerCallbackUrl(config?.redirectUri);

  const handleCopyCallback = () => {
    if (!navigator.clipboard) return;
    void navigator.clipboard.writeText(callbackUrl).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    });
  };

  const isConnected = Boolean(config?.connected);
  const hasRuntimeError = Boolean(isConnected && config?.lastBrokerError);
  const isSavedWithoutToken = Boolean(config?.configured && !config.hasAccessToken);

  const activeBrokerShortLabel =
    config?.broker === 'UPSTOX'
      ? 'Upstox'
      : config?.broker === 'ANGEL_ONE'
        ? 'Angel One'
        : config?.broker === 'DHAN'
          ? 'Dhan'
          : 'Fyers 1s';

  const buttonText = hasRuntimeError
    ? `${activeBrokerShortLabel} Attention`
    : isConnected
      ? `${activeBrokerShortLabel} Live`
      : isSavedWithoutToken
        ? `${activeBrokerShortLabel} Saved`
        : 'Broker Setup';

  return (
    <div className="relative shrink-0">
      <button
        type="button"
        onClick={() => {
          setErrorMsg(null);
          setNoticeMsg(null);
          setIsPostLoginPrompt(false);
          if (config) hydrateFormFromConfig(config);
          setModalOpen(true);
        }}
        title={hasRuntimeError ? config?.lastBrokerError : undefined}
        aria-label={
          hasRuntimeError
            ? `${activeBrokerShortLabel} broker needs attention`
            : isConnected
              ? `${activeBrokerShortLabel} live broker connected`
              : 'Configure your broker live feed'
        }
        className={`h-9 px-2.5 sm:px-3 text-xs font-medium rounded-md border transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
          hasRuntimeError
            ? 'bg-[#F59E0B]/15 border-[#F59E0B]/70 text-[#FCD34D] hover:border-[#F59E0B]'
            : isConnected
              ? 'bg-[#089981]/15 border-[#089981]/60 text-[#34D399] hover:border-[#34D399]'
              : isSavedWithoutToken
                ? 'bg-[#F59E0B]/10 border-[#F59E0B]/50 text-[#FCD34D] hover:border-[#F59E0B]'
                : 'bg-[#111827] border-[#1E293B] text-[#E2E8F0] hover:border-[#38BDF8]'
        }`}
      >
        {hasRuntimeError ? (
          <AlertTriangle className="w-3.5 h-3.5 text-[#FCD34D]" />
        ) : (
          <PlugZap
            className={`w-3.5 h-3.5 ${
              isConnected
                ? 'text-[#34D399]'
                : isSavedWithoutToken
                  ? 'text-[#FCD34D]'
                  : 'text-[#38BDF8]'
            }`}
          />
        )}
        <span className="hidden md:inline">{buttonText}</span>
      </button>

      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-3 sm:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              if (isPostLoginPrompt) handleSkipForNow();
              else setModalOpen(false);
            }
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Connect Your Broker for Live NSE Data"
            className="w-full max-w-lg max-h-[88dvh] overflow-y-auto bg-[#0F172A] border border-[#334155] rounded-xl shadow-2xl p-4 sm:p-5 pb-6 space-y-4 text-xs text-[#E2E8F0]"
          >
            {/* Header */}
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-[#38BDF8] shrink-0" />
                  <h2 className="text-base font-semibold text-white">
                    {isPostLoginPrompt ? 'Connect Your Broker for Live Data' : 'My Broker Live Feed'}
                  </h2>
                </div>
                <p className="text-[11px] text-[#94A3B8] mt-1">
                  Account <span className="font-mono text-[#CBD5E1]">{userId}</span> · Encrypted &amp;
                  saved per user so you don&apos;t re-enter details after every login.
                </p>
              </div>
              <button
                type="button"
                onClick={() => (isPostLoginPrompt ? handleSkipForNow() : setModalOpen(false))}
                aria-label="Close broker setup modal"
                className="p-1.5 text-[#94A3B8] hover:text-white rounded-md hover:bg-[#1E293B]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Active Connection Summary */}
            {config?.configured && (
              <div
                className={`p-3 rounded-lg border space-y-1.5 ${
                  config.connected
                    ? 'bg-[#089981]/10 border-[#089981]/40'
                    : 'bg-[#F59E0B]/10 border-[#F59E0B]/35'
                }`}
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5">
                    <CheckCircle2
                      className={`w-3.5 h-3.5 ${
                        config.connected ? 'text-[#34D399]' : 'text-[#FCD34D]'
                      }`}
                    />
                    <span
                      className={`font-semibold ${
                        config.connected ? 'text-[#34D399]' : 'text-[#FCD34D]'
                      }`}
                    >
                      {activeBrokerShortLabel} ·{' '}
                      {config.connected ? 'Saved & Active' : 'Credentials Saved (Add Daily Token)'}
                    </span>
                  </div>
                  <span className="font-mono text-[10px] text-[#CBD5E1]">
                    ID: {config.clientIdMasked}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#94A3B8]">
                  {config.profileName && <span>Trader: {config.profileName}</span>}
                  {config.hasSecretKey && <span>Secret Key: Saved</span>}
                  {config.hasAccessToken && (
                    <span>
                      Token: Saved{' '}
                      {config.tokenLikelyFresh ? '(Active)' : '(Refresh if expired)'}
                    </span>
                  )}
                  {config.streamActive && (
                    <span className="text-[#34D399] font-mono">
                      1s Socket ({config.subscribedCount} syms)
                    </span>
                  )}
                </div>
                {config.lastBrokerError && (
                  <div
                    role="alert"
                    className="mt-1.5 p-2 rounded bg-[#F59E0B]/10 border border-[#F59E0B]/40 text-[11px] text-[#FCD34D] flex items-start gap-2"
                  >
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>
                      {config.lastBrokerError} Click Login / Refresh or paste a fresh daily token to restore live {activeBrokerShortLabel} data.
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* Broker Tabs */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5" role="tablist" aria-label="Select broker">
              {BROKER_OPTIONS.map((opt) => {
                const active = selectedBroker === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => {
                      setSelectedBroker(opt.id);
                      setErrorMsg(null);
                      setNoticeMsg(null);
                      if (config?.configured && config.broker === opt.id) {
                        setClientId(config.clientId || '');
                        setClientCode(config.clientCode || '');
                      } else {
                        setClientId('');
                        setClientCode('');
                      }
                      setSecretKey('');
                      setAccessToken('');
                    }}
                    className={`px-2.5 py-2 rounded-lg border text-left transition-colors ${
                      active
                        ? 'bg-[#2563EB]/20 border-[#38BDF8] text-white'
                        : 'bg-[#0B111A] border-[#1E293B] text-[#94A3B8] hover:text-white hover:border-[#334155]'
                    }`}
                  >
                    <div className="font-semibold text-xs leading-tight">{opt.shortLabel}</div>
                    <div className="text-[10px] text-[#64748B] truncate mt-0.5">{opt.badge}</div>
                  </button>
                );
              })}
            </div>

            {/* Credential Form */}
            <form onSubmit={handleFormSubmit} className="space-y-3">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label htmlFor="broker-client-id" className="text-[11px] font-medium text-[#CBD5E1]">
                    {activeMeta.clientIdLabel}
                  </label>
                  <a
                    href={activeMeta.portalUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[11px] text-[#38BDF8] hover:underline flex items-center gap-1"
                  >
                    <span>{activeMeta.portalLabel}</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
                <input
                  id="broker-client-id"
                  type="text"
                  autoComplete="off"
                  value={clientId}
                  onChange={(e) => setClientId(e.target.value)}
                  placeholder={activeMeta.clientIdPlaceholder}
                  className="w-full h-9 px-3 rounded-md bg-[#080E17] border border-[#334155] focus:border-[#38BDF8] outline-none text-xs text-white font-mono"
                />
              </div>

              {activeMeta.secretLabel && (
                <div>
                  <label htmlFor="broker-secret-key" className="block text-[11px] font-medium text-[#CBD5E1] mb-1">
                    {activeMeta.secretLabel}
                    {sameBrokerSaved && config?.hasSecretKey && (
                      <span className="ml-1.5 text-[10px] text-[#34D399] font-normal">
                        (Saved — leave blank to keep)
                      </span>
                    )}
                  </label>
                  <input
                    id="broker-secret-key"
                    type="password"
                    autoComplete="new-password"
                    value={secretKey}
                    onChange={(e) => setSecretKey(e.target.value)}
                    placeholder={
                      sameBrokerSaved && config?.hasSecretKey
                        ? '•••••••••••••••• (encrypted & saved)'
                        : activeMeta.secretPlaceholder
                    }
                    className="w-full h-9 px-3 rounded-md bg-[#080E17] border border-[#334155] focus:border-[#38BDF8] outline-none text-xs text-white font-mono"
                  />
                </div>
              )}

              {activeMeta.clientCodeLabel && (
                <div>
                  <label htmlFor="broker-client-code" className="block text-[11px] font-medium text-[#CBD5E1] mb-1">
                    {activeMeta.clientCodeLabel}
                  </label>
                  <input
                    id="broker-client-code"
                    type="text"
                    autoComplete="off"
                    value={clientCode}
                    onChange={(e) => setClientCode(e.target.value)}
                    placeholder={activeMeta.clientCodePlaceholder}
                    className="w-full h-9 px-3 rounded-md bg-[#080E17] border border-[#334155] focus:border-[#38BDF8] outline-none text-xs text-white font-mono"
                  />
                </div>
              )}

              <div>
                <label htmlFor="broker-access-token" className="block text-[11px] font-medium text-[#CBD5E1] mb-1">
                  {activeMeta.tokenLabel}
                  {sameBrokerSaved && config?.hasAccessToken && (
                    <span className="ml-1.5 text-[10px] text-[#34D399] font-normal">
                      (Saved — leave blank to keep)
                    </span>
                  )}
                </label>
                <input
                  id="broker-access-token"
                  type="password"
                  autoComplete="new-password"
                  value={accessToken}
                  onChange={(e) => setAccessToken(e.target.value)}
                  placeholder={
                    sameBrokerSaved && config?.hasAccessToken
                      ? '•••••••••••••••• (encrypted & saved)'
                      : activeMeta.tokenPlaceholder
                  }
                  className="w-full h-9 px-3 rounded-md bg-[#080E17] border border-[#334155] focus:border-[#38BDF8] outline-none text-xs text-white font-mono"
                />
              </div>

              {/* Redirect URL Helper for OAuth brokers */}
              {activeMeta.supportsOAuth && (
                <div className="p-2.5 rounded-lg bg-[#080E17] border border-[#1E293B] space-y-1.5">
                  <div className="text-[10px] font-mono uppercase tracking-wider text-[#64748B]">
                    Redirect URL (register in {activeMeta.portalLabel})
                  </div>
                  <div className="flex items-center gap-1.5">
                    <code className="flex-1 px-2 py-1.5 bg-[#0F172A] border border-[#1E293B] rounded text-[10px] font-mono text-[#CBD5E1] truncate">
                      {callbackUrl}
                    </code>
                    <button
                      type="button"
                      onClick={handleCopyCallback}
                      aria-label="Copy broker redirect URL"
                      className="p-1.5 rounded border border-[#1E293B] bg-[#111827] hover:border-[#38BDF8] text-[#CBD5E1] hover:text-white shrink-0"
                    >
                      {copied ? (
                        <Check className="w-3.5 h-3.5 text-[#34D399]" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                  <p className="text-[11px] text-[#94A3B8] leading-relaxed">{activeMeta.hint}</p>
                </div>
              )}

              {!activeMeta.supportsOAuth && (
                <p className="text-[11px] text-[#94A3B8] leading-relaxed">{activeMeta.hint}</p>
              )}

              {/* Alerts */}
              {(errorMsg || backendOutdated) && (
                <div
                  role="alert"
                  className="p-2.5 rounded-md bg-[#F23645]/10 border border-[#F23645]/40 text-[11px] text-[#FCA5A5]"
                >
                  {errorMsg || formatOutdatedBackendMessage()}
                </div>
              )}
              {noticeMsg && (
                <div
                  role="status"
                  className="p-2.5 rounded-md bg-[#089981]/10 border border-[#089981]/40 text-[11px] text-[#6EE7B7]"
                >
                  {noticeMsg}
                </div>
              )}

              {/* Primary Buttons */}
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-1">
                {activeMeta.supportsOAuth ? (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleStartOAuth()}
                      disabled={saving || oauthConnecting}
                      className="w-full sm:flex-1 h-10 px-3.5 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-white font-semibold flex items-center justify-center gap-1.5 shrink-0 transition-colors"
                    >
                      <Link2 className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        {oauthConnecting
                          ? `Waiting for ${activeMeta.shortLabel}...`
                          : sameBrokerSaved && config?.hasSecretKey
                            ? `Login / Refresh ${activeMeta.shortLabel}`
                            : `Save & Login with ${activeMeta.shortLabel}`}
                      </span>
                    </button>
                    <button
                      type="submit"
                      disabled={saving || oauthConnecting}
                      className="w-full sm:w-auto h-10 px-4 rounded-md border border-[#334155] bg-[#111827] hover:border-[#38BDF8] disabled:opacity-60 text-[#E2E8F0] hover:text-white font-medium shrink-0 transition-colors"
                    >
                      {saving ? 'Saving...' : 'Save Details'}
                    </button>
                  </>
                ) : (
                  <button
                    type="submit"
                    disabled={saving}
                    className="w-full h-10 px-3.5 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-white font-semibold flex items-center justify-center gap-1.5 shrink-0 transition-colors"
                  >
                    <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                    <span>{saving ? 'Saving...' : `Save & Activate ${activeMeta.shortLabel}`}</span>
                  </button>
                )}
              </div>
            </form>

            {/* Footer Management Actions */}
            <div className="pt-2 border-t border-[#1E293B] flex flex-wrap items-center justify-between gap-2">
              {config?.configured ? (
                <>
                  {config.hasAccessToken && (
                    <button
                      type="button"
                      onClick={() => void handleClearToken()}
                      disabled={disconnecting}
                      className="text-[11px] text-[#94A3B8] hover:text-white flex items-center gap-1"
                    >
                      <Unplug className="w-3.5 h-3.5" />
                      <span>Clear Daily Token</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleRemoveBroker()}
                    disabled={disconnecting}
                    className="text-[11px] text-[#FCA5A5] hover:text-[#F23645] flex items-center gap-1 ml-auto"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Remove Saved Broker</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={handleSkipForNow}
                  className="w-full h-8 rounded-md text-xs text-[#94A3B8] hover:text-white hover:bg-[#1E293B]/60 transition-colors"
                >
                  Skip for now — Continue with Free Live NSE Feed
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

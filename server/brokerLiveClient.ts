import { LiveQuoteTick } from '../src/engine/liveStream';
import { OhlcBar } from '../src/engine/types';
import {
  fetchFyersHistoryCandles,
  fetchFyersQuotesBatch,
  verifyFyersAccessToken,
} from './fyersClient';
import { SupportedBrokerId, UserBrokerRecord } from './userBrokerVault';

export const UPSTOX_AUTHORIZE_URL = 'https://api.upstox.com/v2/login/authorization/dialog';
export const UPSTOX_TOKEN_URL = 'https://api.upstox.com/v2/login/authorization/token';
export const UPSTOX_PROFILE_URL = 'https://api.upstox.com/v2/user/profile';
export const UPSTOX_LTP_URL = 'https://api.upstox.com/v2/market-quote/ltp';
export const ANGEL_PROFILE_URL =
  'https://apiconnect.angelone.in/rest/secure/angelbroking/user/v1/getProfile';
export const DHAN_PROFILE_URL = 'https://api.dhan.co/v2/profile';

export function getBrokerDisplayName(broker: SupportedBrokerId | null): string {
  switch (broker) {
    case 'FYERS':
      return 'Fyers API v3';
    case 'UPSTOX':
      return 'Upstox API';
    case 'ANGEL_ONE':
      return 'Angel One SmartAPI';
    case 'DHAN':
      return 'DhanHQ v2';
    default:
      return 'Free Market Feed';
  }
}

export function buildUpstoxAuthorizeUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const qs = new URLSearchParams({
    response_type: 'code',
    client_id: params.clientId.trim(),
    redirect_uri: params.redirectUri.trim(),
    state: params.state,
  });
  return `${UPSTOX_AUTHORIZE_URL}?${qs.toString()}`;
}

export async function exchangeUpstoxAuthCode(params: {
  code: string;
  clientId: string;
  secretKey: string;
  redirectUri: string;
}): Promise<{ accessToken: string; profileName?: string; fyId?: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const body = new URLSearchParams({
      code: params.code,
      client_id: params.clientId.trim(),
      client_secret: params.secretKey.trim(),
      redirect_uri: params.redirectUri.trim(),
      grant_type: 'authorization_code',
    });

    const res = await fetch(UPSTOX_TOKEN_URL, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
    });

    const json = (await res.json().catch(() => null)) as {
      access_token?: string;
      user_name?: string;
      user_id?: string;
      errors?: Array<{ message?: string }>;
      message?: string;
    } | null;

    if (!res.ok || !json?.access_token) {
      const errDetail = json?.errors?.[0]?.message || json?.message || 'Upstox rejected the authorization code.';
      throw new Error(errDetail);
    }

    return {
      accessToken: json.access_token,
      profileName: typeof json.user_name === 'string' ? json.user_name : undefined,
      fyId: typeof json.user_id === 'string' ? json.user_id : undefined,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function verifyBrokerAccessToken(params: {
  broker: SupportedBrokerId;
  clientId: string;
  clientCode?: string;
  accessToken: string;
}): Promise<{ verified: boolean; profileName?: string; fyId?: string; note?: string }> {
  const { broker, clientId, accessToken } = params;
  if (!accessToken.trim()) {
    return { verified: false, note: 'Credentials saved. Complete OAuth login or add a token to activate live broker streaming.' };
  }

  if (broker === 'FYERS') {
    const check = await verifyFyersAccessToken(clientId, accessToken);
    return {
      verified: check.ok,
      profileName: check.profileName,
      fyId: check.fyId,
      note: check.ok ? 'Verified live with Fyers API v3.' : check.error,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    if (broker === 'UPSTOX') {
      const res = await fetch(UPSTOX_PROFILE_URL, {
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${accessToken.trim()}`,
          Accept: 'application/json',
        },
      });
      const json = (await res.json().catch(() => null)) as {
        status?: string;
        data?: { user_name?: string; user_id?: string };
      } | null;
      if (res.ok && json?.status === 'success') {
        return {
          verified: true,
          profileName: json.data?.user_name,
          fyId: json.data?.user_id,
          note: 'Verified live with Upstox API.',
        };
      }
      return { verified: false, note: 'Saved token. Upstox rejected profile check (may need fresh daily login).' };
    }

    if (broker === 'ANGEL_ONE') {
      const res = await fetch(ANGEL_PROFILE_URL, {
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${accessToken.trim()}`,
          'X-PrivateKey': clientId.trim(),
          'X-UserType': 'USER',
          'X-SourceID': 'WEB',
          Accept: 'application/json',
        },
      });
      const json = (await res.json().catch(() => null)) as {
        status?: boolean;
        data?: { name?: string; clientcode?: string };
      } | null;
      if (res.ok && json?.status) {
        return {
          verified: true,
          profileName: json.data?.name,
          fyId: json.data?.clientcode ?? params.clientCode,
          note: 'Verified live with Angel One SmartAPI.',
        };
      }
      return { verified: false, note: 'Saved token. Angel One SmartAPI did not verify (check daily JWT token).' };
    }

    if (broker === 'DHAN') {
      const res = await fetch(DHAN_PROFILE_URL, {
        signal: controller.signal,
        headers: {
          'access-token': accessToken.trim(),
          'client-id': clientId.trim(),
          Accept: 'application/json',
        },
      });
      const json = (await res.json().catch(() => null)) as {
        dhanClientId?: string;
        tokenValidity?: string;
      } | null;
      if (res.ok && json?.dhanClientId) {
        return {
          verified: true,
          profileName: `Dhan ${json.dhanClientId}`,
          fyId: json.dhanClientId,
          note: 'Verified live with DhanHQ v2.',
        };
      }
      return { verified: false, note: 'Saved token. DhanHQ did not verify (check 24h access token).' };
    }
  } catch {
    return {
      verified: false,
      note: 'Saved securely to your account. Live verification could not reach the broker endpoint right now.',
    };
  } finally {
    clearTimeout(timer);
  }

  return { verified: false };
}

const UPSTOX_INDEX_KEY_MAP: Record<string, string> = {
  NIFTY: 'NSE_INDEX|Nifty 50',
  BANKNIFTY: 'NSE_INDEX|Nifty Bank',
  INDIAVIX: 'NSE_INDEX|India VIX',
};

export async function fetchUserBrokerCandles(
  record: UserBrokerRecord | null | undefined,
  symbol: string,
  interval: string
): Promise<{ candles: OhlcBar[]; source: string } | null> {
  if (!record || !record.accessToken || !record.clientId) return null;

  if (record.broker === 'FYERS') {
    const bars = await fetchFyersHistoryCandles(symbol, interval, 'EQ', {
      clientId: record.clientId,
      accessToken: record.accessToken,
    });
    if (bars && bars.length >= 20) {
      return { candles: bars, source: 'NSE_FYERS_LIVE' };
    }
  }

  return null;
}

export async function fetchUserBrokerQuotesBatch(
  record: UserBrokerRecord | null | undefined,
  symbols: string[],
  yahooLookup: (symbol: string) => string
): Promise<LiveQuoteTick[]> {
  if (!record || !record.accessToken || !record.clientId || symbols.length === 0) return [];

  if (record.broker === 'FYERS') {
    return fetchFyersQuotesBatch(symbols, yahooLookup, {
      clientId: record.clientId,
      accessToken: record.accessToken,
    });
  }

  if (record.broker === 'UPSTOX') {
    const keys: Array<{ sym: string; key: string }> = [];
    for (const raw of symbols) {
      const s = raw.toUpperCase().trim();
      if (UPSTOX_INDEX_KEY_MAP[s]) {
        keys.push({ sym: s, key: UPSTOX_INDEX_KEY_MAP[s] });
      }
    }
    if (keys.length === 0) return [];

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const qs = new URLSearchParams({
        instrument_key: keys.map((k) => k.key).join(','),
      });
      const res = await fetch(`${UPSTOX_LTP_URL}?${qs.toString()}`, {
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${record.accessToken}`,
          Accept: 'application/json',
        },
      });
      if (!res.ok) return [];
      const json = (await res.json().catch(() => null)) as {
        status?: string;
        data?: Record<string, { last_price?: number }>;
      } | null;
      if (json?.status !== 'success' || !json.data) return [];

      const now = Date.now();
      const ticks: LiveQuoteTick[] = [];
      for (const item of keys) {
        const altKey = item.key.replace('|', ':');
        const entry = json.data[item.key] ?? json.data[altKey];
        const ltp = entry?.last_price;
        if (typeof ltp !== 'number' || !Number.isFinite(ltp) || ltp <= 0) continue;
        ticks.push({
          symbol: item.sym,
          yahooSymbol: yahooLookup(item.sym),
          price: Number(ltp.toFixed(2)),
          prevClose: Number(ltp.toFixed(2)),
          change: 0,
          changePct: 0,
          timestampMs: now,
          source: 'YAHOO_QUOTE_POLL',
        });
      }
      return ticks;
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  return [];
}

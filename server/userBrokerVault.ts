import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { normalizeFyersToken } from '../src/engine/fyers';

export type SupportedBrokerId = 'FYERS' | 'UPSTOX' | 'ANGEL_ONE' | 'DHAN';

export const SUPPORTED_BROKERS: SupportedBrokerId[] = ['FYERS', 'UPSTOX', 'ANGEL_ONE', 'DHAN'];

export interface UserBrokerRecord {
  userId: string;
  broker: SupportedBrokerId;
  clientId: string; // Fyers App ID (XXXX-100), Upstox API Key, Angel One API Key, Dhan Client ID
  secretKey?: string; // Fyers Secret Key, Upstox API Secret
  clientCode?: string; // Angel One Client Code (optional for others)
  accessToken?: string; // Daily / active broker access token (JWT / bearer)
  profileName?: string;
  fyId?: string;
  autoConnect: boolean;
  tokenSavedAt?: number;
  updatedAt: number;
}

export interface PublicUserBrokerSummary {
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
}

interface EncryptedVaultFile {
  version: 1;
  saltHex: string;
  ivHex: string;
  authTagHex: string;
  ciphertextB64: string;
}

const DEFAULT_VAULT_DIR = path.resolve(process.cwd(), 'data');
const DEFAULT_VAULT_FILE = path.join(DEFAULT_VAULT_DIR, 'user-brokers.enc.json');
const DEFAULT_KEY_FILE = path.join(DEFAULT_VAULT_DIR, '.vault-key');

export function normalizeBrokerUserId(userId: string): string {
  return userId.trim().toLowerCase();
}

export function isSupportedBroker(value: unknown): value is SupportedBrokerId {
  return typeof value === 'string' && SUPPORTED_BROKERS.includes(value as SupportedBrokerId);
}

export function maskIdentifier(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 6) return `${trimmed.slice(0, 2)}•••`;
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
}

/**
 * Indian brokers (Fyers, Upstox, Angel One, Dhan) invalidate daily tokens
 * around 3:30–6:30 AM IST. Treat tokens saved < 20h ago (or same IST trading day)
 * as likely fresh while keeping saved credentials permanently.
 */
export function isTokenLikelyFresh(tokenSavedAt: number | undefined, nowMs = Date.now()): boolean {
  if (!tokenSavedAt || !Number.isFinite(tokenSavedAt)) return false;
  const ageMs = nowMs - tokenSavedAt;
  if (ageMs < 0 || ageMs > 22 * 60 * 60 * 1000) return false;
  return true;
}

export function toPublicBrokerSummary(
  record: UserBrokerRecord | null | undefined,
  nowMs = Date.now()
): PublicUserBrokerSummary {
  if (!record) {
    return {
      configured: false,
      broker: null,
      clientId: '',
      clientIdMasked: '',
      hasSecretKey: false,
      hasAccessToken: false,
      tokenLikelyFresh: false,
      autoConnect: true,
    };
  }

  return {
    configured: Boolean(record.clientId),
    broker: record.broker,
    clientId: record.clientId,
    clientIdMasked: maskIdentifier(record.clientId),
    clientCode: record.clientCode,
    hasSecretKey: Boolean(record.secretKey && record.secretKey.trim().length > 0),
    hasAccessToken: Boolean(record.accessToken && record.accessToken.trim().length > 0),
    tokenLikelyFresh:
      Boolean(record.accessToken && record.accessToken.trim().length > 0) &&
      isTokenLikelyFresh(record.tokenSavedAt, nowMs),
    profileName: record.profileName,
    fyId: record.fyId,
    autoConnect: record.autoConnect,
    tokenSavedAt: record.tokenSavedAt,
    updatedAt: record.updatedAt,
  };
}

export class EncryptedUserBrokerVault {
  private readonly vaultFilePath: string;
  private readonly masterSecret: string;
  private readonly records = new Map<string, UserBrokerRecord>();

  constructor(options?: { vaultFilePath?: string; masterSecret?: string }) {
    const configuredPath = (process.env['BROKER_VAULT_PATH'] ?? '').trim();
    this.vaultFilePath = options?.vaultFilePath || configuredPath || DEFAULT_VAULT_FILE;
    this.masterSecret = this.resolveMasterSecret(options?.masterSecret);
    this.loadFromDisk();
  }

  private resolveMasterSecret(overrideSecret?: string): string {
    if (overrideSecret && overrideSecret.trim().length >= 16) {
      return overrideSecret.trim();
    }
    const envSecret =
      (process.env['BROKER_VAULT_SECRET'] ?? '').trim() ||
      (process.env['SESSION_SECRET'] ?? '').trim();
    if (envSecret.length >= 16) {
      return envSecret;
    }

    // Persist a generated high-entropy key with 0600 permissions inside the vault directory
    // so local dev/preview restarts keep saved encrypted broker configs readable.
    const dir = path.dirname(this.vaultFilePath);
    const keyFile = path.join(dir, path.basename(DEFAULT_KEY_FILE));
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (fs.existsSync(keyFile)) {
        const existing = fs.readFileSync(keyFile, 'utf8').trim();
        if (existing.length >= 32) return existing;
      }
      const generated = crypto.randomBytes(32).toString('hex');
      fs.writeFileSync(keyFile, generated, { encoding: 'utf8', mode: 0o600 });
      return generated;
    } catch {
      return crypto.randomBytes(32).toString('hex');
    }
  }

  private deriveKey(salt: Buffer): Buffer {
    return crypto.scryptSync(this.masterSecret, salt, 32);
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.vaultFilePath)) return;
      const raw = fs.readFileSync(this.vaultFilePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<EncryptedVaultFile>;
      if (
        parsed.version !== 1 ||
        typeof parsed.saltHex !== 'string' ||
        typeof parsed.ivHex !== 'string' ||
        typeof parsed.authTagHex !== 'string' ||
        typeof parsed.ciphertextB64 !== 'string'
      ) {
        return;
      }

      const key = this.deriveKey(Buffer.from(parsed.saltHex, 'hex'));
      const decipher = crypto.createDecipheriv(
        'aes-256-gcm',
        key,
        Buffer.from(parsed.ivHex, 'hex')
      );
      decipher.setAuthTag(Buffer.from(parsed.authTagHex, 'hex'));
      const decrypted = Buffer.concat([
        decipher.update(Buffer.from(parsed.ciphertextB64, 'base64')),
        decipher.final(),
      ]).toString('utf8');

      const mapObj = JSON.parse(decrypted) as Record<string, UserBrokerRecord>;
      this.records.clear();
      for (const [k, rec] of Object.entries(mapObj)) {
        if (rec && typeof rec.userId === 'string' && isSupportedBroker(rec.broker)) {
          this.records.set(normalizeBrokerUserId(k), rec);
        }
      }
    } catch {
      // Corrupt or different-key vault file: start clean in memory without crashing server
      this.records.clear();
    }
  }

  private saveToDisk(): void {
    const dir = path.dirname(this.vaultFilePath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

    const payload = JSON.stringify(Object.fromEntries(this.records.entries()));
    const salt = crypto.randomBytes(16);
    const iv = crypto.randomBytes(12);
    const key = this.deriveKey(salt);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();

    const envelope: EncryptedVaultFile = {
      version: 1,
      saltHex: salt.toString('hex'),
      ivHex: iv.toString('hex'),
      authTagHex: authTag.toString('hex'),
      ciphertextB64: ciphertext.toString('base64'),
    };

    const tmpPath = `${this.vaultFilePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(envelope), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, this.vaultFilePath);
  }

  public getUserBroker(userId: string): UserBrokerRecord | null {
    const key = normalizeBrokerUserId(userId);
    if (!key) return null;
    const rec = this.records.get(key);
    return rec ? { ...rec } : null;
  }

  public upsertUserBroker(
    userId: string,
    input: {
      broker: SupportedBrokerId;
      clientId: string;
      secretKey?: string;
      clientCode?: string;
      accessToken?: string;
      profileName?: string;
      fyId?: string;
      autoConnect?: boolean;
      clearAccessToken?: boolean;
    }
  ): UserBrokerRecord {
    const key = normalizeBrokerUserId(userId);
    if (!key) throw new Error('Valid userId is required.');

    const existing = this.records.get(key);
    const sameBroker = existing && existing.broker === input.broker;
    const now = Date.now();

    const nextSecret =
      typeof input.secretKey === 'string' && input.secretKey.trim().length > 0
        ? input.secretKey.trim()
        : sameBroker
          ? existing?.secretKey
          : undefined;

    const rawToken =
      typeof input.accessToken === 'string' && input.accessToken.trim().length > 0
        ? input.broker === 'FYERS'
          ? normalizeFyersToken(input.clientId, input.accessToken)
          : input.accessToken.replace(/^bearer\s+/i, '').trim()
        : undefined;

    const nextToken = input.clearAccessToken
      ? undefined
      : rawToken
        ? rawToken
        : sameBroker
          ? existing?.accessToken
          : undefined;

    const tokenChanged = Boolean(rawToken && rawToken !== existing?.accessToken);

    const nextRecord: UserBrokerRecord = {
      userId: key,
      broker: input.broker,
      clientId: input.clientId.trim(),
      secretKey: nextSecret,
      clientCode:
        typeof input.clientCode === 'string' && input.clientCode.trim().length > 0
          ? input.clientCode.trim()
          : sameBroker
            ? existing?.clientCode
            : undefined,
      accessToken: nextToken,
      profileName:
        typeof input.profileName === 'string' && input.profileName.trim().length > 0
          ? input.profileName.trim()
          : sameBroker
            ? existing?.profileName
            : undefined,
      fyId:
        typeof input.fyId === 'string' && input.fyId.trim().length > 0
          ? input.fyId.trim()
          : sameBroker
            ? existing?.fyId
            : undefined,
      autoConnect: input.autoConnect ?? existing?.autoConnect ?? true,
      tokenSavedAt: input.clearAccessToken
        ? undefined
        : tokenChanged
          ? now
          : nextToken
            ? existing?.tokenSavedAt ?? now
            : undefined,
      updatedAt: now,
    };

    this.records.set(key, nextRecord);
    this.saveToDisk();
    return { ...nextRecord };
  }

  public updateUserToken(
    userId: string,
    patch: { accessToken: string; profileName?: string; fyId?: string }
  ): UserBrokerRecord | null {
    const key = normalizeBrokerUserId(userId);
    const existing = this.records.get(key);
    if (!existing) return null;
    return this.upsertUserBroker(userId, {
      broker: existing.broker,
      clientId: existing.clientId,
      accessToken: patch.accessToken,
      profileName: patch.profileName,
      fyId: patch.fyId,
    });
  }

  public clearUserToken(userId: string): void {
    const key = normalizeBrokerUserId(userId);
    const existing = this.records.get(key);
    if (!existing) return;
    this.upsertUserBroker(userId, {
      broker: existing.broker,
      clientId: existing.clientId,
      clearAccessToken: true,
    });
  }

  public deleteUserBroker(userId: string): boolean {
    const key = normalizeBrokerUserId(userId);
    const deleted = this.records.delete(key);
    if (deleted) {
      this.saveToDisk();
    }
    return deleted;
  }

  public listActiveBrokerUsers(): UserBrokerRecord[] {
    return Array.from(this.records.values())
      .filter((r) => Boolean(r.accessToken))
      .map((r) => ({ ...r }));
  }
}

export interface BrokerRuntimeStatus {
  lastError?: string;
  lastErrorAt?: number;
  lastLiveAt?: number;
  lastFeedSource?: string;
  liveSymbolsCount?: number;
}

const globalVaultStore = globalThis as typeof globalThis & {
  __marketAiUserBrokerVault?: EncryptedUserBrokerVault;
  __marketAiBrokerRuntimeStatus?: Map<string, BrokerRuntimeStatus>;
};

export function getUserBrokerVault(): EncryptedUserBrokerVault {
  if (!globalVaultStore.__marketAiUserBrokerVault) {
    globalVaultStore.__marketAiUserBrokerVault = new EncryptedUserBrokerVault();
  }
  return globalVaultStore.__marketAiUserBrokerVault;
}

function getRuntimeStatusMap(): Map<string, BrokerRuntimeStatus> {
  if (!globalVaultStore.__marketAiBrokerRuntimeStatus) {
    globalVaultStore.__marketAiBrokerRuntimeStatus = new Map<string, BrokerRuntimeStatus>();
  }
  return globalVaultStore.__marketAiBrokerRuntimeStatus;
}

export function setBrokerRuntimeStatus(userId: string, patch: Partial<BrokerRuntimeStatus>): void {
  const key = normalizeBrokerUserId(userId);
  if (!key) return;
  const map = getRuntimeStatusMap();
  const prev = map.get(key) ?? {};
  map.set(key, { ...prev, ...patch });
}

export function clearBrokerRuntimeError(userId: string): void {
  const key = normalizeBrokerUserId(userId);
  if (!key) return;
  const map = getRuntimeStatusMap();
  const prev = map.get(key);
  if (!prev) return;
  map.set(key, { ...prev, lastError: undefined, lastErrorAt: undefined });
}

export function resetBrokerRuntimeStatus(userId: string): void {
  const key = normalizeBrokerUserId(userId);
  if (!key) return;
  getRuntimeStatusMap().delete(key);
}

export function getBrokerRuntimeStatus(userId: string): BrokerRuntimeStatus {
  const key = normalizeBrokerUserId(userId);
  if (!key) return {};
  return { ...(getRuntimeStatusMap().get(key) ?? {}) };
}

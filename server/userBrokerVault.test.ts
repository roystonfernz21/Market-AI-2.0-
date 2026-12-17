import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  EncryptedUserBrokerVault,
  isTokenLikelyFresh,
  maskIdentifier,
  toPublicBrokerSummary,
} from './userBrokerVault';

test('EncryptedUserBrokerVault encrypts secrets at rest and persists across reloads', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'broker-vault-test-'));
  const vaultFile = path.join(tmpDir, 'brokers.enc.json');
  const secret = 'test-master-secret-key-for-aes-256-gcm-encryption';

  try {
    const vault1 = new EncryptedUserBrokerVault({ vaultFilePath: vaultFile, masterSecret: secret });
    vault1.upsertUserBroker('Roystonfernandes21@gmail.com', {
      broker: 'FYERS',
      clientId: 'AB1234CD-100',
      secretKey: 'SUPER_SECRET_FYERS_KEY_999',
      accessToken: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig',
      profileName: 'Royston F',
    });

    // Ensure disk file contains zero plaintext secrets or tokens
    const rawOnDisk = fs.readFileSync(vaultFile, 'utf8');
    assert.equal(rawOnDisk.includes('SUPER_SECRET_FYERS_KEY_999'), false);
    assert.equal(rawOnDisk.includes('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'), false);
    assert.equal(rawOnDisk.includes('AB1234CD-100'), false);

    // Reload from disk in a fresh instance
    const vault2 = new EncryptedUserBrokerVault({ vaultFilePath: vaultFile, masterSecret: secret });
    const loaded = vault2.getUserBroker('roystonfernandes21@gmail.com');
    assert.ok(loaded);
    assert.equal(loaded.broker, 'FYERS');
    assert.equal(loaded.clientId, 'AB1234CD-100');
    assert.equal(loaded.secretKey, 'SUPER_SECRET_FYERS_KEY_999');
    assert.equal(loaded.accessToken, 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig');
    assert.equal(loaded.profileName, 'Royston F');

    // Public summary never leaks secrets or access tokens
    const summary = toPublicBrokerSummary(loaded);
    assert.equal(summary.configured, true);
    assert.equal(summary.hasSecretKey, true);
    assert.equal(summary.hasAccessToken, true);
    assert.equal(summary.tokenLikelyFresh, true);
    assert.equal(summary.clientIdMasked, maskIdentifier('AB1234CD-100'));
    assert.equal('secretKey' in summary, false);
    assert.equal('accessToken' in summary, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('EncryptedUserBrokerVault isolates users and preserves existing secrets on partial updates', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'broker-vault-iso-'));
  const vaultFile = path.join(tmpDir, 'brokers.enc.json');
  const secret = 'another-strong-secret-key-for-unit-testing-12345';

  try {
    const vault = new EncryptedUserBrokerVault({ vaultFilePath: vaultFile, masterSecret: secret });
    vault.upsertUserBroker('userA@example.com', {
      broker: 'FYERS',
      clientId: 'USERA-100',
      secretKey: 'USERA_SECRET',
      accessToken: 'USERA_TOKEN',
    });
    vault.upsertUserBroker('userB@example.com', {
      broker: 'UPSTOX',
      clientId: 'USERB_API_KEY',
      secretKey: 'USERB_SECRET',
      accessToken: 'USERB_TOKEN',
    });

    // Strict per-user isolation
    assert.equal(vault.getUserBroker('userA@example.com')?.broker, 'FYERS');
    assert.equal(vault.getUserBroker('userB@example.com')?.broker, 'UPSTOX');
    assert.equal(vault.getUserBroker('admin')?.broker, undefined);

    // Updating userA without re-entering secretKey preserves existing secretKey & accessToken
    vault.upsertUserBroker('userA@example.com', {
      broker: 'FYERS',
      clientId: 'USERA-100',
      profileName: 'Updated Name',
    });
    const afterUpdate = vault.getUserBroker('userA@example.com');
    assert.equal(afterUpdate?.secretKey, 'USERA_SECRET');
    assert.equal(afterUpdate?.accessToken, 'USERA_TOKEN');
    assert.equal(afterUpdate?.profileName, 'Updated Name');

    // Delete userA does not affect userB
    assert.equal(vault.deleteUserBroker('userA@example.com'), true);
    assert.equal(vault.getUserBroker('userA@example.com'), null);
    assert.equal(vault.getUserBroker('userB@example.com')?.clientId, 'USERB_API_KEY');

    // Token freshness check
    assert.equal(isTokenLikelyFresh(Date.now() - 2 * 3600_000), true);
    assert.equal(isTokenLikelyFresh(Date.now() - 30 * 3600_000), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

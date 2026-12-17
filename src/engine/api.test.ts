import test from 'node:test';
import assert from 'node:assert/strict';
import {
  apiUrl,
  formatNetworkErrorMessage,
  isNetworkFetchError,
  resolveBrokerCallbackUrl,
} from './api';

test('apiUrl trims trailing slashes and ensures single leading slash', () => {
  assert.equal(
    apiUrl('/api/broker/config', 'https://marketlab-api-roystonfernz21-f37i.onrender.com/'),
    'https://marketlab-api-roystonfernz21-f37i.onrender.com/api/broker/config'
  );
  assert.equal(apiUrl('api/broker/config', ''), '/api/broker/config');
});

test('resolveBrokerCallbackUrl prefers remote API origin over stale localhost redirectUri', () => {
  assert.equal(
    resolveBrokerCallbackUrl(
      'http://localhost:3000/auth/callback',
      'https://marketlab-api-roystonfernz21-f37i.onrender.com',
      'https://roystonfernz21.github.io'
    ),
    'https://marketlab-api-roystonfernz21-f37i.onrender.com/auth/callback'
  );
  assert.equal(
    resolveBrokerCallbackUrl(
      'https://custom.api.example.com/auth/callback',
      'https://marketlab-api-roystonfernz21-f37i.onrender.com',
      'https://roystonfernz21.github.io'
    ),
    'https://custom.api.example.com/auth/callback'
  );
  assert.equal(
    resolveBrokerCallbackUrl(undefined, '', 'http://localhost:3000'),
    'http://localhost:3000/auth/callback'
  );
});

test('isNetworkFetchError & formatNetworkErrorMessage translate cryptic Failed to fetch', () => {
  const err = new TypeError('Failed to fetch');
  assert.equal(isNetworkFetchError(err), true);
  assert.equal(isNetworkFetchError(new Error('Invalid ID')), false);

  const msg = formatNetworkErrorMessage(
    err,
    'Unable to save broker details.',
    'https://marketlab-api-roystonfernz21-f37i.onrender.com'
  );
  assert.match(msg, /marketlab-api-roystonfernz21-f37i\.onrender\.com/i);
  assert.match(msg, /10–15 seconds/i);
});

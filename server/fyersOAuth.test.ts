import test from 'node:test';
import assert from 'node:assert/strict';
import {
  consumeFyersOAuthLaunch,
  consumeFyersOAuthState,
  createFyersOAuthLaunch,
  createFyersOAuthState,
  getAppUrl,
  getFyersRedirectUri,
} from './fyersOAuth';

test('getAppUrl and getFyersRedirectUri fall back cleanly to RENDER_EXTERNAL_URL or request origin', () => {
  const prevAppUrl = process.env['APP_URL'];
  const prevRenderUrl = process.env['RENDER_EXTERNAL_URL'];
  const prevRedirect = process.env['FYERS_REDIRECT_URI'];

  try {
    delete process.env['APP_URL'];
    delete process.env['FYERS_REDIRECT_URI'];
    process.env['RENDER_EXTERNAL_URL'] = 'https://marketlab-api-roystonfernz21-f37i.onrender.com/';

    assert.equal(getAppUrl(), 'https://marketlab-api-roystonfernz21-f37i.onrender.com');
    assert.equal(
      getFyersRedirectUri(),
      'https://marketlab-api-roystonfernz21-f37i.onrender.com/auth/callback'
    );

    delete process.env['RENDER_EXTERNAL_URL'];
    assert.equal(
      getFyersRedirectUri('https://example-api.onrender.com'),
      'https://example-api.onrender.com/auth/callback'
    );
  } finally {
    if (prevAppUrl !== undefined) process.env['APP_URL'] = prevAppUrl;
    else delete process.env['APP_URL'];
    if (prevRenderUrl !== undefined) process.env['RENDER_EXTERNAL_URL'] = prevRenderUrl;
    else delete process.env['RENDER_EXTERNAL_URL'];
    if (prevRedirect !== undefined) process.env['FYERS_REDIRECT_URI'] = prevRedirect;
    else delete process.env['FYERS_REDIRECT_URI'];
  }
});

test('createFyersOAuthLaunch issues single-use token bound to state nonce', () => {
  const { state, nonce } = createFyersOAuthState({
    openerOrigin: 'https://roystonfernz21.github.io',
    redirectUri: 'https://marketlab-api-roystonfernz21-f37i.onrender.com/auth/callback',
    userId: 'Roystonfernandes21@gmail.com',
    broker: 'FYERS',
    clientId: 'ABCD1234-100',
    secretKey: 'secret-123',
  });

  const launchToken = createFyersOAuthLaunch({
    authorizeUrl: `https://api-t1.fyers.in/api/v3/generate-authcode?state=${state}`,
    nonce,
    openerOrigin: 'https://roystonfernz21.github.io',
    provider: 'FYERS',
  });

  const consumedLaunch = consumeFyersOAuthLaunch(launchToken);
  assert.ok(consumedLaunch);
  assert.equal(consumedLaunch.nonce, nonce);
  assert.equal(consumeFyersOAuthLaunch(launchToken), null);

  const stateCheck = consumeFyersOAuthState(state, consumedLaunch.nonce);
  assert.equal(stateCheck.valid, true);
  assert.equal(stateCheck.openerOrigin, 'https://roystonfernz21.github.io');
  assert.equal(stateCheck.userId, 'Roystonfernandes21@gmail.com');
  assert.equal(consumeFyersOAuthState(state, consumedLaunch.nonce).valid, false);
});

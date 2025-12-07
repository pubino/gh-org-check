/**
 * Tests for GitHub App authentication module
 */

const { describe, it, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

// Generate a test RSA key pair for testing
const { privateKey: testPrivateKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' }
});

const originalFetch = global.fetch;

function mockFetch(responses) {
  let callIndex = 0;
  global.fetch = mock.fn(async (url) => {
    const response = responses[callIndex] || responses[responses.length - 1];
    callIndex++;
    return {
      status: response.status,
      text: async () => JSON.stringify(response.body || {}),
      json: async () => response.body || {}
    };
  });
}

describe('createAppJWT', () => {
  let githubApp;

  beforeEach(() => {
    delete require.cache[require.resolve('./github-app')];
    githubApp = require('./github-app');
  });

  it('should create a valid JWT structure', () => {
    const jwt = githubApp.createAppJWT('12345', testPrivateKey);

    // JWT should have 3 parts separated by dots
    const parts = jwt.split('.');
    assert.strictEqual(parts.length, 3);

    // Decode header
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
    assert.strictEqual(header.alg, 'RS256');
    assert.strictEqual(header.typ, 'JWT');

    // Decode payload
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
    assert.strictEqual(payload.iss, '12345');
    assert.ok(payload.iat);
    assert.ok(payload.exp);
    assert.ok(payload.exp > payload.iat);
  });

  it('should set expiration to 10 minutes', () => {
    const jwt = githubApp.createAppJWT('12345', testPrivateKey);
    const parts = jwt.split('.');
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString());

    // exp should be ~10 minutes after iat (accounting for the 60s backdate)
    const diff = payload.exp - payload.iat;
    assert.ok(diff >= 600 && diff <= 660); // 10-11 minutes
  });
});

describe('parsePrivateKey', () => {
  let githubApp;

  beforeEach(() => {
    delete require.cache[require.resolve('./github-app')];
    githubApp = require('./github-app');
  });

  it('should return PEM key as-is', () => {
    const result = githubApp.parsePrivateKey(testPrivateKey);
    assert.strictEqual(result, testPrivateKey);
  });

  it('should decode base64-encoded PEM key', () => {
    const encoded = Buffer.from(testPrivateKey).toString('base64');
    const result = githubApp.parsePrivateKey(encoded);
    assert.strictEqual(result, testPrivateKey);
  });

  it('should handle escaped newlines', () => {
    const escaped = testPrivateKey.replace(/\n/g, '\\n');
    const result = githubApp.parsePrivateKey(escaped);
    assert.strictEqual(result, testPrivateKey);
  });

  it('should return null for invalid input', () => {
    assert.strictEqual(githubApp.parsePrivateKey(null), null);
    assert.strictEqual(githubApp.parsePrivateKey(''), null);
    assert.strictEqual(githubApp.parsePrivateKey('not-a-key'), null);
  });
});

describe('getInstallationId', () => {
  let githubApp;

  beforeEach(() => {
    delete require.cache[require.resolve('./github-app')];
    githubApp = require('./github-app');
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('should return installation ID on success', async () => {
    mockFetch([{ status: 200, body: { id: 123456 } }]);

    const result = await githubApp.getInstallationId('test-org', 'fake-jwt');

    assert.strictEqual(result.installationId, 123456);
    assert.strictEqual(result.error, undefined);
  });

  it('should return error when app not installed', async () => {
    mockFetch([{ status: 404 }]);

    const result = await githubApp.getInstallationId('test-org', 'fake-jwt');

    assert.strictEqual(result.installationId, null);
    assert.ok(result.error.includes('not installed'));
  });

  it('should handle API errors', async () => {
    mockFetch([{ status: 500 }]);

    const result = await githubApp.getInstallationId('test-org', 'fake-jwt');

    assert.strictEqual(result.installationId, null);
    assert.ok(result.error);
  });
});

describe('createInstallationToken', () => {
  let githubApp;

  beforeEach(() => {
    delete require.cache[require.resolve('./github-app')];
    githubApp = require('./github-app');
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('should return token on success', async () => {
    const expiresAt = new Date(Date.now() + 3600000).toISOString();
    mockFetch([{
      status: 201,
      body: { token: 'ghs_test_token', expires_at: expiresAt }
    }]);

    const result = await githubApp.createInstallationToken(123456, 'fake-jwt');

    assert.strictEqual(result.token, 'ghs_test_token');
    assert.ok(result.expiresAt instanceof Date);
    assert.strictEqual(result.error, undefined);
  });

  it('should handle token creation failure', async () => {
    mockFetch([{ status: 401 }]);

    const result = await githubApp.createInstallationToken(123456, 'fake-jwt');

    assert.strictEqual(result.token, null);
    assert.ok(result.error);
  });
});

describe('getInstallationToken', () => {
  let githubApp;

  beforeEach(() => {
    delete require.cache[require.resolve('./github-app')];
    githubApp = require('./github-app');
    githubApp.clearTokenCache();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('should return error when appId not configured', async () => {
    const result = await githubApp.getInstallationToken({
      appId: null,
      privateKey: testPrivateKey,
      org: 'test-org'
    });

    assert.strictEqual(result.token, null);
    assert.ok(result.error.includes('APP_ID'));
  });

  it('should return error when privateKey not configured', async () => {
    const result = await githubApp.getInstallationToken({
      appId: '12345',
      privateKey: null,
      org: 'test-org'
    });

    assert.strictEqual(result.token, null);
    assert.ok(result.error.includes('PRIVATE_KEY'));
  });

  it('should return error when org not configured', async () => {
    const result = await githubApp.getInstallationToken({
      appId: '12345',
      privateKey: testPrivateKey,
      org: null
    });

    assert.strictEqual(result.token, null);
    assert.ok(result.error.includes('ORG'));
  });

  it('should fetch and cache token on success', async () => {
    const expiresAt = new Date(Date.now() + 3600000).toISOString();
    mockFetch([
      { status: 200, body: { id: 123456 } },
      { status: 201, body: { token: 'ghs_cached_token', expires_at: expiresAt } }
    ]);

    const result = await githubApp.getInstallationToken({
      appId: '12345',
      privateKey: testPrivateKey,
      org: 'test-org'
    });

    assert.strictEqual(result.token, 'ghs_cached_token');
  });

  it('should return cached token when not expired', async () => {
    const expiresAt = new Date(Date.now() + 3600000).toISOString();

    // First call - fetches token
    mockFetch([
      { status: 200, body: { id: 123456 } },
      { status: 201, body: { token: 'ghs_first_token', expires_at: expiresAt } }
    ]);

    const result1 = await githubApp.getInstallationToken({
      appId: '12345',
      privateKey: testPrivateKey,
      org: 'test-org'
    });

    // Second call - should use cache (mock would fail if called)
    mockFetch([{ status: 500 }]); // Would fail if not cached

    const result2 = await githubApp.getInstallationToken({
      appId: '12345',
      privateKey: testPrivateKey,
      org: 'test-org'
    });

    assert.strictEqual(result1.token, 'ghs_first_token');
    assert.strictEqual(result2.token, 'ghs_first_token');
  });
});

describe('clearTokenCache', () => {
  let githubApp;

  beforeEach(() => {
    delete require.cache[require.resolve('./github-app')];
    githubApp = require('./github-app');
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('should clear the token cache', async () => {
    const expiresAt = new Date(Date.now() + 3600000).toISOString();

    // First call - fetches and caches token
    mockFetch([
      { status: 200, body: { id: 123456 } },
      { status: 201, body: { token: 'ghs_first', expires_at: expiresAt } }
    ]);

    await githubApp.getInstallationToken({
      appId: '12345',
      privateKey: testPrivateKey,
      org: 'test-org'
    });

    // Clear cache
    githubApp.clearTokenCache();

    // Second call - should fetch new token
    mockFetch([
      { status: 200, body: { id: 123456 } },
      { status: 201, body: { token: 'ghs_second', expires_at: expiresAt } }
    ]);

    const result = await githubApp.getInstallationToken({
      appId: '12345',
      privateKey: testPrivateKey,
      org: 'test-org'
    });

    assert.strictEqual(result.token, 'ghs_second');
  });
});

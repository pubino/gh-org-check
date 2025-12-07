/**
 * Tests for server handlers
 */

const { describe, it, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert');

// Store original fetch and env
const originalFetch = global.fetch;
const originalEnv = { ...process.env };

function mockFetch(responses) {
  let callIndex = 0;
  global.fetch = mock.fn(async () => {
    const response = responses[callIndex] || responses[responses.length - 1];
    callIndex++;
    return {
      status: response.status,
      text: async () => JSON.stringify(response.body || {}),
      json: async () => response.body || {}
    };
  });
}

describe('handleVerification', () => {
  let server;

  beforeEach(() => {
    // Set up test environment
    process.env.GITHUB_TOKEN = 'test-token';
    process.env.GITHUB_ORG = 'test-org';
    process.env.API_SECRET = 'test-secret';
    process.env.REQUIRE_PUBLIC_MEMBERSHIP = 'false';

    // Clear module cache
    delete require.cache[require.resolve('./server')];
    delete require.cache[require.resolve('./github')];
    server = require('./server');
  });

  afterEach(() => {
    global.fetch = originalFetch;
    process.env = { ...originalEnv };
  });

  it('should return 401 for invalid API secret', async () => {
    const result = await server.handleVerification({
      username: 'testuser',
      secret: 'wrong-secret'
    });

    assert.strictEqual(result.statusCode, 401);
    assert.ok(result.body.error.includes('Unauthorized'));
  });

  it('should return 401 for missing API secret', async () => {
    const result = await server.handleVerification({
      username: 'testuser'
    });

    assert.strictEqual(result.statusCode, 401);
  });

  it('should return 400 for missing username', async () => {
    const result = await server.handleVerification({
      secret: 'test-secret'
    });

    assert.strictEqual(result.statusCode, 400);
    assert.ok(result.body.error.includes('username'));
  });

  it('should return 200 with isMember: true for valid member', async () => {
    mockFetch([
      { status: 200, body: { login: 'testuser' } },
      { status: 204 }
    ]);

    const result = await server.handleVerification({
      username: 'testuser',
      secret: 'test-secret'
    });

    assert.strictEqual(result.statusCode, 200);
    assert.strictEqual(result.body.isMember, true);
    assert.strictEqual(result.body.username, 'testuser');
    assert.strictEqual(result.body.organization, 'test-org');
  });

  it('should return 200 with isMember: false for non-member', async () => {
    mockFetch([
      { status: 200, body: { login: 'testuser' } },
      { status: 404 }
    ]);

    const result = await server.handleVerification({
      username: 'testuser',
      secret: 'test-secret'
    });

    assert.strictEqual(result.statusCode, 200);
    assert.strictEqual(result.body.isMember, false);
  });
});

describe('handleHealth', () => {
  let server;

  beforeEach(() => {
    process.env.GITHUB_TOKEN = 'test-token';
    process.env.GITHUB_ORG = 'test-org';
    process.env.API_SECRET = 'test-secret';

    delete require.cache[require.resolve('./server')];
    server = require('./server');
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('should return status ok with configuration info', () => {
    const result = server.handleHealth();

    assert.strictEqual(result.statusCode, 200);
    assert.strictEqual(result.body.status, 'ok');
    assert.strictEqual(result.body.configured.hasOrg, true);
    assert.strictEqual(result.body.configured.githubAuth, 'pat');
    assert.ok(result.body.configured.apiAuth.includes('legacy'));
  });
});

describe('config validation', () => {
  let server;

  afterEach(() => {
    global.fetch = originalFetch;
    process.env = { ...originalEnv };
  });

  it('should return 500 when API_SECRET is not set', async () => {
    process.env.GITHUB_TOKEN = 'test-token';
    process.env.GITHUB_ORG = 'test-org';
    delete process.env.API_SECRET;

    delete require.cache[require.resolve('./server')];
    server = require('./server');

    const result = await server.handleVerification({
      username: 'testuser',
      secret: 'any-secret'
    });

    assert.strictEqual(result.statusCode, 500);
    assert.ok(result.body.error.includes('API_SECRET'));
  });

  it('should return 500 when GITHUB_ORG is not set', async () => {
    process.env.GITHUB_TOKEN = 'test-token';
    process.env.API_SECRET = 'test-secret';
    delete process.env.GITHUB_ORG;

    delete require.cache[require.resolve('./server')];
    server = require('./server');

    const result = await server.handleVerification({
      username: 'testuser',
      secret: 'test-secret'
    });

    assert.strictEqual(result.statusCode, 500);
    assert.ok(result.body.error.includes('GITHUB_ORG'));
  });

  it('should return 500 when GITHUB_TOKEN is not set for private membership', async () => {
    process.env.GITHUB_ORG = 'test-org';
    process.env.API_SECRET = 'test-secret';
    process.env.REQUIRE_PUBLIC_MEMBERSHIP = 'false';
    delete process.env.GITHUB_TOKEN;

    delete require.cache[require.resolve('./server')];
    server = require('./server');

    const result = await server.handleVerification({
      username: 'testuser',
      secret: 'test-secret'
    });

    assert.strictEqual(result.statusCode, 500);
    assert.ok(result.body.error.includes('GITHUB_TOKEN'));
  });
});

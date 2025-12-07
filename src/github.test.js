/**
 * Tests for GitHub organization membership verification
 * Uses Node.js built-in test runner with mocks
 */

const { describe, it, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert');

// Store original fetch
const originalFetch = global.fetch;

// Mock fetch responses
function mockFetch(responses) {
  let callIndex = 0;
  global.fetch = mock.fn(async (url, options) => {
    const response = responses[callIndex] || responses[responses.length - 1];
    callIndex++;
    return {
      status: response.status,
      text: async () => JSON.stringify(response.body || {}),
      json: async () => response.body || {}
    };
  });
}

describe('checkOrgMembership', () => {
  let github;

  beforeEach(() => {
    // Clear module cache to get fresh imports
    delete require.cache[require.resolve('./github')];
    github = require('./github');
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('should return isMember: true for valid org member', async () => {
    mockFetch([
      { status: 200, body: { login: 'testuser' } }, // user exists
      { status: 204 } // is member (204 No Content = success)
    ]);

    const result = await github.checkOrgMembership('testuser', 'test-org', 'fake-token');

    assert.strictEqual(result.isMember, true);
    assert.strictEqual(result.username, 'testuser');
    assert.strictEqual(result.error, undefined);
  });

  it('should return isMember: false for non-member', async () => {
    mockFetch([
      { status: 200, body: { login: 'testuser' } }, // user exists
      { status: 404 } // not a member
    ]);

    const result = await github.checkOrgMembership('testuser', 'test-org', 'fake-token');

    assert.strictEqual(result.isMember, false);
    assert.strictEqual(result.username, 'testuser');
  });

  it('should return error for non-existent user', async () => {
    mockFetch([
      { status: 404 } // user does not exist
    ]);

    const result = await github.checkOrgMembership('nonexistent', 'test-org', 'fake-token');

    assert.strictEqual(result.isMember, false);
    assert.strictEqual(result.error, 'GitHub user not found');
  });

  it('should reject invalid username format', async () => {
    const result = await github.checkOrgMembership('invalid user!', 'test-org', 'fake-token');

    assert.strictEqual(result.isMember, false);
    assert.strictEqual(result.error, 'Invalid GitHub username format');
  });

  it('should reject empty username', async () => {
    const result = await github.checkOrgMembership('', 'test-org', 'fake-token');

    assert.strictEqual(result.isMember, false);
    assert.strictEqual(result.error, 'Invalid username');
  });

  it('should reject null username', async () => {
    const result = await github.checkOrgMembership(null, 'test-org', 'fake-token');

    assert.strictEqual(result.isMember, false);
    assert.strictEqual(result.error, 'Invalid username');
  });

  it('should reject invalid organization', async () => {
    const result = await github.checkOrgMembership('testuser', '', 'fake-token');

    assert.strictEqual(result.isMember, false);
    assert.strictEqual(result.error, 'Invalid organization');
  });

  it('should handle authentication errors', async () => {
    mockFetch([
      { status: 200, body: { login: 'testuser' } }, // user exists
      { status: 401 } // auth error
    ]);

    const result = await github.checkOrgMembership('testuser', 'test-org', 'bad-token');

    assert.strictEqual(result.isMember, false);
    assert.ok(result.error.includes('Authentication error'));
  });

  it('should handle network errors', async () => {
    global.fetch = mock.fn(async () => {
      throw new Error('Network error');
    });

    const result = await github.checkOrgMembership('testuser', 'test-org', 'fake-token');

    assert.strictEqual(result.isMember, false);
    assert.ok(result.error.includes('Request failed'));
  });

  it('should normalize username to lowercase', async () => {
    mockFetch([
      { status: 200, body: { login: 'TestUser' } },
      { status: 204 }
    ]);

    const result = await github.checkOrgMembership('TestUser', 'test-org', 'fake-token');

    assert.strictEqual(result.username, 'testuser');
  });

  it('should trim whitespace from username', async () => {
    mockFetch([
      { status: 200, body: { login: 'testuser' } },
      { status: 204 }
    ]);

    const result = await github.checkOrgMembership('  testuser  ', 'test-org', 'fake-token');

    assert.strictEqual(result.username, 'testuser');
    assert.strictEqual(result.isMember, true);
  });
});

describe('verifyUserExists', () => {
  let github;

  beforeEach(() => {
    delete require.cache[require.resolve('./github')];
    github = require('./github');
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('should return exists: true for valid user', async () => {
    mockFetch([{ status: 200, body: { login: 'testuser' } }]);

    const result = await github.verifyUserExists('testuser', 'fake-token');

    assert.strictEqual(result.exists, true);
  });

  it('should return exists: false for non-existent user', async () => {
    mockFetch([{ status: 404 }]);

    const result = await github.verifyUserExists('nonexistent', 'fake-token');

    assert.strictEqual(result.exists, false);
    assert.strictEqual(result.error, 'GitHub user not found');
  });

  it('should handle API errors', async () => {
    mockFetch([{ status: 500 }]);

    const result = await github.verifyUserExists('testuser', 'fake-token');

    assert.strictEqual(result.exists, false);
    assert.ok(result.error.includes('GitHub API error'));
  });
});

/**
 * Tests for authentication module
 */

const { describe, it } = require('node:test');
const assert = require('node:assert');
const {
  parseAllowedForms,
  generateSignature,
  verifySignature,
  validateTimestamp,
  authenticateRequest,
  generateApiKey,
  MAX_REQUEST_AGE_MS
} = require('./auth');

describe('parseAllowedForms', () => {
  it('should parse comma-separated format', () => {
    const result = parseAllowedForms('form1:key1,form2:key2');
    assert.strictEqual(result.size, 2);
    assert.strictEqual(result.get('form1'), 'key1');
    assert.strictEqual(result.get('form2'), 'key2');
  });

  it('should parse JSON array format', () => {
    const json = JSON.stringify([
      { formId: 'form1', apiKey: 'key1', name: 'Test Form 1' },
      { formId: 'form2', apiKey: 'key2', name: 'Test Form 2' }
    ]);
    const result = parseAllowedForms(json);
    assert.strictEqual(result.size, 2);
    assert.strictEqual(result.get('form1'), 'key1');
    assert.strictEqual(result.get('form2'), 'key2');
  });

  it('should handle empty input', () => {
    assert.strictEqual(parseAllowedForms('').size, 0);
    assert.strictEqual(parseAllowedForms(null).size, 0);
    assert.strictEqual(parseAllowedForms(undefined).size, 0);
  });

  it('should trim whitespace', () => {
    const result = parseAllowedForms('  form1 : key1 , form2 : key2  ');
    assert.strictEqual(result.get('form1'), 'key1');
    assert.strictEqual(result.get('form2'), 'key2');
  });

  it('should skip invalid entries', () => {
    const result = parseAllowedForms('form1:key1,invalid,form2:key2');
    assert.strictEqual(result.size, 2);
  });
});

describe('generateSignature', () => {
  it('should generate consistent signatures', () => {
    const params = { username: 'testuser', formId: 'form123', timestamp: 1234567890 };
    const key = 'test-api-key';

    const sig1 = generateSignature(params, key);
    const sig2 = generateSignature(params, key);

    assert.strictEqual(sig1, sig2);
    assert.strictEqual(sig1.length, 64); // SHA256 hex = 64 chars
  });

  it('should generate different signatures for different inputs', () => {
    const key = 'test-api-key';

    const sig1 = generateSignature({ username: 'user1', formId: 'form1', timestamp: 1000 }, key);
    const sig2 = generateSignature({ username: 'user2', formId: 'form1', timestamp: 1000 }, key);
    const sig3 = generateSignature({ username: 'user1', formId: 'form2', timestamp: 1000 }, key);
    const sig4 = generateSignature({ username: 'user1', formId: 'form1', timestamp: 2000 }, key);

    assert.notStrictEqual(sig1, sig2);
    assert.notStrictEqual(sig1, sig3);
    assert.notStrictEqual(sig1, sig4);
  });

  it('should generate different signatures for different keys', () => {
    const params = { username: 'testuser', formId: 'form123', timestamp: 1234567890 };

    const sig1 = generateSignature(params, 'key1');
    const sig2 = generateSignature(params, 'key2');

    assert.notStrictEqual(sig1, sig2);
  });
});

describe('verifySignature', () => {
  it('should verify valid signature', () => {
    const params = { username: 'testuser', formId: 'form123', timestamp: 1234567890 };
    const key = 'test-api-key';
    const signature = generateSignature(params, key);

    const result = verifySignature({ ...params, signature }, key);
    assert.strictEqual(result, true);
  });

  it('should reject invalid signature', () => {
    const params = { username: 'testuser', formId: 'form123', timestamp: 1234567890 };
    const key = 'test-api-key';

    const result = verifySignature({ ...params, signature: 'invalid' }, key);
    assert.strictEqual(result, false);
  });

  it('should reject tampered data', () => {
    const params = { username: 'testuser', formId: 'form123', timestamp: 1234567890 };
    const key = 'test-api-key';
    const signature = generateSignature(params, key);

    // Tamper with username
    const result = verifySignature({ ...params, username: 'hacker', signature }, key);
    assert.strictEqual(result, false);
  });

  it('should reject wrong key', () => {
    const params = { username: 'testuser', formId: 'form123', timestamp: 1234567890 };
    const signature = generateSignature(params, 'correct-key');

    const result = verifySignature({ ...params, signature }, 'wrong-key');
    assert.strictEqual(result, false);
  });
});

describe('validateTimestamp', () => {
  it('should accept recent timestamp', () => {
    const result = validateTimestamp(Date.now());
    assert.strictEqual(result.valid, true);
  });

  it('should accept timestamp within max age', () => {
    const result = validateTimestamp(Date.now() - (MAX_REQUEST_AGE_MS - 1000));
    assert.strictEqual(result.valid, true);
  });

  it('should reject expired timestamp', () => {
    const result = validateTimestamp(Date.now() - (MAX_REQUEST_AGE_MS + 1000));
    assert.strictEqual(result.valid, false);
    assert.ok(result.error.includes('expired'));
  });

  it('should reject future timestamp', () => {
    const result = validateTimestamp(Date.now() + 60000);
    assert.strictEqual(result.valid, false);
    assert.ok(result.error.includes('future'));
  });

  it('should allow small clock skew', () => {
    // 20 seconds in the future should be OK
    const result = validateTimestamp(Date.now() + 20000);
    assert.strictEqual(result.valid, true);
  });

  it('should reject missing timestamp', () => {
    assert.strictEqual(validateTimestamp(null).valid, false);
    assert.strictEqual(validateTimestamp(undefined).valid, false);
  });
});

describe('authenticateRequest', () => {
  const allowedForms = new Map([
    ['form123', 'form-api-key-123'],
    ['form456', 'form-api-key-456']
  ]);

  describe('secure mode (HMAC signing)', () => {
    it('should authenticate valid signed request', () => {
      const timestamp = Date.now();
      const params = { username: 'testuser', formId: 'form123', timestamp };
      const signature = generateSignature(params, 'form-api-key-123');

      const result = authenticateRequest(
        { ...params, signature },
        { allowedForms }
      );

      assert.strictEqual(result.authenticated, true);
      assert.strictEqual(result.mode, 'secure');
    });

    it('should reject unauthorized form ID', () => {
      const timestamp = Date.now();
      const params = { username: 'testuser', formId: 'unauthorized-form', timestamp };
      const signature = generateSignature(params, 'some-key');

      const result = authenticateRequest(
        { ...params, signature },
        { allowedForms }
      );

      assert.strictEqual(result.authenticated, false);
      assert.ok(result.error.includes('not authorized'));
    });

    it('should reject invalid signature', () => {
      const timestamp = Date.now();

      const result = authenticateRequest(
        { username: 'testuser', formId: 'form123', timestamp, signature: 'bad-sig' },
        { allowedForms }
      );

      assert.strictEqual(result.authenticated, false);
      assert.ok(result.error.includes('Invalid signature'));
    });

    it('should reject expired request', () => {
      const timestamp = Date.now() - (MAX_REQUEST_AGE_MS + 1000);
      const params = { username: 'testuser', formId: 'form123', timestamp };
      const signature = generateSignature(params, 'form-api-key-123');

      const result = authenticateRequest(
        { ...params, signature },
        { allowedForms }
      );

      assert.strictEqual(result.authenticated, false);
      assert.ok(result.error.includes('expired'));
    });
  });

  describe('legacy mode (shared secret)', () => {
    it('should authenticate valid legacy request', () => {
      const result = authenticateRequest(
        { username: 'testuser', secret: 'shared-secret' },
        { apiSecret: 'shared-secret' }
      );

      assert.strictEqual(result.authenticated, true);
      assert.strictEqual(result.mode, 'legacy');
    });

    it('should reject invalid secret', () => {
      const result = authenticateRequest(
        { username: 'testuser', secret: 'wrong-secret' },
        { apiSecret: 'correct-secret' }
      );

      assert.strictEqual(result.authenticated, false);
    });

    it('should fall back to legacy mode if no forms configured', () => {
      const result = authenticateRequest(
        { username: 'testuser', secret: 'shared-secret' },
        { apiSecret: 'shared-secret', allowedForms: new Map() }
      );

      assert.strictEqual(result.authenticated, true);
      assert.strictEqual(result.mode, 'legacy');
    });
  });

  describe('missing credentials', () => {
    it('should reject request with no credentials', () => {
      const result = authenticateRequest(
        { username: 'testuser' },
        { apiSecret: 'secret', allowedForms }
      );

      assert.strictEqual(result.authenticated, false);
      assert.ok(result.error.includes('Missing'));
    });
  });
});

describe('generateApiKey', () => {
  it('should generate 64-character hex string', () => {
    const key = generateApiKey();
    assert.strictEqual(key.length, 64);
    assert.match(key, /^[0-9a-f]+$/);
  });

  it('should generate unique keys', () => {
    const keys = new Set();
    for (let i = 0; i < 100; i++) {
      keys.add(generateApiKey());
    }
    assert.strictEqual(keys.size, 100);
  });
});

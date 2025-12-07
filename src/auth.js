/**
 * Authentication module for securing API access
 *
 * Supports:
 * - Form-specific API keys (each Google Form gets its own key)
 * - HMAC request signing with timestamp (prevents replay attacks)
 * - Form ID allowlisting (only approved forms can call the API)
 */

const crypto = require('crypto');

// Maximum age of a request (5 minutes) to prevent replay attacks
const MAX_REQUEST_AGE_MS = 5 * 60 * 1000;

/**
 * Parse the ALLOWED_FORMS environment variable
 * Format: "formId1:apiKey1,formId2:apiKey2" or JSON array
 *
 * @param {string} allowedFormsEnv - Environment variable value
 * @returns {Map<string, string>} - Map of formId -> apiKey
 */
function parseAllowedForms(allowedFormsEnv) {
  const forms = new Map();

  if (!allowedFormsEnv) {
    return forms;
  }

  // Try JSON format first: [{"formId": "...", "apiKey": "...", "name": "..."}]
  try {
    const parsed = JSON.parse(allowedFormsEnv);
    if (Array.isArray(parsed)) {
      for (const form of parsed) {
        if (form.formId && form.apiKey) {
          forms.set(form.formId, form.apiKey);
        }
      }
      return forms;
    }
  } catch (e) {
    // Not JSON, try comma-separated format
  }

  // Comma-separated format: "formId1:apiKey1,formId2:apiKey2"
  const pairs = allowedFormsEnv.split(',');
  for (const pair of pairs) {
    const [formId, apiKey] = pair.trim().split(':');
    if (formId && apiKey) {
      forms.set(formId.trim(), apiKey.trim());
    }
  }

  return forms;
}

/**
 * Generate HMAC-SHA256 signature for a request
 *
 * @param {object} params - Request parameters to sign
 * @param {string} params.username - GitHub username
 * @param {string} params.formId - Google Form ID
 * @param {number} params.timestamp - Unix timestamp (ms)
 * @param {string} apiKey - API key for this form
 * @returns {string} - Hex-encoded signature
 */
function generateSignature({ username, formId, timestamp }, apiKey) {
  const message = `${username}:${formId}:${timestamp}`;
  const hmac = crypto.createHmac('sha256', apiKey);
  hmac.update(message);
  return hmac.digest('hex');
}

/**
 * Verify a request signature
 *
 * @param {object} params - Request parameters
 * @param {string} params.username - GitHub username
 * @param {string} params.formId - Google Form ID
 * @param {number} params.timestamp - Unix timestamp (ms)
 * @param {string} params.signature - Provided signature
 * @param {string} apiKey - API key for this form
 * @returns {boolean} - True if signature is valid
 */
function verifySignature({ username, formId, timestamp, signature }, apiKey) {
  const expected = generateSignature({ username, formId, timestamp }, apiKey);

  // Use timing-safe comparison to prevent timing attacks
  try {
    return crypto.timingSafeEqual(
      Buffer.from(signature, 'hex'),
      Buffer.from(expected, 'hex')
    );
  } catch (e) {
    return false;
  }
}

/**
 * Validate request timestamp is recent
 *
 * @param {number} timestamp - Unix timestamp (ms)
 * @param {number} maxAgeMs - Maximum allowed age
 * @returns {{valid: boolean, error?: string}}
 */
function validateTimestamp(timestamp, maxAgeMs = MAX_REQUEST_AGE_MS) {
  if (!timestamp || typeof timestamp !== 'number') {
    return { valid: false, error: 'Missing or invalid timestamp' };
  }

  const now = Date.now();
  const age = now - timestamp;

  // Check if timestamp is in the future (with 30s tolerance for clock skew)
  if (timestamp > now + 30000) {
    return { valid: false, error: 'Timestamp is in the future' };
  }

  // Check if timestamp is too old
  if (age > maxAgeMs) {
    return { valid: false, error: 'Request has expired' };
  }

  return { valid: true };
}

/**
 * Authenticate an incoming request
 *
 * Supports two modes:
 * 1. Legacy mode: Just API_SECRET (backwards compatible)
 * 2. Secure mode: Form-specific keys with HMAC signing
 *
 * @param {object} request - Request parameters
 * @param {string} request.username - GitHub username to verify
 * @param {string} [request.secret] - Legacy API secret
 * @param {string} [request.formId] - Google Form ID
 * @param {number} [request.timestamp] - Request timestamp (ms)
 * @param {string} [request.signature] - HMAC signature
 * @param {object} config - Server configuration
 * @param {string} [config.apiSecret] - Legacy shared secret
 * @param {Map<string, string>} [config.allowedForms] - Form ID -> API key map
 * @returns {{authenticated: boolean, error?: string, mode?: string}}
 */
function authenticateRequest(request, config) {
  const { secret, formId, timestamp, signature } = request;
  const { apiSecret, allowedForms } = config;

  // Secure mode: Form-specific API key with HMAC signing
  if (formId && timestamp && signature) {
    // Check if form ID is in allowlist
    if (!allowedForms || allowedForms.size === 0) {
      // Fall through to legacy mode if no forms configured
    } else {
      const formApiKey = allowedForms.get(formId);

      if (!formApiKey) {
        return {
          authenticated: false,
          error: `Form ID '${formId}' is not authorized`
        };
      }

      // Validate timestamp
      const timestampResult = validateTimestamp(timestamp);
      if (!timestampResult.valid) {
        return {
          authenticated: false,
          error: timestampResult.error
        };
      }

      // Verify signature
      if (!verifySignature(request, formApiKey)) {
        return {
          authenticated: false,
          error: 'Invalid signature'
        };
      }

      return { authenticated: true, mode: 'secure' };
    }
  }

  // Legacy mode: Shared API secret
  if (secret) {
    if (!apiSecret) {
      return {
        authenticated: false,
        error: 'Server not configured for legacy authentication'
      };
    }

    // Timing-safe comparison
    try {
      const isValid = crypto.timingSafeEqual(
        Buffer.from(secret),
        Buffer.from(apiSecret)
      );
      if (isValid) {
        return { authenticated: true, mode: 'legacy' };
      }
    } catch (e) {
      // Length mismatch
    }

    return { authenticated: false, error: 'Invalid API secret' };
  }

  return {
    authenticated: false,
    error: 'Missing authentication credentials'
  };
}

/**
 * Generate a new API key for a form
 *
 * @returns {string} - Random 64-character hex string
 */
function generateApiKey() {
  return crypto.randomBytes(32).toString('hex');
}

module.exports = {
  parseAllowedForms,
  generateSignature,
  verifySignature,
  validateTimestamp,
  authenticateRequest,
  generateApiKey,
  MAX_REQUEST_AGE_MS
};

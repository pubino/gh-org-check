/**
 * GitHub App Authentication
 *
 * Uses GitHub App credentials to generate short-lived installation tokens.
 * Much more secure than Personal Access Tokens:
 * - Tokens expire after 1 hour
 * - Not tied to a personal account
 * - Org-owned and auditable
 */

const crypto = require('crypto');

const GITHUB_API_BASE = 'https://api.github.com';

// Token cache to avoid unnecessary token generation
let tokenCache = {
  token: null,
  expiresAt: null
};

/**
 * Create a JWT for GitHub App authentication
 * @param {string} appId - GitHub App ID
 * @param {string} privateKey - PEM-encoded private key
 * @returns {string} JWT token
 */
function createAppJWT(appId, privateKey) {
  const now = Math.floor(Date.now() / 1000);

  const header = {
    alg: 'RS256',
    typ: 'JWT'
  };

  const payload = {
    iat: now - 60,        // Issued 60 seconds ago (clock drift tolerance)
    exp: now + (10 * 60), // Expires in 10 minutes
    iss: appId
  };

  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));

  const signatureInput = `${encodedHeader}.${encodedPayload}`;

  const sign = crypto.createSign('RSA-SHA256');
  sign.update(signatureInput);
  const signature = sign.sign(privateKey);
  const encodedSignature = base64UrlEncode(signature);

  return `${signatureInput}.${encodedSignature}`;
}

/**
 * Base64 URL encode (JWT-safe)
 * @param {string|Buffer} data
 * @returns {string}
 */
function base64UrlEncode(data) {
  const base64 = Buffer.isBuffer(data)
    ? data.toString('base64')
    : Buffer.from(data).toString('base64');
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

/**
 * Get installation ID for an organization
 * @param {string} org - Organization name
 * @param {string} jwt - App JWT
 * @returns {Promise<{installationId: number|null, error?: string}>}
 */
async function getInstallationId(org, jwt) {
  try {
    const response = await fetch(`${GITHUB_API_BASE}/orgs/${encodeURIComponent(org)}/installation`, {
      headers: {
        'Accept': 'application/vnd.github+json',
        'Authorization': `Bearer ${jwt}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'gh-org-check/1.0'
      }
    });

    if (response.status === 200) {
      const data = await response.json();
      return { installationId: data.id };
    } else if (response.status === 404) {
      return { installationId: null, error: 'GitHub App not installed on this organization' };
    } else {
      const text = await response.text();
      return { installationId: null, error: `Failed to get installation: ${response.status} - ${text}` };
    }
  } catch (err) {
    return { installationId: null, error: `Request failed: ${err.message}` };
  }
}

/**
 * Generate an installation access token
 * @param {number} installationId
 * @param {string} jwt - App JWT
 * @returns {Promise<{token: string|null, expiresAt: Date|null, error?: string}>}
 */
async function createInstallationToken(installationId, jwt) {
  try {
    const response = await fetch(
      `${GITHUB_API_BASE}/app/installations/${installationId}/access_tokens`,
      {
        method: 'POST',
        headers: {
          'Accept': 'application/vnd.github+json',
          'Authorization': `Bearer ${jwt}`,
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'gh-org-check/1.0'
        }
      }
    );

    if (response.status === 201) {
      const data = await response.json();
      return {
        token: data.token,
        expiresAt: new Date(data.expires_at)
      };
    } else {
      const text = await response.text();
      return { token: null, expiresAt: null, error: `Failed to create token: ${response.status} - ${text}` };
    }
  } catch (err) {
    return { token: null, expiresAt: null, error: `Request failed: ${err.message}` };
  }
}

/**
 * Get a valid installation access token (with caching)
 * @param {object} config - {appId, privateKey, org}
 * @returns {Promise<{token: string|null, error?: string}>}
 */
async function getInstallationToken(config) {
  const { appId, privateKey, org } = config;

  // Validate config
  if (!appId) {
    return { token: null, error: 'GITHUB_APP_ID not configured' };
  }
  if (!privateKey) {
    return { token: null, error: 'GITHUB_APP_PRIVATE_KEY not configured' };
  }
  if (!org) {
    return { token: null, error: 'GITHUB_ORG not configured' };
  }

  // Check cache - refresh if expires in less than 5 minutes
  const now = new Date();
  const bufferMs = 5 * 60 * 1000;
  if (tokenCache.token && tokenCache.expiresAt && (tokenCache.expiresAt.getTime() - now.getTime()) > bufferMs) {
    return { token: tokenCache.token };
  }

  try {
    // Create JWT
    const jwt = createAppJWT(appId, privateKey);

    // Get installation ID
    const installation = await getInstallationId(org, jwt);
    if (!installation.installationId) {
      return { token: null, error: installation.error };
    }

    // Create installation token
    const tokenResult = await createInstallationToken(installation.installationId, jwt);
    if (!tokenResult.token) {
      return { token: null, error: tokenResult.error };
    }

    // Cache the token
    tokenCache = {
      token: tokenResult.token,
      expiresAt: tokenResult.expiresAt
    };

    return { token: tokenResult.token };
  } catch (err) {
    return { token: null, error: `Token generation failed: ${err.message}` };
  }
}

/**
 * Clear the token cache (useful for testing)
 */
function clearTokenCache() {
  tokenCache = { token: null, expiresAt: null };
}

/**
 * Parse a private key from various formats
 * Handles both raw PEM and base64-encoded PEM (for environment variables)
 * @param {string} key
 * @returns {string}
 */
function parsePrivateKey(key) {
  if (!key) return null;

  // If it looks like a properly formatted PEM key (has BEGIN and actual newlines), return as-is
  if (key.includes('-----BEGIN') && key.includes('\n')) {
    return key;
  }

  // Try replacing literal \n (the two-character sequence) with actual newlines
  // This handles keys stored in env vars like: KEY="-----BEGIN...\n..."
  // Must check this BEFORE base64 since escaped keys still contain -----BEGIN
  if (key.includes('-----BEGIN')) {
    const withNewlines = key.split('\\n').join('\n');
    if (withNewlines.includes('\n')) {
      return withNewlines;
    }
  }

  // Try base64 decode (for storing in env vars)
  try {
    const decoded = Buffer.from(key, 'base64').toString('utf8');
    if (decoded.includes('-----BEGIN')) {
      return decoded;
    }
  } catch (e) {
    // Not base64
  }

  return null;
}

module.exports = {
  createAppJWT,
  getInstallationId,
  createInstallationToken,
  getInstallationToken,
  clearTokenCache,
  parsePrivateKey
};

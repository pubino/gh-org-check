/**
 * Azure Function: Verify GitHub Organization Membership
 * Supports both Personal Access Token and GitHub App authentication
 * Supports both legacy (shared secret) and secure (HMAC signing) API auth
 */

const crypto = require('crypto');

const GITHUB_API_BASE = 'https://api.github.com';
const MAX_REQUEST_AGE_MS = 5 * 60 * 1000; // 5 minutes

// Token cache for GitHub App tokens
let tokenCache = {
  token: null,
  expiresAt: null
};

// Parse allowed forms configuration
function parseAllowedForms(allowedFormsEnv) {
  const forms = new Map();
  if (!allowedFormsEnv) return forms;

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
  } catch (e) {}

  const pairs = allowedFormsEnv.split(',');
  for (const pair of pairs) {
    const [formId, apiKey] = pair.trim().split(':');
    if (formId && apiKey) {
      forms.set(formId.trim(), apiKey.trim());
    }
  }
  return forms;
}

// Configuration from Azure App Settings
const config = {
  githubOrg: process.env.GITHUB_ORG,
  apiSecret: process.env.API_SECRET,
  publicOnly: process.env.REQUIRE_PUBLIC_MEMBERSHIP === 'true',
  authMethod: null,
  githubToken: process.env.GITHUB_TOKEN,
  githubAppId: process.env.GITHUB_APP_ID,
  githubAppPrivateKey: parsePrivateKey(process.env.GITHUB_APP_PRIVATE_KEY),
  allowedForms: parseAllowedForms(process.env.ALLOWED_FORMS)
};

// Auto-detect auth method
if (config.githubAppId && config.githubAppPrivateKey) {
  config.authMethod = 'app';
} else if (config.githubToken) {
  config.authMethod = 'pat';
}

function parsePrivateKey(key) {
  if (!key) return null;
  if (key.includes('-----BEGIN') && key.includes('\n')) return key;
  if (key.includes('-----BEGIN')) {
    const withNewlines = key.split('\\n').join('\n');
    if (withNewlines.includes('\n')) return withNewlines;
  }
  try {
    const decoded = Buffer.from(key, 'base64').toString('utf8');
    if (decoded.includes('-----BEGIN')) return decoded;
  } catch (e) {}
  return null;
}

function base64UrlEncode(data) {
  const base64 = Buffer.isBuffer(data)
    ? data.toString('base64')
    : Buffer.from(data).toString('base64');
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

function createAppJWT(appId, privateKey) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT' };
  const payload = { iat: now - 60, exp: now + (10 * 60), iss: appId };

  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signatureInput = `${encodedHeader}.${encodedPayload}`;

  const sign = crypto.createSign('RSA-SHA256');
  sign.update(signatureInput);
  const signature = sign.sign(privateKey);

  return `${signatureInput}.${base64UrlEncode(signature)}`;
}

async function getInstallationToken() {
  const now = new Date();
  const bufferMs = 5 * 60 * 1000;
  if (tokenCache.token && tokenCache.expiresAt && (tokenCache.expiresAt.getTime() - now.getTime()) > bufferMs) {
    return { token: tokenCache.token };
  }

  try {
    const jwt = createAppJWT(config.githubAppId, config.githubAppPrivateKey);

    const installResponse = await fetch(
      `${GITHUB_API_BASE}/orgs/${encodeURIComponent(config.githubOrg)}/installation`,
      {
        headers: {
          'Accept': 'application/vnd.github+json',
          'Authorization': `Bearer ${jwt}`,
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'gh-org-check-azure/1.0'
        }
      }
    );

    if (installResponse.status !== 200) {
      return { token: null, error: 'GitHub App not installed on organization' };
    }

    const installData = await installResponse.json();

    const tokenResponse = await fetch(
      `${GITHUB_API_BASE}/app/installations/${installData.id}/access_tokens`,
      {
        method: 'POST',
        headers: {
          'Accept': 'application/vnd.github+json',
          'Authorization': `Bearer ${jwt}`,
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'gh-org-check-azure/1.0'
        }
      }
    );

    if (tokenResponse.status !== 201) {
      return { token: null, error: 'Failed to create installation token' };
    }

    const tokenData = await tokenResponse.json();
    tokenCache = {
      token: tokenData.token,
      expiresAt: new Date(tokenData.expires_at)
    };

    return { token: tokenData.token };
  } catch (err) {
    return { token: null, error: `Token generation failed: ${err.message}` };
  }
}

async function getToken() {
  if (config.publicOnly) {
    return { token: null };
  }
  if (config.authMethod === 'app') {
    return await getInstallationToken();
  } else if (config.authMethod === 'pat') {
    return { token: config.githubToken };
  }
  return { token: null, error: 'No authentication configured' };
}

// HMAC signature generation and verification
function generateSignature({ username, formId, timestamp }, apiKey) {
  const message = `${username}:${formId}:${timestamp}`;
  const hmac = crypto.createHmac('sha256', apiKey);
  hmac.update(message);
  return hmac.digest('hex');
}

function verifySignature({ username, formId, timestamp, signature }, apiKey) {
  const expected = generateSignature({ username, formId, timestamp }, apiKey);
  try {
    return crypto.timingSafeEqual(
      Buffer.from(signature, 'hex'),
      Buffer.from(expected, 'hex')
    );
  } catch (e) {
    return false;
  }
}

function authenticateRequest(request) {
  const { secret, formId, timestamp, signature, username } = request;

  // Secure mode: Form-specific API key with HMAC signing
  if (formId && timestamp && signature) {
    if (config.allowedForms && config.allowedForms.size > 0) {
      const formApiKey = config.allowedForms.get(formId);
      if (!formApiKey) {
        return { authenticated: false, error: `Form ID '${formId}' is not authorized` };
      }

      // Validate timestamp
      const now = Date.now();
      if (timestamp > now + 30000) {
        return { authenticated: false, error: 'Timestamp is in the future' };
      }
      if (now - timestamp > MAX_REQUEST_AGE_MS) {
        return { authenticated: false, error: 'Request has expired' };
      }

      // Verify signature
      if (!verifySignature({ username, formId, timestamp, signature }, formApiKey)) {
        return { authenticated: false, error: 'Invalid signature' };
      }

      return { authenticated: true, mode: 'secure' };
    }
  }

  // Legacy mode: Shared API secret
  if (secret) {
    if (!config.apiSecret) {
      return { authenticated: false, error: 'Server not configured for legacy authentication' };
    }
    try {
      const isValid = crypto.timingSafeEqual(
        Buffer.from(secret),
        Buffer.from(config.apiSecret)
      );
      if (isValid) {
        return { authenticated: true, mode: 'legacy' };
      }
    } catch (e) {}
    return { authenticated: false, error: 'Invalid API secret' };
  }

  return { authenticated: false, error: 'Missing authentication credentials' };
}

async function checkOrgMembership(username, token) {
  if (!username || typeof username !== 'string') {
    return { isMember: false, error: 'Invalid username', username: '' };
  }

  const sanitizedUsername = username.trim().toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i.test(sanitizedUsername)) {
    return { isMember: false, error: 'Invalid GitHub username format', username: sanitizedUsername };
  }

  try {
    const headers = {
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'gh-org-check-azure/1.0'
    };
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const userResponse = await fetch(
      `${GITHUB_API_BASE}/users/${encodeURIComponent(sanitizedUsername)}`,
      { headers }
    );

    if (userResponse.status === 404) {
      return { isMember: false, error: 'GitHub user not found', username: sanitizedUsername };
    } else if (userResponse.status !== 200) {
      return { isMember: false, error: `GitHub API error: ${userResponse.status}`, username: sanitizedUsername };
    }

    const endpoint = config.publicOnly
      ? `${GITHUB_API_BASE}/orgs/${encodeURIComponent(config.githubOrg)}/public_members/${encodeURIComponent(sanitizedUsername)}`
      : `${GITHUB_API_BASE}/orgs/${encodeURIComponent(config.githubOrg)}/members/${encodeURIComponent(sanitizedUsername)}`;

    const response = await fetch(endpoint, { headers });

    if (response.status === 204) {
      return { isMember: true, username: sanitizedUsername };
    } else if (response.status === 404) {
      return { isMember: false, username: sanitizedUsername };
    } else if (response.status === 401 || response.status === 403) {
      return { isMember: false, error: 'Authentication error', username: sanitizedUsername };
    }
    return { isMember: false, error: `GitHub API error: ${response.status}`, username: sanitizedUsername };
  } catch (err) {
    return { isMember: false, error: `Request failed: ${err.message}`, username: sanitizedUsername };
  }
}

module.exports = async function (context, req) {
  const headers = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Content-Type': 'application/json'
  };

  if (req.method === 'OPTIONS') {
    context.res = { status: 204, headers };
    return;
  }

  const username = req.query.username || (req.body && req.body.username);
  const secret = req.query.secret || (req.body && req.body.secret);
  const formId = req.query.formId || (req.body && req.body.formId);
  const timestamp = parseInt(req.query.timestamp || (req.body && req.body.timestamp), 10) || null;
  const signature = req.query.signature || (req.body && req.body.signature);

  // Authenticate request
  const authResult = authenticateRequest({ username, secret, formId, timestamp, signature });

  if (!authResult.authenticated) {
    if (!config.apiSecret && (!config.allowedForms || config.allowedForms.size === 0)) {
      context.res = { status: 500, headers, body: JSON.stringify({ error: 'No authentication configured' }) };
      return;
    }
    context.res = { status: 401, headers, body: JSON.stringify({ error: authResult.error }) };
    return;
  }

  if (!config.githubOrg) {
    context.res = { status: 500, headers, body: JSON.stringify({ error: 'GITHUB_ORG not set' }) };
    return;
  }

  if (!username) {
    context.res = { status: 400, headers, body: JSON.stringify({ error: 'Missing username' }) };
    return;
  }

  const tokenResult = await getToken();
  if (tokenResult.error) {
    context.res = { status: 500, headers, body: JSON.stringify({ error: tokenResult.error }) };
    return;
  }

  const result = await checkOrgMembership(username, tokenResult.token);

  context.res = {
    status: 200,
    headers,
    body: JSON.stringify({
      username: result.username,
      organization: config.githubOrg,
      isMember: result.isMember,
      ...(result.error && { error: result.error }),
      _authMode: authResult.mode
    })
  };
};

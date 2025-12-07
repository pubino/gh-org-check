/**
 * Express server for GitHub org membership verification
 * Supports both Personal Access Token and GitHub App authentication
 * Supports both legacy (shared secret) and secure (HMAC signing) API auth
 */

const http = require('http');
const { checkOrgMembership } = require('./github');
const { getInstallationToken, parsePrivateKey } = require('./github-app');
const { authenticateRequest, parseAllowedForms } = require('./auth');

// Configuration from environment
const config = {
  port: process.env.PORT || 3000,
  githubOrg: process.env.GITHUB_ORG,
  apiSecret: process.env.API_SECRET,
  publicOnly: process.env.REQUIRE_PUBLIC_MEMBERSHIP === 'true',

  // GitHub auth method: 'app' or 'pat' (auto-detected based on config)
  authMethod: null,

  // Personal Access Token auth
  githubToken: process.env.GITHUB_TOKEN,

  // GitHub App auth (more secure)
  githubAppId: process.env.GITHUB_APP_ID,
  githubAppPrivateKey: parsePrivateKey(process.env.GITHUB_APP_PRIVATE_KEY),

  // API authentication: form-specific keys with HMAC signing
  // Format: "formId1:apiKey1,formId2:apiKey2" or JSON array
  allowedForms: parseAllowedForms(process.env.ALLOWED_FORMS)
};

// Auto-detect GitHub auth method
if (config.githubAppId && config.githubAppPrivateKey) {
  config.authMethod = 'app';
} else if (config.githubToken) {
  config.authMethod = 'pat';
} else if (!config.publicOnly) {
  config.authMethod = null; // Will error when verification is attempted
}

/**
 * Get a valid token for GitHub API calls
 * Handles both PAT and GitHub App authentication
 * @returns {Promise<{token: string|null, error?: string}>}
 */
async function getToken() {
  if (config.publicOnly) {
    return { token: null }; // No token needed for public membership checks
  }

  if (config.authMethod === 'app') {
    return await getInstallationToken({
      appId: config.githubAppId,
      privateKey: config.githubAppPrivateKey,
      org: config.githubOrg
    });
  } else if (config.authMethod === 'pat') {
    return { token: config.githubToken };
  } else {
    return { token: null, error: 'No authentication configured (need GITHUB_TOKEN or GITHUB_APP_ID + GITHUB_APP_PRIVATE_KEY)' };
  }
}

/**
 * Core verification handler - can be used by Express or Azure Functions
 * @param {object} params - { username, secret } or { username, formId, timestamp, signature }
 * @returns {Promise<{statusCode: number, body: object}>}
 */
async function handleVerification(params) {
  const { username } = params;

  // Authenticate the request (supports both legacy and secure modes)
  const authResult = authenticateRequest(params, {
    apiSecret: config.apiSecret,
    allowedForms: config.allowedForms
  });

  if (!authResult.authenticated) {
    // Check if server is configured for authentication at all
    if (!config.apiSecret && config.allowedForms.size === 0) {
      return {
        statusCode: 500,
        body: { error: 'Server misconfigured: No authentication method configured (need API_SECRET or ALLOWED_FORMS)' }
      };
    }

    return {
      statusCode: 401,
      body: { error: `Unauthorized: ${authResult.error}` }
    };
  }

  // Validate org config
  if (!config.githubOrg) {
    return {
      statusCode: 500,
      body: { error: 'Server misconfigured: GITHUB_ORG not set' }
    };
  }

  // Get token (handles both auth methods)
  const tokenResult = await getToken();
  if (tokenResult.error) {
    return {
      statusCode: 500,
      body: { error: `Server misconfigured: ${tokenResult.error}` }
    };
  }

  // Validate username provided
  if (!username) {
    return {
      statusCode: 400,
      body: { error: 'Missing required parameter: username' }
    };
  }

  // Check membership
  const result = await checkOrgMembership(
    username,
    config.githubOrg,
    tokenResult.token,
    config.publicOnly
  );

  return {
    statusCode: 200,
    body: {
      username: result.username,
      organization: config.githubOrg,
      isMember: result.isMember,
      ...(result.error && { error: result.error }),
      // Include auth mode in response for debugging (can be removed in production)
      _authMode: authResult.mode
    }
  };
}

/**
 * Health check handler
 */
function handleHealth() {
  const authModes = [];
  if (config.apiSecret) authModes.push('legacy');
  if (config.allowedForms.size > 0) authModes.push(`secure (${config.allowedForms.size} forms)`);

  return {
    statusCode: 200,
    body: {
      status: 'ok',
      configured: {
        hasOrg: !!config.githubOrg,
        publicOnly: config.publicOnly,
        githubAuth: config.authMethod || (config.publicOnly ? 'none (public only)' : 'none'),
        apiAuth: authModes.length > 0 ? authModes.join(', ') : 'none'
      }
    }
  };
}

/**
 * Parse request body as JSON
 */
async function parseBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

/**
 * Parse query string
 */
function parseQuery(url) {
  const queryString = url.split('?')[1] || '';
  const params = new URLSearchParams(queryString);
  const result = Object.fromEntries(params);
  // Convert timestamp to number if present
  if (result.timestamp) {
    result.timestamp = parseInt(result.timestamp, 10);
  }
  return result;
}

/**
 * HTTP request handler
 */
async function requestHandler(req, res) {
  const url = req.url || '/';
  const path = url.split('?')[0];
  const method = req.method || 'GET';

  // CORS headers for Google Apps Script
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  // Handle preflight
  if (method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  let response;

  try {
    if (path === '/health' || path === '/') {
      response = handleHealth();
    } else if (path === '/verify') {
      let params;
      if (method === 'POST') {
        params = await parseBody(req);
      } else {
        params = parseQuery(url);
      }
      response = await handleVerification(params);
    } else {
      response = { statusCode: 404, body: { error: 'Not found' } };
    }
  } catch (err) {
    response = { statusCode: 500, body: { error: err.message } };
  }

  res.setHeader('Content-Type', 'application/json');
  res.writeHead(response.statusCode);
  res.end(JSON.stringify(response.body));
}

// Export for Azure Functions and testing
module.exports = { handleVerification, handleHealth, config, getToken };

// Start server if run directly
if (require.main === module) {
  const server = http.createServer(requestHandler);
  server.listen(config.port, () => {
    console.log(`GitHub Org Check server running on port ${config.port}`);
    console.log(`GitHub auth: ${config.authMethod || (config.publicOnly ? 'none (public only)' : 'NOT CONFIGURED')}`);
    console.log(`API auth: ${config.apiSecret ? 'legacy' : ''}${config.allowedForms.size > 0 ? ` secure (${config.allowedForms.size} forms)` : ''}`);
    console.log(`Health check: http://localhost:${config.port}/health`);
    console.log(`Verify endpoint: http://localhost:${config.port}/verify`);
  });
}

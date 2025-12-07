/**
 * GitHub Organization Membership Verification
 */

const GITHUB_API_BASE = 'https://api.github.com';

/**
 * Check if a user is a member of the specified organization
 * @param {string} username - GitHub username to check
 * @param {string} org - Organization name
 * @param {string} token - GitHub token with read:org scope
 * @param {boolean} publicOnly - If true, only check public membership
 * @returns {Promise<{isMember: boolean, error?: string, username: string}>}
 */
async function checkOrgMembership(username, org, token, publicOnly = false) {
  if (!username || typeof username !== 'string') {
    return { isMember: false, error: 'Invalid username', username: '' };
  }

  // Sanitize username (GitHub usernames: alphanumeric and hyphens, max 39 chars)
  const sanitizedUsername = username.trim().toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i.test(sanitizedUsername)) {
    return { isMember: false, error: 'Invalid GitHub username format', username: sanitizedUsername };
  }

  if (!org || typeof org !== 'string') {
    return { isMember: false, error: 'Invalid organization', username: sanitizedUsername };
  }

  try {
    // First verify the user exists
    const userExists = await verifyUserExists(sanitizedUsername, token);
    if (!userExists.exists) {
      return { isMember: false, error: userExists.error || 'User not found', username: sanitizedUsername };
    }

    // Check membership
    const endpoint = publicOnly
      ? `${GITHUB_API_BASE}/orgs/${encodeURIComponent(org)}/public_members/${encodeURIComponent(sanitizedUsername)}`
      : `${GITHUB_API_BASE}/orgs/${encodeURIComponent(org)}/members/${encodeURIComponent(sanitizedUsername)}`;

    const headers = {
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'gh-org-check/1.0'
    };

    if (token && !publicOnly) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const response = await fetch(endpoint, { headers });

    if (response.status === 204) {
      // 204 No Content = user IS a member
      return { isMember: true, username: sanitizedUsername };
    } else if (response.status === 404) {
      // 404 = user is NOT a member (or org doesn't exist)
      return { isMember: false, username: sanitizedUsername };
    } else if (response.status === 401 || response.status === 403) {
      return { isMember: false, error: 'Authentication error - check GitHub token', username: sanitizedUsername };
    } else {
      const body = await response.text();
      return { isMember: false, error: `GitHub API error: ${response.status}`, username: sanitizedUsername };
    }
  } catch (err) {
    return { isMember: false, error: `Request failed: ${err.message}`, username: sanitizedUsername };
  }
}

/**
 * Verify a GitHub user exists
 * @param {string} username
 * @param {string} token
 * @returns {Promise<{exists: boolean, error?: string}>}
 */
async function verifyUserExists(username, token) {
  try {
    const headers = {
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'gh-org-check/1.0'
    };

    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const response = await fetch(
      `${GITHUB_API_BASE}/users/${encodeURIComponent(username)}`,
      { headers }
    );

    if (response.status === 200) {
      return { exists: true };
    } else if (response.status === 404) {
      return { exists: false, error: 'GitHub user not found' };
    } else {
      return { exists: false, error: `GitHub API error: ${response.status}` };
    }
  } catch (err) {
    return { exists: false, error: `Request failed: ${err.message}` };
  }
}

module.exports = {
  checkOrgMembership,
  verifyUserExists
};

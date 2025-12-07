# GitHub Organization Membership Verification for Google Forms

[![CI](https://github.com/YOUR-ORG/gh-org-check/actions/workflows/ci.yml/badge.svg)](https://github.com/YOUR-ORG/gh-org-check/actions/workflows/ci.yml)

Verify that a user's claimed GitHub username is actually a member of your organization before accepting their Google Form submission.

## Architecture

```
┌─────────────────┐     ┌──────────────────┐     ┌────────────────┐
│  Google Form    │────▶│  Azure Function  │────▶│  GitHub API    │
│  + Apps Script  │◀────│  (Verification)  │◀────│  (Org Check)   │
└─────────────────┘     └──────────────────┘     └────────────────┘
```

## Table of Contents

- [Prerequisites](#prerequisites)
- [Setup](#setup)
  - [1. Create a GitHub App](#1-create-a-github-app)
  - [2. Deploy to Azure](#2-deploy-to-azure)
  - [3. Register Google Forms](#3-register-google-forms)
  - [4. Configure Google Form](#4-configure-google-form)
- [Teardown](#teardown)
- [Development](#development)
- [Testing](#testing)
- [API Reference](#api-reference)
- [API Authentication](#api-authentication)
- [Troubleshooting](#troubleshooting)

## Prerequisites

Before starting, ensure you have:

- **Azure CLI** installed and configured
  ```bash
  # Install on macOS
  brew install azure-cli

  # Install on Linux
  curl -sL https://aka.ms/InstallAzureCLIDeb | sudo bash

  # Verify installation
  az --version
  ```

- **Azure Functions Core Tools** (installed automatically by deploy script if missing)
  ```bash
  npm install -g azure-functions-core-tools@4
  ```

- **Node.js 20+** for local development
  ```bash
  node --version  # Should be v20.x or higher
  ```

- **An Azure subscription** with permissions to create resources

- **GitHub organization** membership (you must be a member to verify other members)

## Setup

### 1. Create a GitHub App

GitHub Apps provide secure, short-lived tokens (1 hour) that auto-refresh. This is more secure than Personal Access Tokens.

> **Important:** The GitHub App must be installed on the **organization you're checking membership against**. An app installed on Org A cannot verify membership in Org B. If you can't install an app on the target org, use a Personal Access Token from an org member instead, or set `REQUIRE_PUBLIC_MEMBERSHIP=true` (only checks public membership).

#### Step-by-step:

1. **Navigate to your org's app settings**
   ```
   https://github.com/organizations/YOUR-ORG-NAME/settings/apps
   ```

2. **Click "New GitHub App"**

3. **Fill in the required fields:**

   | Field | Value |
   |-------|-------|
   | GitHub App name | `Org Membership Verifier` (must be unique) |
   | Homepage URL | `https://github.com/YOUR-ORG-NAME` |
   | Webhook | **Uncheck** "Active" |

4. **Set permissions:**
   - Expand **Organization permissions**
   - Set **Members** to **Read-only**
   - Leave all other permissions as "No access"

5. **Set installation scope:**
   - Select **Only on this account**

6. **Click "Create GitHub App"**

7. **Save the App ID** (displayed at the top of the app's settings page)

8. **Generate a private key:**
   - Scroll to "Private keys" section
   - Click **Generate a private key**
   - Save the downloaded `.pem` file securely

9. **Install the app on your organization:**
   - Click **Install App** in the left sidebar
   - Select your organization
   - Click **Install**

### 2. Deploy to Azure

The deployment script automates all Azure resource creation.

#### What gets created:

| Resource | Purpose |
|----------|---------|
| Resource Group | Container for all resources |
| Storage Account | Required by Azure Functions |
| Function App | Hosts the verification API |
| Application Insights | (Optional) Monitoring |

#### Run the deployment:

```bash
# Clone the repository
git clone https://github.com/YOUR-ORG/gh-org-check.git
cd gh-org-check

# Make scripts executable
chmod +x scripts/deploy.sh scripts/teardown.sh

# Run interactive deployment
./scripts/deploy.sh
```

#### Deployment prompts:

The script will ask for:

1. **Resource Group name** (default: `gh-org-check-rg`)
2. **Azure Region** (default: `eastus`)
3. **Storage Account name** (auto-generated unique name)
4. **Function App name** (auto-generated unique name)
5. **GitHub Organization name** (required)
6. **Authentication method:**
   - Option 1: GitHub App (recommended)
   - Option 2: Personal Access Token
7. **GitHub App ID** (if using GitHub App)
8. **GitHub App Private Key** (paste PEM content, then Ctrl+D)
9. **API Secret** (auto-generated, save this!)

#### Deployment output:

```
========================================
  Deployment Complete!
========================================

Your verification API is ready:

  Endpoint: https://gh-org-check-abc123.azurewebsites.net/api/verify-member
  API Secret: a1b2c3d4e5f6...

Test it with:
  curl -X POST https://gh-org-check-abc123.azurewebsites.net/api/verify-member \
    -H 'Content-Type: application/json' \
    -d '{"username": "YOUR_GITHUB_USERNAME", "secret": "a1b2c3d4e5f6..."}'
```

#### Configuration file:

The script saves non-sensitive configuration to `.deploy-config`:

```bash
# View saved configuration
cat .deploy-config
```

This file is used by the teardown script and for redeployments.

### 3. Register Google Forms

Each Google Form that calls your API needs its own unique API key. This provides:
- **Per-form access control**: Revoke a single form's access without affecting others
- **Request signing**: HMAC-SHA256 signatures prevent tampering and replay attacks
- **Audit trail**: Know which form made each request

#### Manage forms with the helper script:

```bash
# Make the script executable
chmod +x scripts/manage-forms.sh

# Add a new form
./scripts/manage-forms.sh add
# You'll be prompted for:
#   - Form ID (from Google Forms URL or viewFormId function)
#   - Form name (for your reference)
# The script generates a unique API key

# List registered forms
./scripts/manage-forms.sh list

# Export for Azure deployment
./scripts/manage-forms.sh export
```

#### Get your Form ID:

1. Open your Google Form in edit mode
2. Click the three dots menu (⋮) → Script editor
3. Paste the code from `google-apps-script/Code.gs`
4. Run the `viewFormId` function
5. Check the execution log for your Form ID

Or extract it from the form URL:
```
https://docs.google.com/forms/d/FORM_ID_HERE/edit
```

#### Update Azure with registered forms:

After adding forms, export and update Azure:

```bash
# Get the ALLOWED_FORMS value
./scripts/manage-forms.sh export

# Update Azure Function App settings
az functionapp config appsettings set \
  --name YOUR-FUNCTION-APP \
  --resource-group YOUR-RESOURCE-GROUP \
  --settings ALLOWED_FORMS='formId1:apiKey1,formId2:apiKey2'
```

### 4. Configure Google Form

#### Create the form:

1. Go to [Google Forms](https://forms.google.com)
2. Create a new form
3. Add these fields:

   | Field | Type | Settings |
   |-------|------|----------|
   | GitHub Username | Short answer | Required |
   | I confirm I am a member of the GitHub organization | Multiple choice (Yes/No) | Required |

4. **Enable email collection:**
   - Click **Settings** (gear icon)
   - Under **Responses**, enable **Collect email addresses**

#### Add the Apps Script:

1. **Open Script Editor:**
   - Click the three dots menu (⋮) in the top right
   - Select **Script editor**

2. **Replace the default code** with the contents of `google-apps-script/Code.gs`

3. **Update the CONFIG section:**
   ```javascript
   const CONFIG = {
     // Your Azure Function URL (from deployment output)
     API_ENDPOINT: 'https://YOUR-FUNCTION.azurewebsites.net/api/verify-member',

     // Authentication mode: 'secure' (recommended) or 'legacy'
     AUTH_MODE: 'secure',

     // For SECURE mode: Form-specific API key (from manage-forms.sh)
     API_KEY: 'your-form-api-key-here',

     // For LEGACY mode (not recommended): Shared API secret
     // API_SECRET: 'your-shared-secret-here',

     // Must match your form field titles EXACTLY
     GITHUB_USERNAME_FIELD: 'GitHub Username',
     ORG_MEMBER_CONFIRMATION_FIELD: 'I confirm I am a member of the GitHub organization',

     // Your organization name (for display in emails)
     ORG_NAME: 'your-org-name'
   };
   ```

4. **Save the script:** File → Save (or Ctrl+S)

#### Set up the trigger:

1. In the script editor, select `setupTriggers` from the function dropdown
2. Click **Run**
3. **Authorize the script:**
   - Click "Review permissions"
   - Select your Google account
   - Click "Advanced" → "Go to Untitled project (unsafe)"
   - Click "Allow"

#### Test the integration:

1. Select `testVerification` from the function dropdown
2. Click **Run**
3. Check the execution log (View → Logs)

#### Verify end-to-end:

1. Submit a test response to your form with a valid org member's username
2. Check that the response appears in the form responses
3. Submit a test with an invalid username
4. Verify the response is deleted and rejection email is sent

## Teardown

Remove all Azure resources when you no longer need the verification service.

### Run the teardown script:

```bash
./scripts/teardown.sh
```

### What it does:

1. **Loads configuration** from `.deploy-config` (if exists)
2. **Shows resources** that will be deleted
3. **Requires confirmation** (type the resource group name)
4. **Deletes the resource group** and all contained resources
5. **Optionally removes** the local `.deploy-config` file

### Manual teardown (alternative):

If you prefer to use Azure CLI directly:

```bash
# List resources in the group
az resource list --resource-group gh-org-check-rg -o table

# Delete the resource group (removes everything)
az group delete --name gh-org-check-rg --yes

# Verify deletion
az group show --name gh-org-check-rg 2>/dev/null || echo "Deleted"
```

### Post-teardown cleanup:

After tearing down Azure resources, also:

1. **Disable the Google Apps Script trigger:**
   - Open the script editor
   - Click the clock icon (Triggers)
   - Delete the `onFormSubmit` trigger

2. **Uninstall the GitHub App** (optional):
   - Go to `https://github.com/organizations/YOUR-ORG/settings/installations`
   - Click "Configure" next to your app
   - Click "Uninstall"

3. **Delete the GitHub App** (optional):
   - Go to `https://github.com/organizations/YOUR-ORG/settings/apps`
   - Click on your app
   - Scroll to "Danger Zone"
   - Click "Delete GitHub App"

## Development

### Local development server:

```bash
# Install dependencies (none currently required)
npm install

# Copy environment template
cp .env.example .env

# Edit .env with your configuration
# For local dev, you can use a PAT for simplicity

# Start with hot reload
npm run dev
```

### Docker development:

```bash
# Start the server
docker-compose up app

# Run in background
docker-compose up -d app

# View logs
docker-compose logs -f app

# Stop
docker-compose down
```

### Environment variables:

See `.env.example` for all available options.

## Testing

### Run tests locally:

```bash
npm test
```

### Run tests in Docker:

```bash
# Using docker-compose
docker-compose run --rm test

# Or build and run directly
docker build -t gh-org-check-test -f Dockerfile.test .
docker run --rm gh-org-check-test
```

### Test coverage:

```bash
npm run test:coverage
```

### CI/CD:

Tests run automatically on every push and pull request via GitHub Actions. See `.github/workflows/ci.yml`.

## API Reference

### POST /api/verify-member

Verify if a GitHub user is a member of the configured organization.

#### Secure Mode (Recommended)

Uses form-specific API keys with HMAC-SHA256 signed requests:

```bash
# Generate signature (the Google Apps Script does this automatically)
# Message format: username:formId:timestamp
# Signature: HMAC-SHA256(message, apiKey)

curl -X POST https://YOUR-FUNCTION.azurewebsites.net/api/verify-member \
  -H "Content-Type: application/json" \
  -d '{
    "username": "octocat",
    "formId": "1FAIpQLSc...",
    "timestamp": 1699900000000,
    "signature": "a1b2c3d4..."
  }'
```

**Secure Mode Parameters:**

| Name | Type | Required | Description |
|------|------|----------|-------------|
| username | string | Yes | GitHub username to verify |
| formId | string | Yes | Google Form ID (must be in ALLOWED_FORMS) |
| timestamp | number | Yes | Unix timestamp in milliseconds |
| signature | string | Yes | HMAC-SHA256 hex signature |

#### Legacy Mode

Uses a shared secret (simpler but less secure):

```bash
curl -X POST https://YOUR-FUNCTION.azurewebsites.net/api/verify-member \
  -H "Content-Type: application/json" \
  -d '{"username": "octocat", "secret": "your-api-secret"}'
```

**Legacy Mode Parameters:**

| Name | Type | Required | Description |
|------|------|----------|-------------|
| username | string | Yes | GitHub username to verify |
| secret | string | Yes | Shared API secret |

#### Response

**Success (200 OK):**

```json
{
  "username": "octocat",
  "organization": "your-org",
  "isMember": true,
  "_authMode": "secure"
}
```

**Error responses:**

| Status | Body | Cause |
|--------|------|-------|
| 400 | `{"error": "Missing username"}` | No username provided |
| 401 | `{"error": "Form ID '...' is not authorized"}` | Form not in ALLOWED_FORMS |
| 401 | `{"error": "Invalid signature"}` | Signature verification failed |
| 401 | `{"error": "Request has expired"}` | Timestamp too old (>5 min) |
| 401 | `{"error": "Invalid API secret"}` | Wrong secret (legacy mode) |
| 500 | `{"error": "..."}` | Server misconfiguration |

## API Authentication

The API supports two authentication modes:

### Secure Mode (Recommended)

Each Google Form gets its own API key. Requests are signed using HMAC-SHA256.

**Benefits:**
- Per-form access control (revoke individual forms)
- Replay attack prevention (timestamp validation)
- Request integrity (signature verification)
- Audit capability (form ID in each request)

**How it works:**

1. Each form is registered with `manage-forms.sh add`
2. The form gets a unique 64-character API key
3. Google Apps Script generates a signature: `HMAC-SHA256(username:formId:timestamp, apiKey)`
4. Server verifies the form ID is allowed and signature is valid
5. Requests older than 5 minutes are rejected

**Setup:**

```bash
# 1. Register your form
./scripts/manage-forms.sh add

# 2. Export and deploy to Azure
./scripts/manage-forms.sh export
az functionapp config appsettings set --name YOUR-FUNC --resource-group YOUR-RG \
  --settings ALLOWED_FORMS='formId1:key1,formId2:key2'

# 3. Update Google Apps Script CONFIG
AUTH_MODE: 'secure'
API_KEY: 'your-form-specific-key'
```

### Legacy Mode

A single shared secret authenticates all requests.

**When to use:**
- Quick testing or prototyping
- Single-form deployments where per-form control isn't needed
- Backwards compatibility with existing setups

**Setup:**

```bash
# Set API_SECRET in Azure
az functionapp config appsettings set --name YOUR-FUNC --resource-group YOUR-RG \
  --settings API_SECRET='your-shared-secret'

# Update Google Apps Script CONFIG
AUTH_MODE: 'legacy'
API_SECRET: 'your-shared-secret'
```

### Key Management

```bash
# Add a new form
./scripts/manage-forms.sh add

# List all registered forms
./scripts/manage-forms.sh list

# Regenerate a compromised key
./scripts/manage-forms.sh regenerate

# Remove a form's access
./scripts/manage-forms.sh remove

# Export for Azure deployment
./scripts/manage-forms.sh export
```

## Troubleshooting

### Deployment issues

**"Azure CLI not found"**
```bash
# Install Azure CLI
brew install azure-cli  # macOS
# or
curl -sL https://aka.ms/InstallAzureCLIDeb | sudo bash  # Linux
```

**"Not logged into Azure"**
```bash
az login
```

**"Storage account name already taken"**
- Storage account names must be globally unique
- The script auto-generates a unique name, but you can specify your own

### Verification issues

**"Verification service error"**
- Check the API endpoint URL is correct
- Verify API_SECRET matches between Apps Script and Azure
- Check Azure Function logs: `az functionapp log tail --name YOUR-FUNC --resource-group YOUR-RG`

**"GitHub user not found"**
- The username doesn't exist on GitHub
- Check for typos (usernames are case-insensitive)

**"GitHub App not installed on organization"**
- Install the app: `https://github.com/organizations/YOUR-ORG/settings/installations`
- Verify GITHUB_APP_ID is correct

**"Authentication error"**
- GitHub App private key may be malformed
- Try re-generating the private key
- Ensure the key is base64 encoded if using environment variables

### API Authentication issues

**"Form ID '...' is not authorized"**
- The form isn't registered in ALLOWED_FORMS
- Run `./scripts/manage-forms.sh add` to register the form
- Update Azure: `./scripts/manage-forms.sh export`

**"Invalid signature"**
- API_KEY in Apps Script doesn't match server's ALLOWED_FORMS
- Regenerate the key: `./scripts/manage-forms.sh regenerate`
- Update both Azure and Google Apps Script with the new key

**"Request has expired"**
- Request timestamp is older than 5 minutes
- Check that the server and client clocks are synchronized
- This can happen if form submission takes too long

**"Missing authentication credentials"**
- Neither secure mode (formId/timestamp/signature) nor legacy mode (secret) params provided
- Check CONFIG.AUTH_MODE in Google Apps Script matches your setup

### Google Forms issues

**Script not triggering**
- Run `setupTriggers` again
- Check script execution logs: Extensions → Apps Script → Executions
- Verify the trigger exists: Apps Script → Triggers (clock icon)

**Emails not sending**
- Email collection must be enabled on the form
- Check Apps Script quotas (100 emails/day for consumer accounts)

## Project Structure

```
gh-org-check/
├── .github/
│   └── workflows/
│       └── ci.yml              # GitHub Actions CI
├── src/
│   ├── auth.js                 # API authentication (HMAC, forms)
│   ├── auth.test.js            # Auth module tests
│   ├── github.js               # GitHub API client
│   ├── github.test.js          # GitHub client tests
│   ├── github-app.js           # GitHub App authentication
│   ├── github-app.test.js      # GitHub App tests
│   ├── server.js               # HTTP server
│   └── server.test.js          # Server tests
├── azure-function/
│   ├── host.json               # Azure Functions config
│   ├── local.settings.json     # Local dev settings
│   └── verify-member/
│       ├── function.json       # Function bindings
│       └── index.js            # Function handler
├── google-apps-script/
│   └── Code.gs                 # Google Forms integration
├── scripts/
│   ├── deploy.sh               # Azure deployment script
│   ├── teardown.sh             # Azure cleanup script
│   └── manage-forms.sh         # Form API key management
├── .allowed-forms.json         # Registered forms (local, gitignored)
├── .env.example                # Environment template
├── .gitignore
├── docker-compose.yml          # Dev/test orchestration
├── Dockerfile                  # Production image
├── Dockerfile.test             # Test runner image
├── package.json
└── README.md
```

## License

MIT

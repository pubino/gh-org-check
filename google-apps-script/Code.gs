/**
 * Google Apps Script for GitHub Organization Membership Verification
 *
 * This script integrates with Google Forms to verify that a user's claimed
 * GitHub username is actually a member of your organization before allowing
 * form submission.
 *
 * SETUP INSTRUCTIONS:
 * 1. Open your Google Form in edit mode
 * 2. Click the three dots menu > Script editor
 * 3. Replace the contents with this script
 * 4. Update the CONFIG section below
 * 5. Save and run setupTriggers()
 */

// ============== CONFIGURATION ==============
const CONFIG = {
  // Your verification API endpoint
  // For Azure: https://your-function-app.azurewebsites.net/api/verify-member
  API_ENDPOINT: 'YOUR_API_ENDPOINT_HERE',

  // Authentication mode: 'secure' (recommended) or 'legacy'
  AUTH_MODE: 'secure',

  // For SECURE mode: Form-specific API key (get from server admin)
  // This key is unique to this form and can be revoked independently
  API_KEY: 'YOUR_FORM_API_KEY_HERE',

  // For LEGACY mode: Shared API secret (less secure, for backwards compatibility)
  // API_SECRET: 'YOUR_API_SECRET_HERE',

  // Form field titles (must match exactly)
  GITHUB_USERNAME_FIELD: 'GitHub Username',
  ORG_MEMBER_CONFIRMATION_FIELD: 'I confirm I am a member of the GitHub organization',

  // Your organization name (for display purposes)
  ORG_NAME: 'your-org-name'
};

/**
 * Get the Google Form ID
 * @returns {string} The form ID
 */
function getFormId() {
  return FormApp.getActiveForm().getId();
}

/**
 * Generate HMAC-SHA256 signature for secure API authentication
 * @param {string} username - GitHub username
 * @param {string} formId - Google Form ID
 * @param {number} timestamp - Unix timestamp in milliseconds
 * @param {string} apiKey - Form-specific API key
 * @returns {string} Hex-encoded signature
 */
function generateSignature(username, formId, timestamp, apiKey) {
  const message = username + ':' + formId + ':' + timestamp;
  const signature = Utilities.computeHmacSha256Signature(message, apiKey);
  return signature.map(function(byte) {
    return ('0' + (byte & 0xFF).toString(16)).slice(-2);
  }).join('');
}

/**
 * Run this function ONCE to set up the form submission trigger
 */
function setupTriggers() {
  const form = FormApp.getActiveForm();

  // Remove existing triggers
  const triggers = ScriptApp.getProjectTriggers();
  triggers.forEach(function(trigger) {
    if (trigger.getHandlerFunction() === 'onFormSubmit') {
      ScriptApp.deleteTrigger(trigger);
    }
  });

  // Create new trigger
  ScriptApp.newTrigger('onFormSubmit')
    .forForm(form)
    .onFormSubmit()
    .create();

  Logger.log('Trigger created successfully!');
  Logger.log('Form ID: ' + form.getId());
  Logger.log('Auth mode: ' + CONFIG.AUTH_MODE);
}

/**
 * Validates a GitHub username against the organization
 * @param {string} username - The GitHub username to verify
 * @returns {Object} - {valid: boolean, message: string}
 */
function verifyGitHubMembership(username) {
  if (!username || username.trim() === '') {
    return { valid: false, message: 'GitHub username is required' };
  }

  try {
    var payload;
    var formId = getFormId();
    var timestamp = Date.now();

    if (CONFIG.AUTH_MODE === 'secure') {
      // Secure mode: HMAC-signed request with timestamp
      var signature = generateSignature(username.trim(), formId, timestamp, CONFIG.API_KEY);
      payload = {
        username: username.trim(),
        formId: formId,
        timestamp: timestamp,
        signature: signature
      };
    } else {
      // Legacy mode: Shared secret
      payload = {
        username: username.trim(),
        secret: CONFIG.API_SECRET
      };
    }

    var options = {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify(payload),
      muteHttpExceptions: true
    };

    var response = UrlFetchApp.fetch(CONFIG.API_ENDPOINT, options);
    var statusCode = response.getResponseCode();
    var responseText = response.getContentText();

    if (statusCode !== 200) {
      Logger.log('API error: ' + statusCode + ' - ' + responseText);
      return {
        valid: false,
        message: 'Verification service error. Please try again later.'
      };
    }

    var result = JSON.parse(responseText);

    if (result.isMember) {
      return {
        valid: true,
        message: 'Verified: ' + result.username + ' is a member of ' + CONFIG.ORG_NAME
      };
    } else {
      var message = 'The GitHub username "' + result.username + '" is not a member of ' + CONFIG.ORG_NAME;
      if (result.error) {
        message = result.error;
      }
      return { valid: false, message: message };
    }

  } catch (error) {
    Logger.log('Verification error: ' + error.toString());
    return {
      valid: false,
      message: 'Verification failed: ' + error.message
    };
  }
}

/**
 * Form submission handler
 * This function runs when the form is submitted
 */
function onFormSubmit(e) {
  var form = FormApp.getActiveForm();
  var responses = e.response.getItemResponses();

  var githubUsername = null;
  var confirmedMember = false;

  // Extract responses
  for (var i = 0; i < responses.length; i++) {
    var response = responses[i];
    var title = response.getItem().getTitle();
    var answer = response.getResponse();

    if (title === CONFIG.GITHUB_USERNAME_FIELD) {
      githubUsername = answer;
    }

    if (title === CONFIG.ORG_MEMBER_CONFIRMATION_FIELD) {
      // Handle checkbox or multiple choice
      confirmedMember = answer === 'Yes' ||
                        answer === true ||
                        (Array.isArray(answer) && answer.indexOf('Yes') !== -1);
    }
  }

  // Validate confirmation checkbox
  if (!confirmedMember) {
    rejectSubmission(e, form, 'You must confirm that you are a member of the organization.');
    return;
  }

  // Verify GitHub membership
  var verification = verifyGitHubMembership(githubUsername);

  if (!verification.valid) {
    rejectSubmission(e, form, verification.message);
    return;
  }

  // Submission is valid - log success
  Logger.log('Valid submission from: ' + githubUsername);
}

/**
 * Rejects a form submission
 * Note: Google Forms doesn't support true rejection, so we:
 * 1. Delete the response from the form
 * 2. Send an email notification to the respondent (if email collection is enabled)
 */
function rejectSubmission(e, form, reason) {
  var responseId = e.response.getId();
  var respondentEmail = e.response.getRespondentEmail();

  Logger.log('Rejecting submission: ' + reason);

  // Delete the response
  try {
    form.deleteResponse(responseId);
    Logger.log('Response deleted successfully');
  } catch (error) {
    Logger.log('Could not delete response: ' + error.toString());
  }

  // Notify the respondent if we have their email
  if (respondentEmail) {
    try {
      var subject = 'Form Submission Rejected - GitHub Verification Failed';
      var body = 'Your form submission was rejected for the following reason:\n\n' +
                 reason + '\n\n' +
                 'Please verify your GitHub username and organization membership, then try again.\n\n' +
                 'Form: ' + form.getTitle();

      MailApp.sendEmail(respondentEmail, subject, body);
      Logger.log('Rejection email sent to: ' + respondentEmail);
    } catch (error) {
      Logger.log('Could not send rejection email: ' + error.toString());
    }
  }
}

/**
 * Test the verification without submitting the form
 * Run this from the script editor to test your configuration
 */
function testVerification() {
  var testUsername = 'octocat'; // Change this to test with a real username
  Logger.log('Testing verification for: ' + testUsername);
  Logger.log('Form ID: ' + getFormId());
  Logger.log('Auth mode: ' + CONFIG.AUTH_MODE);

  var result = verifyGitHubMembership(testUsername);
  Logger.log('Result: ' + JSON.stringify(result));
}

/**
 * Test signature generation (for debugging)
 */
function testSignature() {
  var username = 'testuser';
  var formId = getFormId();
  var timestamp = Date.now();
  var signature = generateSignature(username, formId, timestamp, CONFIG.API_KEY);

  Logger.log('Username: ' + username);
  Logger.log('Form ID: ' + formId);
  Logger.log('Timestamp: ' + timestamp);
  Logger.log('Signature: ' + signature);
}

/**
 * View Form ID (useful for server configuration)
 */
function viewFormId() {
  var formId = getFormId();
  Logger.log('This form\'s ID is: ' + formId);
  Logger.log('Use this ID when configuring ALLOWED_FORMS on the server');
}

/**
 * View recent form responses and their verification status
 */
function viewRecentResponses() {
  var form = FormApp.getActiveForm();
  var responses = form.getResponses();
  var recentResponses = responses.slice(-10); // Last 10

  for (var i = 0; i < recentResponses.length; i++) {
    var response = recentResponses[i];
    var itemResponses = response.getItemResponses();
    var username = 'N/A';

    for (var j = 0; j < itemResponses.length; j++) {
      var item = itemResponses[j];
      if (item.getItem().getTitle() === CONFIG.GITHUB_USERNAME_FIELD) {
        username = item.getResponse();
        break;
      }
    }

    Logger.log('Response ID: ' + response.getId() +
               ', Username: ' + username +
               ', Timestamp: ' + response.getTimestamp());
  }
}

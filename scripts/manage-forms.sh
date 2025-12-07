#!/bin/bash
#
# GitHub Org Check - Form API Key Management
# Generate, list, and manage API keys for Google Forms
#

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"
FORMS_FILE="$PROJECT_ROOT/.allowed-forms.json"

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

print_header() {
    echo -e "\n${BLUE}========================================${NC}"
    echo -e "${BLUE}  $1${NC}"
    echo -e "${BLUE}========================================${NC}\n"
}

# Initialize forms file if it doesn't exist
init_forms_file() {
    if [[ ! -f "$FORMS_FILE" ]]; then
        echo "[]" > "$FORMS_FILE"
    fi
}

# Generate a random API key
generate_key() {
    openssl rand -hex 32
}

# Add a new form
add_form() {
    init_forms_file

    print_header "Add New Form"

    read -p "Form ID (from Google Forms URL or viewFormId function): " FORM_ID
    if [[ -z "$FORM_ID" ]]; then
        echo -e "${RED}Form ID is required${NC}"
        exit 1
    fi

    read -p "Form name (for your reference): " FORM_NAME
    FORM_NAME="${FORM_NAME:-Unnamed Form}"

    API_KEY=$(generate_key)

    # Add to JSON file using Node.js (available since we're in a Node project)
    node -e "
        const fs = require('fs');
        const forms = JSON.parse(fs.readFileSync('$FORMS_FILE', 'utf8'));

        // Check if form already exists
        const existing = forms.find(f => f.formId === '$FORM_ID');
        if (existing) {
            console.error('Form ID already exists!');
            process.exit(1);
        }

        forms.push({
            formId: '$FORM_ID',
            apiKey: '$API_KEY',
            name: '$FORM_NAME',
            createdAt: new Date().toISOString()
        });

        fs.writeFileSync('$FORMS_FILE', JSON.stringify(forms, null, 2));
    "

    echo ""
    echo -e "${GREEN}Form added successfully!${NC}"
    echo ""
    echo "Form ID: $FORM_ID"
    echo "Name: $FORM_NAME"
    echo -e "API Key: ${YELLOW}$API_KEY${NC}"
    echo ""
    echo -e "${YELLOW}Save this API key! You'll need it for the Google Apps Script.${NC}"
    echo ""
    echo "Next steps:"
    echo "1. Copy the API Key above"
    echo "2. Update your Google Apps Script CONFIG:"
    echo "   API_KEY: '$API_KEY'"
    echo "3. Run: ./scripts/manage-forms.sh export"
    echo "4. Update Azure with the new ALLOWED_FORMS value"
}

# List all forms
list_forms() {
    init_forms_file

    print_header "Registered Forms"

    node -e "
        const fs = require('fs');
        const forms = JSON.parse(fs.readFileSync('$FORMS_FILE', 'utf8'));

        if (forms.length === 0) {
            console.log('No forms registered yet.');
            console.log('Run: ./scripts/manage-forms.sh add');
            return;
        }

        forms.forEach((form, i) => {
            console.log(\`\${i + 1}. \${form.name}\`);
            console.log(\`   Form ID: \${form.formId}\`);
            console.log(\`   API Key: \${form.apiKey.substring(0, 8)}...\${form.apiKey.substring(56)}\`);
            console.log(\`   Created: \${form.createdAt || 'Unknown'}\`);
            console.log('');
        });
    "
}

# Remove a form
remove_form() {
    init_forms_file

    print_header "Remove Form"

    list_forms

    read -p "Enter Form ID to remove: " FORM_ID
    if [[ -z "$FORM_ID" ]]; then
        echo -e "${RED}Form ID is required${NC}"
        exit 1
    fi

    node -e "
        const fs = require('fs');
        let forms = JSON.parse(fs.readFileSync('$FORMS_FILE', 'utf8'));

        const index = forms.findIndex(f => f.formId === '$FORM_ID');
        if (index === -1) {
            console.error('Form not found');
            process.exit(1);
        }

        const removed = forms.splice(index, 1)[0];
        fs.writeFileSync('$FORMS_FILE', JSON.stringify(forms, null, 2));

        console.log('Removed form: ' + removed.name);
    "

    echo -e "${GREEN}Form removed.${NC}"
    echo ""
    echo "Remember to update Azure with the new ALLOWED_FORMS value:"
    echo "./scripts/manage-forms.sh export"
}

# Regenerate API key for a form
regenerate_key() {
    init_forms_file

    print_header "Regenerate API Key"

    list_forms

    read -p "Enter Form ID to regenerate key: " FORM_ID
    if [[ -z "$FORM_ID" ]]; then
        echo -e "${RED}Form ID is required${NC}"
        exit 1
    fi

    NEW_KEY=$(generate_key)

    node -e "
        const fs = require('fs');
        let forms = JSON.parse(fs.readFileSync('$FORMS_FILE', 'utf8'));

        const form = forms.find(f => f.formId === '$FORM_ID');
        if (!form) {
            console.error('Form not found');
            process.exit(1);
        }

        form.apiKey = '$NEW_KEY';
        form.regeneratedAt = new Date().toISOString();

        fs.writeFileSync('$FORMS_FILE', JSON.stringify(forms, null, 2));

        console.log('Key regenerated for: ' + form.name);
    "

    echo ""
    echo -e "New API Key: ${YELLOW}$NEW_KEY${NC}"
    echo ""
    echo -e "${YELLOW}Update your Google Apps Script with this new key!${NC}"
    echo ""
    echo "Then update Azure:"
    echo "./scripts/manage-forms.sh export"
}

# Export for Azure
export_forms() {
    init_forms_file

    print_header "Export for Azure"

    # Generate comma-separated format
    COMMA_FORMAT=$(node -e "
        const fs = require('fs');
        const forms = JSON.parse(fs.readFileSync('$FORMS_FILE', 'utf8'));
        console.log(forms.map(f => f.formId + ':' + f.apiKey).join(','));
    ")

    # Generate JSON format
    JSON_FORMAT=$(node -e "
        const fs = require('fs');
        const forms = JSON.parse(fs.readFileSync('$FORMS_FILE', 'utf8'));
        console.log(JSON.stringify(forms.map(f => ({ formId: f.formId, apiKey: f.apiKey, name: f.name }))));
    ")

    echo "Set ALLOWED_FORMS in Azure to one of these formats:"
    echo ""
    echo -e "${GREEN}Comma-separated (shorter):${NC}"
    echo "$COMMA_FORMAT"
    echo ""
    echo -e "${GREEN}JSON (includes names):${NC}"
    echo "$JSON_FORMAT"
    echo ""
    echo "To update Azure directly:"
    echo -e "${YELLOW}az functionapp config appsettings set --name YOUR-FUNC --resource-group YOUR-RG --settings ALLOWED_FORMS='$COMMA_FORMAT'${NC}"
}

# Show usage
usage() {
    echo "Usage: $0 <command>"
    echo ""
    echo "Commands:"
    echo "  add         Add a new Google Form and generate its API key"
    echo "  list        List all registered forms"
    echo "  remove      Remove a form"
    echo "  regenerate  Regenerate API key for a form"
    echo "  export      Export ALLOWED_FORMS value for Azure"
    echo ""
    echo "Examples:"
    echo "  $0 add        # Add a new form"
    echo "  $0 list       # Show all forms"
    echo "  $0 export     # Get value for Azure"
}

# Main
case "${1:-}" in
    add)
        add_form
        ;;
    list)
        list_forms
        ;;
    remove)
        remove_form
        ;;
    regenerate)
        regenerate_key
        ;;
    export)
        export_forms
        ;;
    *)
        usage
        ;;
esac

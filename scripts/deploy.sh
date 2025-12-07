#!/bin/bash
#
# GitHub Org Check - Azure Function App Deployment Script
# Uses Azure CLI for Infrastructure as Code deployment
#
set -e

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Default values
DEFAULT_LOCATION="eastus"
DEFAULT_RUNTIME="node"
DEFAULT_RUNTIME_VERSION="20"

# Configuration file
CONFIG_FILE=".deploy-config"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"

print_header() {
    echo -e "\n${BLUE}========================================${NC}"
    echo -e "${BLUE}  $1${NC}"
    echo -e "${BLUE}========================================${NC}\n"
}

print_step() {
    echo -e "${GREEN}→ $1${NC}"
}

print_warning() {
    echo -e "${YELLOW}⚠ $1${NC}"
}

print_error() {
    echo -e "${RED}✖ $1${NC}"
}

print_success() {
    echo -e "${GREEN}✓ $1${NC}"
}

# Check prerequisites
check_prerequisites() {
    print_header "Checking Prerequisites"

    if ! command -v az &> /dev/null; then
        print_error "Azure CLI (az) is not installed. Please install it first."
        echo "Visit: https://docs.microsoft.com/en-us/cli/azure/install-azure-cli"
        exit 1
    fi
    print_success "Azure CLI found"

    if ! command -v func &> /dev/null; then
        print_warning "Azure Functions Core Tools (func) not found."
        echo "Installing via npm..."
        npm install -g azure-functions-core-tools@4 --unsafe-perm true
    fi
    print_success "Azure Functions Core Tools found"

    # Check if logged in
    if ! az account show &> /dev/null; then
        print_warning "Not logged into Azure. Starting login..."
        az login
    fi
    print_success "Logged into Azure"

    # Show current subscription
    SUBSCRIPTION=$(az account show --query name -o tsv)
    echo -e "  Using subscription: ${YELLOW}$SUBSCRIPTION${NC}"
}

# Load or create configuration
load_config() {
    if [[ -f "$PROJECT_ROOT/$CONFIG_FILE" ]]; then
        source "$PROJECT_ROOT/$CONFIG_FILE"
        print_success "Loaded existing configuration from $CONFIG_FILE"
    fi
}

save_config() {
    cat > "$PROJECT_ROOT/$CONFIG_FILE" << EOF
# GitHub Org Check Deployment Configuration
# Generated on $(date)

RESOURCE_GROUP="$RESOURCE_GROUP"
LOCATION="$LOCATION"
STORAGE_ACCOUNT="$STORAGE_ACCOUNT"
FUNCTION_APP="$FUNCTION_APP"
GITHUB_ORG="$GITHUB_ORG"
EOF
    print_success "Configuration saved to $CONFIG_FILE"
}

# Prompt for configuration
prompt_config() {
    print_header "Configuration"

    # Resource Group
    if [[ -z "$RESOURCE_GROUP" ]]; then
        read -p "Resource Group name [gh-org-check-rg]: " RESOURCE_GROUP
        RESOURCE_GROUP="${RESOURCE_GROUP:-gh-org-check-rg}"
    else
        echo "Resource Group: $RESOURCE_GROUP"
    fi

    # Location
    if [[ -z "$LOCATION" ]]; then
        read -p "Azure Region [$DEFAULT_LOCATION]: " LOCATION
        LOCATION="${LOCATION:-$DEFAULT_LOCATION}"
    else
        echo "Location: $LOCATION"
    fi

    # Storage Account (must be globally unique, lowercase, no hyphens)
    if [[ -z "$STORAGE_ACCOUNT" ]]; then
        DEFAULT_STORAGE="ghorgcheck$(openssl rand -hex 4)"
        read -p "Storage Account name [$DEFAULT_STORAGE]: " STORAGE_ACCOUNT
        STORAGE_ACCOUNT="${STORAGE_ACCOUNT:-$DEFAULT_STORAGE}"
    else
        echo "Storage Account: $STORAGE_ACCOUNT"
    fi

    # Function App (must be globally unique)
    if [[ -z "$FUNCTION_APP" ]]; then
        DEFAULT_FUNC="gh-org-check-$(openssl rand -hex 4)"
        read -p "Function App name [$DEFAULT_FUNC]: " FUNCTION_APP
        FUNCTION_APP="${FUNCTION_APP:-$DEFAULT_FUNC}"
    else
        echo "Function App: $FUNCTION_APP"
    fi

    # GitHub Organization
    if [[ -z "$GITHUB_ORG" ]]; then
        read -p "GitHub Organization name: " GITHUB_ORG
        if [[ -z "$GITHUB_ORG" ]]; then
            print_error "GitHub Organization is required"
            exit 1
        fi
    else
        echo "GitHub Organization: $GITHUB_ORG"
    fi

    echo ""
}

# Prompt for secrets (not saved to config file)
prompt_secrets() {
    print_header "Secrets Configuration"

    echo "Choose authentication method:"
    echo "  1) GitHub App (recommended - more secure)"
    echo "  2) Personal Access Token"
    read -p "Selection [1]: " AUTH_METHOD
    AUTH_METHOD="${AUTH_METHOD:-1}"

    if [[ "$AUTH_METHOD" == "1" ]]; then
        AUTH_TYPE="app"
        read -p "GitHub App ID: " GITHUB_APP_ID
        if [[ -z "$GITHUB_APP_ID" ]]; then
            print_error "GitHub App ID is required"
            exit 1
        fi

        echo "GitHub App Private Key (paste the PEM content, then press Ctrl+D):"
        GITHUB_APP_PRIVATE_KEY=$(cat)
        if [[ -z "$GITHUB_APP_PRIVATE_KEY" ]]; then
            print_error "GitHub App Private Key is required"
            exit 1
        fi
        # Base64 encode for storage
        GITHUB_APP_PRIVATE_KEY_B64=$(echo "$GITHUB_APP_PRIVATE_KEY" | base64)
    else
        AUTH_TYPE="pat"
        read -p "GitHub Personal Access Token: " GITHUB_TOKEN
        if [[ -z "$GITHUB_TOKEN" ]]; then
            print_error "GitHub Token is required"
            exit 1
        fi
    fi

    # API Secret
    echo ""
    DEFAULT_API_SECRET=$(openssl rand -hex 32)
    read -p "API Secret [$DEFAULT_API_SECRET]: " API_SECRET
    API_SECRET="${API_SECRET:-$DEFAULT_API_SECRET}"

    echo ""
    print_warning "Save this API Secret - you'll need it for Google Apps Script:"
    echo -e "${YELLOW}$API_SECRET${NC}"
    echo ""
}

# Create Azure resources
create_resources() {
    print_header "Creating Azure Resources"

    # Create Resource Group
    print_step "Creating Resource Group: $RESOURCE_GROUP"
    az group create \
        --name "$RESOURCE_GROUP" \
        --location "$LOCATION" \
        --output none
    print_success "Resource Group created"

    # Create Storage Account
    print_step "Creating Storage Account: $STORAGE_ACCOUNT"
    az storage account create \
        --name "$STORAGE_ACCOUNT" \
        --resource-group "$RESOURCE_GROUP" \
        --location "$LOCATION" \
        --sku Standard_LRS \
        --output none
    print_success "Storage Account created"

    # Create Function App
    print_step "Creating Function App: $FUNCTION_APP"
    az functionapp create \
        --name "$FUNCTION_APP" \
        --resource-group "$RESOURCE_GROUP" \
        --storage-account "$STORAGE_ACCOUNT" \
        --consumption-plan-location "$LOCATION" \
        --runtime "$DEFAULT_RUNTIME" \
        --runtime-version "$DEFAULT_RUNTIME_VERSION" \
        --functions-version 4 \
        --output none
    print_success "Function App created"
}

# Configure app settings
configure_app() {
    print_header "Configuring Application Settings"

    print_step "Setting environment variables..."

    SETTINGS="GITHUB_ORG=$GITHUB_ORG API_SECRET=$API_SECRET"

    if [[ "$AUTH_TYPE" == "app" ]]; then
        SETTINGS="$SETTINGS GITHUB_APP_ID=$GITHUB_APP_ID GITHUB_APP_PRIVATE_KEY=$GITHUB_APP_PRIVATE_KEY_B64"
    else
        SETTINGS="$SETTINGS GITHUB_TOKEN=$GITHUB_TOKEN"
    fi

    az functionapp config appsettings set \
        --name "$FUNCTION_APP" \
        --resource-group "$RESOURCE_GROUP" \
        --settings $SETTINGS \
        --output none

    print_success "Application settings configured"
}

# Deploy function code
deploy_function() {
    print_header "Deploying Function Code"

    cd "$PROJECT_ROOT/azure-function"

    print_step "Publishing to Azure..."
    func azure functionapp publish "$FUNCTION_APP"

    cd "$PROJECT_ROOT"
    print_success "Function deployed"
}

# Show deployment summary
show_summary() {
    print_header "Deployment Complete!"

    FUNCTION_URL="https://$FUNCTION_APP.azurewebsites.net/api/verify-member"

    echo "Your verification API is ready:"
    echo ""
    echo -e "  ${GREEN}Endpoint:${NC} $FUNCTION_URL"
    echo -e "  ${GREEN}API Secret:${NC} $API_SECRET"
    echo ""
    echo "Test it with:"
    echo -e "  ${YELLOW}curl -X POST $FUNCTION_URL \\${NC}"
    echo -e "  ${YELLOW}  -H 'Content-Type: application/json' \\${NC}"
    echo -e "  ${YELLOW}  -d '{\"username\": \"YOUR_GITHUB_USERNAME\", \"secret\": \"$API_SECRET\"}'${NC}"
    echo ""
    echo "Next steps:"
    echo "  1. Update Google Apps Script with:"
    echo "     - API_ENDPOINT: $FUNCTION_URL"
    echo "     - API_SECRET: $API_SECRET"
    echo "  2. Test the integration with your Google Form"
    echo ""

    save_config
}

# Main execution
main() {
    print_header "GitHub Org Check - Azure Deployment"

    check_prerequisites
    load_config
    prompt_config
    prompt_secrets

    echo ""
    read -p "Ready to deploy? [Y/n]: " CONFIRM
    if [[ "$CONFIRM" =~ ^[Nn] ]]; then
        echo "Deployment cancelled."
        exit 0
    fi

    create_resources
    configure_app
    deploy_function
    show_summary
}

main "$@"

#!/bin/bash
#
# GitHub Org Check - Azure Resource Teardown Script
# Removes all Azure resources created by deploy.sh
#
set -e

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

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
    if ! command -v az &> /dev/null; then
        print_error "Azure CLI (az) is not installed."
        exit 1
    fi

    if ! az account show &> /dev/null; then
        print_error "Not logged into Azure. Run 'az login' first."
        exit 1
    fi
}

# Load configuration
load_config() {
    if [[ -f "$PROJECT_ROOT/$CONFIG_FILE" ]]; then
        source "$PROJECT_ROOT/$CONFIG_FILE"
        return 0
    else
        return 1
    fi
}

# Prompt for resource group if not in config
prompt_resource_group() {
    if [[ -z "$RESOURCE_GROUP" ]]; then
        echo "No configuration file found."
        echo ""
        echo "Available resource groups:"
        az group list --query "[].name" -o tsv | head -20
        echo ""
        read -p "Enter Resource Group name to delete: " RESOURCE_GROUP
        if [[ -z "$RESOURCE_GROUP" ]]; then
            print_error "Resource Group name is required"
            exit 1
        fi
    fi
}

# Show resources that will be deleted
show_resources() {
    print_header "Resources to be Deleted"

    echo "The following resources will be permanently deleted:"
    echo ""

    # Check if resource group exists
    if ! az group show --name "$RESOURCE_GROUP" &> /dev/null; then
        print_error "Resource Group '$RESOURCE_GROUP' not found"
        exit 1
    fi

    # List resources in the group
    echo -e "${YELLOW}Resource Group:${NC} $RESOURCE_GROUP"
    echo ""
    echo "Resources in this group:"
    az resource list --resource-group "$RESOURCE_GROUP" --query "[].{Name:name, Type:type}" -o table

    echo ""
}

# Delete resources
delete_resources() {
    print_header "Deleting Resources"

    print_warning "This action is IRREVERSIBLE!"
    echo ""
    read -p "Type the resource group name to confirm deletion [$RESOURCE_GROUP]: " CONFIRM

    if [[ "$CONFIRM" != "$RESOURCE_GROUP" ]]; then
        print_error "Confirmation failed. Aborting."
        exit 1
    fi

    print_step "Deleting Resource Group: $RESOURCE_GROUP"
    print_warning "This may take several minutes..."

    az group delete \
        --name "$RESOURCE_GROUP" \
        --yes \
        --no-wait

    print_success "Deletion initiated (running in background)"
    echo ""
    echo "You can check the status with:"
    echo -e "  ${YELLOW}az group show --name $RESOURCE_GROUP 2>/dev/null || echo 'Deleted'${NC}"
}

# Clean up local config
cleanup_config() {
    if [[ -f "$PROJECT_ROOT/$CONFIG_FILE" ]]; then
        read -p "Remove local configuration file? [Y/n]: " REMOVE_CONFIG
        if [[ ! "$REMOVE_CONFIG" =~ ^[Nn] ]]; then
            rm "$PROJECT_ROOT/$CONFIG_FILE"
            print_success "Configuration file removed"
        fi
    fi
}

# Show completion message
show_summary() {
    print_header "Teardown Initiated"

    echo "The following have been scheduled for deletion:"
    echo "  - Resource Group: $RESOURCE_GROUP"
    echo "  - All resources within the group"
    echo ""
    echo "The deletion is running in the background and may take a few minutes."
    echo ""
    print_warning "Remember to also:"
    echo "  1. Remove or disable the Google Apps Script trigger"
    echo "  2. Revoke the GitHub App installation (if applicable)"
    echo "  3. Delete the GitHub App (if no longer needed)"
}

# Main execution
main() {
    print_header "GitHub Org Check - Azure Teardown"

    check_prerequisites

    if load_config; then
        print_success "Loaded configuration from $CONFIG_FILE"
    fi

    prompt_resource_group
    show_resources
    delete_resources
    cleanup_config
    show_summary
}

main "$@"

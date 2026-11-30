terraform {
  required_version = ">= 1.9"

  # Free HCP Terraform workspace. TF_CLOUD_ORGANIZATION and TF_WORKSPACE select it,
  # so no account name is committed. Local state is never used.
  cloud {}

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.0"
    }
    github = {
      source  = "integrations/github"
      version = "~> 6.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }
}

# Credentials come from the workspace's sensitive environment variables:
# CLOUDFLARE_API_TOKEN and GITHUB_TOKEN. They are never committed or passed as variables.
provider "cloudflare" {}

provider "github" {
  owner = var.github_owner
}

variable "cloudflare_account_id" {
  description = "Free Cloudflare account that owns the portal's D1 database and Worker."
  type        = string

  validation {
    condition     = can(regex("^[0-9a-f]{32}$", var.cloudflare_account_id))
    error_message = "Use the 32-character hexadecimal Cloudflare account ID."
  }
}

variable "github_owner" {
  type    = string
  default = "alexaca79"
}

variable "github_repository" {
  type    = string
  default = "dram-society-atlas"
}

variable "d1_database_name" {
  description = "Must match portal/wrangler.jsonc and the migration command."
  type        = string
  default     = "dram-ledger"
}

variable "existing_d1_database_id" {
  description = "UUID of a D1 database created before Terraform. Set it once to adopt that database instead of creating a second, empty one."
  type        = string
  default     = null

  validation {
    condition     = var.existing_d1_database_id == null || can(regex("^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$", var.existing_d1_database_id))
    error_message = "Use the database UUID printed by wrangler d1 create."
  }
}

variable "portal_url" {
  description = "HTTPS origin of the deployed Worker; leave empty until it has been deployed once."
  type        = string
  default     = ""

  validation {
    condition     = var.portal_url == "" || can(regex("^https://[a-zA-Z0-9.-]+$", var.portal_url))
    error_message = "Use an HTTPS origin with no path, query or credentials."
  }
}

variable "portal_enabled" {
  description = "Turns on Worker deployment in the portal workflow. Enable only after the secrets are in place."
  type        = bool
  default     = false
}

variable "ledger_data_source" {
  description = "legacy until the reviewed history is imported, then worker."
  type        = string
  default     = "legacy"

  validation {
    condition     = contains(["legacy", "canonical", "worker"], var.ledger_data_source)
    error_message = "Use legacy, canonical or worker."
  }
}

variable "pipeline_token_rotation" {
  description = "Change this value to mint a new automation token; the portal workflow then pushes it to the Worker."
  type        = string
  default     = "1"
}

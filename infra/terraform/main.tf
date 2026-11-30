locals {
  repository = "${var.github_owner}/${var.github_repository}"
  d1_id      = var.existing_d1_database_id
}

# The free D1 database that stores meetings, ratings and research jobs.
# Terraform owns the database; wrangler owns the schema migrations and the Worker.
resource "cloudflare_d1_database" "ledger" {
  account_id = var.cloudflare_account_id
  name       = var.d1_database_name

  lifecycle {
    prevent_destroy = true
    # Changing any of these would replace the database and lose every meeting.
    ignore_changes = [primary_location_hint, jurisdiction, read_replication]
  }
}

# Adopts the database that was created by hand, once, without recreating it.
import {
  for_each = local.d1_id == null ? toset([]) : toset([local.d1_id])
  to       = cloudflare_d1_database.ledger
  id       = "${var.cloudflare_account_id}/${import.key}"
}

# Machine tokens are generated here, never typed. The two Actions secrets below carry them to
# the Worker (portal.yml pushes them with wrangler) and to the ledger workflow.
resource "random_password" "pipeline_token" {
  length  = 48
  special = false
  keepers = { rotation = var.pipeline_token_rotation }
}

resource "random_password" "import_token" {
  length  = 48
  special = false
  keepers = { rotation = var.pipeline_token_rotation }
}

resource "github_actions_secret" "pipeline_token" {
  repository      = var.github_repository
  secret_name     = "PORTAL_PIPELINE_TOKEN"
  plaintext_value = random_password.pipeline_token.result
}

resource "github_actions_secret" "import_token" {
  repository      = var.github_repository
  secret_name     = "PORTAL_IMPORT_TOKEN"
  plaintext_value = random_password.import_token.result
}

resource "github_actions_variable" "cloudflare_account_id" {
  repository    = var.github_repository
  variable_name = "CLOUDFLARE_ACCOUNT_ID"
  value         = var.cloudflare_account_id
}

resource "github_actions_variable" "d1_database_id" {
  repository    = var.github_repository
  variable_name = "PORTAL_D1_DATABASE_ID"
  value         = cloudflare_d1_database.ledger.id
}

resource "github_actions_variable" "portal_enabled" {
  repository    = var.github_repository
  variable_name = "PORTAL_ENABLED"
  value         = tostring(var.portal_enabled)
}

resource "github_actions_variable" "ledger_data_source" {
  repository    = var.github_repository
  variable_name = "LEDGER_DATA_SOURCE"
  value         = var.ledger_data_source
}

resource "github_actions_variable" "portal_url" {
  count         = var.portal_url == "" ? 0 : 1
  repository    = var.github_repository
  variable_name = "PORTAL_URL"
  value         = var.portal_url
}

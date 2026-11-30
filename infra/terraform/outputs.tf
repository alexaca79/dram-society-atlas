output "d1_database_id" {
  description = "Goes into PORTAL_D1_DATABASE_ID; the portal workflow injects it into wrangler.jsonc."
  value       = cloudflare_d1_database.ledger.id
}

# Read by scripts/deploy.ts to configure the Worker.
output "bucket" {
  value = cloudflare_r2_bucket.files.name
}

output "s3_endpoint" {
  value = "https://${var.account_id}.r2.cloudflarestorage.com"
}

output "database_name" {
  value = cloudflare_d1_database.metadata.name
}

output "database_id" {
  value = cloudflare_d1_database.metadata.uuid
}

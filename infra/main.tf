# The instance's long-lived resources (ARCHITECTURE.md, "Hosted infrastructure"). Wrangler deploys the
# Worker, applies the database's migrations and sets its secrets. The API token comes from
# CLOUDFLARE_API_TOKEN.
provider "cloudflare" {}

# Ciphertext only. Private: no public access and no r2.dev address, which R2 has off unless turned on.
# The location is R2's default (DECISIONS D9).
resource "cloudflare_r2_bucket" "files" {
  account_id = var.account_id
  name       = var.name

  lifecycle {
    prevent_destroy = true
  }
}

# What the app's pages need, and nothing more (DECISIONS D28): upload parts and read their ETag, and
# read ranges of a download. tests/browser/transfer.spec.ts shows the same rule working in three engines.
resource "cloudflare_r2_bucket_cors" "files" {
  account_id  = var.account_id
  bucket_name = cloudflare_r2_bucket.files.name
  rules = [{
    allowed = {
      origins = ["https://${var.hostname}"]
      methods = ["PUT", "GET", "HEAD"]
      headers = ["range"]
    }
    expose_headers  = ["ETag", "Content-Range"]
    max_age_seconds = 3600
  }]
}

# The backstop for the sweep, the rules setup.ts gives other buckets (ARCHITECTURE.md, "Expiry and
# deletion"). R2 counts ages in seconds. They replace R2's default rule, which aborts uploads after 7 days.
resource "cloudflare_r2_bucket_lifecycle" "files" {
  account_id  = var.account_id
  bucket_name = cloudflare_r2_bucket.files.name
  rules = [
    {
      id                        = "files"
      enabled                   = true
      conditions                = { prefix = "files/" }
      delete_objects_transition = { condition = { type = "Age", max_age = 7 * 86400 } }
    },
    {
      id                                 = "uploads"
      enabled                            = true
      conditions                         = { prefix = "files/" }
      abort_multipart_uploads_transition = { condition = { type = "Age", max_age = 86400 } }
    },
  ]
}

resource "cloudflare_d1_database" "metadata" {
  account_id = var.account_id
  name       = var.name

  lifecycle {
    prevent_destroy = true
  }
}

# An instance kept private behind Cloudflare Access (D55): open to the people named, by a code sent to
# their email, and to one service token, for the deployed tests. The token is made outside Terraform, so
# its secret stays out of the state (D29).
resource "cloudflare_zero_trust_access_policy" "people" {
  count      = var.private_to == null ? 0 : 1
  account_id = var.account_id
  name       = "${var.name} people"
  decision   = "allow"
  include    = [for email in var.private_to.emails : { email = { email = email } }]
}

resource "cloudflare_zero_trust_access_policy" "tests" {
  count      = var.private_to == null ? 0 : 1
  account_id = var.account_id
  name       = "${var.name} tests"
  decision   = "non_identity"
  include    = [{ service_token = { token_id = var.private_to.service_token } }]
}

resource "cloudflare_zero_trust_access_application" "instance" {
  count                      = var.private_to == null ? 0 : 1
  account_id                 = var.account_id
  name                       = var.name
  type                       = "self_hosted"
  domain                     = var.hostname
  destinations               = [{ type = "public", uri = var.hostname }]
  session_duration           = "24h"
  app_launcher_visible       = false
  http_only_cookie_attribute = true
  same_site_cookie_attribute = "lax"
  service_auth_401_redirect  = true
  policies = [
    { id = cloudflare_zero_trust_access_policy.people[0].id, precedence = 1 },
    { id = cloudflare_zero_trust_access_policy.tests[0].id, precedence = 2 },
  ]
}

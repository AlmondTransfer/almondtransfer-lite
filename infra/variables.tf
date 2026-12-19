variable "account_id" {
  description = "The Cloudflare account."
  type        = string
}

variable "name" {
  description = "The instance's name, used for its bucket and its database, such as almondtransfer-lite-staging."
  type        = string
}

variable "hostname" {
  description = "Where the app is served, such as staging.almondtransfer.app. The Worker's custom domain belongs to Wrangler."
  type        = string
}

variable "private_to" {
  description = "Optional: keep the instance private behind Cloudflare Access, open to these email addresses and to one Access service token, by its ID (D55). Staging is private; production is not."
  type = object({
    emails        = list(string)
    service_token = string
  })
  default = null
}

terraform {
  required_version = ">= 1.10"
  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "5.30.0"
    }
  }
  # The state lives with the instance's own values, outside this repository:
  #   terraform init -backend-config="path=<instance directory>/<name>.tfstate"
  backend "local" {}
}

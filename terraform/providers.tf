terraform {
  required_version = ">= 1.5.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }

  # State local (quy mô 1 operator) — KHÔNG commit *.tfstate* lên git, xem .gitignore ở root.
  backend "local" {}
}

provider "aws" {
  region = var.region
}

# Dùng default VPC/subnet của region — 1 instance duy nhất, không cần VPC riêng.

data "aws_vpc" "default" {
  default = true
}

data "aws_subnets" "default" {
  filter {
    name   = "vpc-id"
    values = [data.aws_vpc.default.id]
  }
}

resource "aws_security_group" "app" {
  name        = "pc-cloud-sgp"
  description = "pc-server + Headscale/derper/Caddy on 1 instance (Singapore)"
  vpc_id      = data.aws_vpc.default.id

  ingress {
    description = "SSH (allowed_ssh_cidr only)"
    from_port   = 22
    to_port     = 22
    protocol    = "tcp"
    cidr_blocks = [var.allowed_ssh_cidr]
  }

  # Khong mo cong 8080 (HTTP thuong cua pc-server-nest) va 3340 (derper HTTP): agent, app, web va DERP deu di qua Caddy.
  ingress {
    description = "Caddy ACME HTTP-01 challenge (moi hostname)"
    from_port   = 80
    to_port     = 80
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  ingress {
    description = "Caddy: legacy port for released agents/clients and Tailscale nodes joined with :8443"
    from_port   = 8443
    to_port     = 8443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  ingress {
    description = "Caddy HTTPS: landing, server.*, headscale.*, derp.* (DERP relay behind Caddy)"
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  ingress {
    description = "derper: STUN"
    from_port   = 3478
    to_port     = 3478
    protocol    = "udp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = {
    Name = "pc-cloud-sgp"
  }
}

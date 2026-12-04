#!/bin/bash
set -euxo pipefail

# Chỉ cài Docker — KHÔNG chạy docker compose/clone repo ở đây. Việc deploy app (có secrets:
# AGENT_TOKEN, API_TOKEN, HEADSCALE_DOMAIN...) vẫn làm tay qua SSH, xem pc-server/README.md
# và pc-server/headscale/README.md. user-data đọc được qua EC2 instance metadata nên không
# nên chứa secret thật.

apt-get update -y
apt-get install -y docker.io docker-compose-plugin

systemctl enable --now docker
usermod -aG docker ubuntu

mkdir -p /opt/pc-cloud
chown ubuntu:ubuntu /opt/pc-cloud

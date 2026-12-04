#!/bin/bash
set -euxo pipefail

# Chỉ cài Docker — KHÔNG chạy docker compose/clone repo ở đây. Việc deploy app (có secrets:
# AGENT_TOKEN, API_TOKEN, HEADSCALE_DOMAIN...) vẫn làm tay qua SSH, xem pc-server/README.md
# và pc-server/headscale/README.md. user-data đọc được qua EC2 instance metadata nên không
# nên chứa secret thật.

# "docker-compose-plugin" KHÔNG có trong apt repo mặc định của Ubuntu (chỉ docker.io có) — phải
# thêm repo chính thức của Docker mới cài được compose v2 plugin. Xem decisions-log.md 2026-12-04
# (log thật: "E: Unable to locate package docker-compose-plugin" khi dùng repo Ubuntu mặc định).
apt-get update -y
apt-get install -y ca-certificates curl gnupg
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
echo \
  "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
  | tee /etc/apt/sources.list.d/docker.list > /dev/null

apt-get update -y
apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin

systemctl enable --now docker
usermod -aG docker ubuntu

mkdir -p /opt/pc-cloud
chown ubuntu:ubuntu /opt/pc-cloud

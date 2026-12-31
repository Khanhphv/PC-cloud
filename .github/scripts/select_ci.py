import json
import os
import subprocess

GO = {"pc-agent": "windows-2025", "pc-simulator": "ubuntu-latest"}
# Server chính giờ là NestJS (pc-server-nest/). Test của nó chạy kèm simulator Go,
# nên đổi pc-simulator cũng phải chạy lại test server.
SERVER = "pc-server-nest"
MODULES = set(GO) | {"pc-client", SERVER}
# pc-server/ (Go cũ) đã được thay bằng NestJS: không chạy CI cho nó nữa, đổi file trong đó
# cũng không kéo theo chạy toàn bộ các job khác.
IGNORED = {"pc-server"}
# Patch Sunshine bản pilot (pc-agent/sunshine/): job Linux riêng kiểm patch + test C++ cổng hạn.
SUNSHINE = "pc-agent/sunshine/"
# Caddyfile của stack Headscale/Caddy tự deploy lên production từ main (pc-server-nest/deploy/ec2/sync-caddyfile.sh):
# dù pc-server/ bị bỏ qua, file này đổi thì chạy job `caddy validate` riêng.
CADDYFILE = "pc-server/headscale/Caddyfile"
# Bài IT mạng (pc-client/tests/network): app + Tailscale + Headscale thật. Ngoài app, các file này cũng đổi được kết quả.
NETWORK = {"pc-server-nest/src/hosts/headscale-http.ts", "pc-server/headscale/config/config.yaml",
           "pc-server/headscale/docker-compose.yml", "pc-agent/internal/hostsetup/hostsetup.go",
           "pc-agent/internal/hostsetup/tailscale.go", "pc-agent/internal/hostsetup/tailnet_switch.go"}


def select(paths, main):
    selected = set()
    sunshine = False
    caddy = False
    network = False
    for path in paths:
        root = path.partition("/")[0]
        network = network or path in NETWORK
        if path == CADDYFILE:
            caddy = True
            continue
        if path.endswith(".md") or root in IGNORED:
            continue
        if root not in MODULES:
            selected = MODULES.copy()
            sunshine = caddy = network = True
            break
        selected.add(root)
        sunshine = sunshine or path.startswith(SUNSHINE)
    if "pc-simulator" in selected:
        selected.add(SERVER)
    release = main and bool(selected & {"pc-client", "pc-agent"})
    if release:
        selected.update(("pc-client", "pc-agent"))
    matrix = [{"module": m, "os": system} for m, system in GO.items() if m in selected]
    return {"matrix": {"include": matrix}, "go": bool(matrix),
            "client": "pc-client" in selected, "server": SERVER in selected,
            "release": release, "sunshine": sunshine, "caddy": caddy,
            "network": network or "pc-client" in selected}


def changed_paths():
    base, head = os.environ["BASE"], os.environ["HEAD"]
    if os.environ["GITHUB_EVENT_NAME"] == "workflow_dispatch" or not base.strip("0"):
        return ["*"]
    revision = base + ("..." if os.environ["GITHUB_EVENT_NAME"] == "pull_request" else "..") + head
    diff = subprocess.run(["git", "diff", "--no-renames", "--name-only", "-z", revision],
                          stdout=subprocess.PIPE)
    if diff.returncode:
        return ["*"]
    return os.fsdecode(diff.stdout).split("\0")[:-1]


if __name__ == "__main__":
    with open(os.environ["GITHUB_OUTPUT"], "a") as output:
        for key, value in select(changed_paths(), os.environ["GITHUB_REF"] == "refs/heads/main").items():
            print(f"{key}={json.dumps(value)}", file=output)

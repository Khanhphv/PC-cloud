"""Build và chạy bài IT mạng trong Docker: python3 pc-client/tests/network/run.py (hoặc scripts/check.py it-network)."""
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
IMAGE = "pc-cloud-network-it"


def found(path, pattern):
    match = re.search(pattern, (ROOT / path).read_text(encoding="utf-8"))
    if not match:
        sys.exit(f"LỖI: không đọc được phiên bản trong {path}")
    return match.group(1)


def versions():
    """IT phải chạy đúng bản đang phát hành, nên đọc từ code thay vì ghim thêm một chỗ nữa."""
    app = found("pc-client/app/backend/pccloudtailscale.h", r"tailscale-setup-([\d.]+)-amd64\.msi")
    agent = found("pc-agent/internal/hostsetup/hostsetup.go", r'PinnedTailscaleVersion\s*=\s*"([\d.]+)"')
    if app != agent:
        sys.exit(f"LỖI: app cài Tailscale {app} nhưng agent cài {agent}")
    return app, found("pc-server/headscale/docker-compose.yml", r"headscale/headscale:([\d.]+)")


def main():
    tailscale, headscale = versions()
    print(f"Tailscale {tailscale}, Headscale {headscale}", flush=True)
    build = subprocess.run(["docker", "build", "-t", IMAGE, "-f", str(HERE / "Dockerfile"),
                            "--build-arg", f"TAILSCALE_VERSION={tailscale}",
                            "--build-arg", f"HEADSCALE_VERSION={headscale}", str(ROOT)])
    if build.returncode:
        return build.returncode
    return subprocess.run(["docker", "run", "--rm", "--cap-add", "NET_ADMIN", "--cap-add", "NET_RAW",
                           "--device", "/dev/net/tun", IMAGE, *sys.argv[1:]]).returncode


if __name__ == "__main__":
    sys.exit(main())

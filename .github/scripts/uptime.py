"""Kiểm tra production từ ngoài EC2 (workflow uptime.yml) và báo khi sập / khi chạy lại.

Trạng thái nằm ở một GitHub Issue nhãn "uptime": đang mở = đang sập. Nhờ vậy mỗi lần sập chỉ báo một lần dù
kiểm tra liên tục. Có biến DISCORD_WEBHOOK thì báo thêm vào Discord; không có thì chỉ có issue (GitHub gửi mail
cho người theo dõi repo).
"""
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request

TARGETS = {
    "Server (web, agent, app)": "https://server.pc-gaming.cloud/healthz",
    "Trang giới thiệu": "https://pc-gaming.cloud/",
    "Headscale": "https://headscale.pc-gaming.cloud/health",
    "DERP": "https://derp.pc-gaming.cloud/derp/probe",
}
LABEL = "uptime"
ATTEMPTS = 4  # cách nhau 30 giây: deploy khởi động lại server mất vài giây tới một phút, không phải là sập
WAIT_SECONDS = 30
# Discord chặn User-Agent mặc định của urllib.
HEADERS = {"User-Agent": "PC-Cloud-Uptime"}


def probe(url):
    """None nếu trả 200, ngược lại là lý do ngắn."""
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=HEADERS), timeout=10) as response:
            return None if response.status == 200 else f"HTTP {response.status}"
    except urllib.error.HTTPError as error:
        return f"HTTP {error.code}"
    except (OSError, ValueError) as error:  # URLError, timeout, chứng chỉ hết hạn
        return str(getattr(error, "reason", error))[:200]


def find_down(targets, probe=probe, sleep=time.sleep):
    down = dict.fromkeys(targets)
    for attempt in range(ATTEMPTS):
        if attempt:
            sleep(WAIT_SECONDS)
        down = {name: reason for name in down if (reason := probe(targets[name]))}
        if not down:
            break
    return down


def title(down):
    return "Sập: " + ", ".join(sorted(down))


def plan(down, issue):
    """Việc cần làm với issue đang mở (None nếu không có) và lời báo Discord."""
    lines = "\n".join(f"- {name}: {reason}" for name, reason in sorted(down.items()))
    if down and issue is None:
        return "open", f"🔴 {title(down)}\n{lines}"
    if down and issue["title"] != title(down):
        return "update", f"🟠 {title(down)}\n{lines}"
    if not down and issue is not None:
        return "close", "🟢 PC Cloud đã chạy lại bình thường."
    return None, ""


def gh(*args):
    return subprocess.run(["gh", *args], check=True, capture_output=True, text=True).stdout


def open_issue():
    issues = json.loads(gh("issue", "list", "--label", LABEL, "--state", "open", "--json", "number,title,author", "--limit", "20"))
    # Repo công khai: chỉ tin issue do chính workflow này mở.
    return next((issue for issue in issues if issue["author"]["login"] in ("app/github-actions", "github-actions[bot]", "github-actions")), None)


def apply(action, message, down, issue, run_url):
    body = f"{message}\n\n{run_url}"
    if action == "open":
        gh("label", "create", LABEL, "--force", "--description", "Workflow uptime.yml tự mở khi production sập")
        gh("issue", "create", "--label", LABEL, "--title", title(down), "--body", body)
    elif action == "update":
        gh("issue", "edit", str(issue["number"]), "--title", title(down))
        gh("issue", "comment", str(issue["number"]), "--body", body)
    elif action == "close":
        gh("issue", "close", str(issue["number"]), "--comment", body)


def notify_discord(webhook, message):
    data = json.dumps({"content": message[:1900], "allowed_mentions": {"parse": []}}).encode()
    request = urllib.request.Request(webhook, data, {**HEADERS, "Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=10):
        pass


def main():
    down = find_down(TARGETS)
    for name, reason in down.items():
        print(f"SẬP {name}: {reason}")
    issue = open_issue()
    action, message = plan(down, issue)
    if action is None:
        print("Đang sập, đã báo từ trước" if down else "Mọi thứ đều chạy")
        return
    # Báo Discord trước nhưng không để lỗi Discord làm mất issue. Không in lỗi nguyên văn: có thể chứa webhook.
    webhook = os.environ.get("DISCORD_WEBHOOK", "")
    discord_ok = True
    if webhook:
        try:
            notify_discord(webhook, message)
        except (OSError, ValueError) as error:
            discord_ok = False
            print(f"::error::Không gửi được Discord ({type(error).__name__} {getattr(error, 'code', '')})")
    run_url = f"{os.environ['GITHUB_SERVER_URL']}/{os.environ['GITHUB_REPOSITORY']}/actions/runs/{os.environ['GITHUB_RUN_ID']}"
    apply(action, message, down, issue, run_url)
    print(message)
    if not discord_ok:
        sys.exit(1)


if __name__ == "__main__":
    main()

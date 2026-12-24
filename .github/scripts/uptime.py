"""Kiểm tra production từ ngoài EC2 (workflow uptime.yml) và báo khi sập / khi chạy lại.

Trạng thái nằm ở một GitHub Issue nhãn "uptime": đang mở = đang sập. Nhờ vậy mỗi lần sập chỉ báo một lần dù
kiểm tra liên tục. Có biến DISCORD_WEBHOOK thì báo thêm vào Discord; không có thì chỉ có issue (GitHub gửi mail
cho người theo dõi repo).
"""
import http.client
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request

# Tên → (URL, mã HTTP khi khỏe). API web trả 401 khi chưa đăng nhập; mã khác là Caddy và server lệch khóa proxy.
TARGETS = {
    "Server": ("https://server.pc-gaming.cloud/healthz", 200),
    "API web và app": ("https://server.pc-gaming.cloud/api/web/me", 401),
    "Trang giới thiệu": ("https://pc-gaming.cloud/", 200),
    "Headscale": ("https://headscale.pc-gaming.cloud/health", 200),
    "DERP": ("https://derp.pc-gaming.cloud/derp/probe", 200),
}
# /healthz trả 503 kèm một trong các chữ này. Đưa vào tiêu đề để "ổ sắp đầy" rồi "sập hẳn" là hai lần báo khác nhau.
PROBLEMS = {"disk": "ổ đĩa sắp đầy", "database": "không ghi được DB"}
LABEL = "uptime"
ATTEMPTS = 4  # cách nhau 30 giây: deploy khởi động lại server mất vài giây tới một phút, không phải là sập
WAIT_SECONDS = 30
# Discord chặn User-Agent mặc định của urllib.
HEADERS = {"User-Agent": "PC-Cloud-Uptime"}


def probe(target):
    """None nếu khỏe, ngược lại là lý do ngắn."""
    url, expected = target
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=HEADERS), timeout=10) as response:
            return None if response.status == expected else f"HTTP {response.status}"
    except urllib.error.HTTPError as error:
        # 404 ở /healthz: server đang chạy bản cũ chưa có đường dẫn này (vừa merge, hoặc deploy lỗi đã quay lại).
        if error.code == expected or (error.code == 404 and url.endswith("/healthz")):
            return None
        try:
            problem = error.read(50).decode("ascii", "replace").strip()
        except (OSError, http.client.HTTPException):
            problem = ""
        return PROBLEMS.get(problem, f"HTTP {error.code}")
    except (OSError, ValueError, http.client.HTTPException) as error:  # URLError, timeout, chứng chỉ hết hạn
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
    return "Sự cố: " + ", ".join(f"{name} ({reason})" if reason in PROBLEMS.values() else name for name, reason in sorted(down.items()))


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


def open_issues():
    # Không dùng `gh issue list --label`: lệnh đó đi qua chỉ mục tìm kiếm, cập nhật trễ nên có thể mở trùng.
    issues = json.loads(gh("api", f"repos/{os.environ['GITHUB_REPOSITORY']}/issues?labels={LABEL}&state=open"))
    # Repo công khai: chỉ tin issue do chính workflow này mở.
    return [issue for issue in issues if issue["user"]["login"] == "github-actions[bot]"]


def apply(action, message, down, issues, run_url):
    body = f"{message}\n\n{run_url}"
    if action == "open":
        gh("label", "create", LABEL, "--force", "--description", "Workflow uptime.yml tự mở khi production sập")
        # Giao cho chủ repo: người được giao luôn nhận thông báo, kể cả khi không Watch repo.
        gh("issue", "create", "--assignee", os.environ["GITHUB_REPOSITORY_OWNER"], "--label", LABEL, "--title", title(down), "--body", body)
    elif action == "update":
        gh("issue", "edit", str(issues[0]["number"]), "--title", title(down))
        gh("issue", "comment", str(issues[0]["number"]), "--body", body)
    elif action == "close":
        for issue in issues:
            gh("issue", "close", str(issue["number"]), "--comment", body)


def notify_discord(webhook, message):
    data = json.dumps({"content": message[:1900], "allowed_mentions": {"parse": []}}).encode()
    request = urllib.request.Request(webhook, data, {**HEADERS, "Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=10):
        pass


def try_discord(webhook, message):
    for attempt in range(3):
        if attempt:
            time.sleep(5)
        try:
            notify_discord(webhook, message)
            return True
        except Exception as error:  # mọi lỗi: không được làm mất issue, và nội dung lỗi có thể chứa webhook
            print(f"::warning::Không gửi được Discord ({type(error).__name__} {getattr(error, 'code', '')})")
    return False


def main():
    down = find_down(TARGETS)
    for name, reason in down.items():
        print(f"LỖI {name}: {reason}")
    issues = open_issues()
    action, message = plan(down, issues[0] if issues else None)
    if action is None:
        print("Vẫn đang lỗi, đã báo từ trước" if down else "Mọi thứ đều chạy")
        return
    # Discord trước, issue sau: issue ghi lỗi thì lượt sau báo lại, thà lặp còn hơn sót.
    webhook = os.environ.get("DISCORD_WEBHOOK", "").strip()
    discord_ok = not webhook or try_discord(webhook, message)
    run_url = f"{os.environ['GITHUB_SERVER_URL']}/{os.environ['GITHUB_REPOSITORY']}/actions/runs/{os.environ['GITHUB_RUN_ID']}"
    apply(action, message, down, issues, run_url)
    print(message)
    if not discord_ok:
        sys.exit(1)


if __name__ == "__main__":
    main()

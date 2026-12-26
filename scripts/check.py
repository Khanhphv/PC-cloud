"""Chạy kiểm tra của từng module ngay trên máy dev, giống các job trong pc-cloud-ci.yml.

    python scripts/check.py                  # các module có file đổi so với origin/main
    python scripts/check.py pc-agent         # chỉ định module
    python scripts/check.py it-network       # bài IT app + Tailscale + Headscale thật (cần Docker)
    python scripts/check.py all

Chọn module theo file đổi dùng lại select() của CI (.github/scripts/select_ci.py).
Biến môi trường khi tự dò không ra: PC_CLOUD_NODE (file node), PC_CLOUD_QMAKE (file qmake).
"""
import argparse
import glob
import os
import re
import shutil
import string
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / ".github" / "scripts"))
from select_ci import select  # noqa: E402

WINDOWS = os.name == "nt"
MODULES = ["pc-agent", "pc-simulator", "pc-server-nest", "pc-client", "it-network"]
NODE_MAJOR = 24


class CheckError(Exception):
    pass


class CheckSkipped(Exception):
    """Máy này không chạy được bài đó; CI vẫn chạy."""


def modules_for(paths):
    chosen = select(paths, main=False)
    modules = [item["module"] for item in chosen["matrix"]["include"]]
    if chosen["server"]:
        modules.append("pc-server-nest")
    if chosen["client"]:
        modules.append("pc-client")
    if chosen["network"]:
        modules.append("it-network")
    return modules


def git_paths(*args):
    result = subprocess.run(["git", *args], cwd=ROOT, stdout=subprocess.PIPE)
    if result.returncode:
        raise CheckError("git " + " ".join(args) + " lỗi; hãy chỉ định module")
    return [p for p in os.fsdecode(result.stdout).split("\0") if p]


def changed_paths(base):
    """File đã commit trên nhánh + chưa commit + chưa track."""
    merge_base = subprocess.run(["git", "merge-base", base, "HEAD"], cwd=ROOT,
                                stdout=subprocess.PIPE, text=True)
    if merge_base.returncode:
        raise CheckError(f"không tìm thấy {base}; chạy git fetch hoặc chỉ định module")
    return (git_paths("diff", "--no-renames", "--name-only", "-z", merge_base.stdout.strip())
            + git_paths("ls-files", "--others", "--exclude-standard", "-z"))


def run(args, cwd, **env):
    print("> " + " ".join(map(str, args)), flush=True)
    result = subprocess.run([str(a) for a in args], cwd=cwd, env={**os.environ, **env})
    if result.returncode:
        raise CheckError(f"{Path(str(args[0])).name} trả mã {result.returncode}")


def need(tool):
    path = shutil.which(tool)
    if not path:
        raise CheckError(f"không tìm thấy {tool} trong PATH")
    return path


def unformatted(module_dir, tmp):
    """gofmt -l trên bản chép LF: checkout Windows (autocrlf) là CRLF, gofmt sẽ báo nhầm mọi file."""
    copy = Path(tmp) / "gofmt"
    for source in module_dir.rglob("*.go"):
        target = copy / source.relative_to(module_dir)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(source.read_bytes().replace(b"\r\n", b"\n"))
    result = subprocess.run([need("gofmt"), "-l", "."], cwd=copy, stdout=subprocess.PIPE, text=True)
    if result.returncode:
        raise CheckError("gofmt lỗi")
    return result.stdout.split()


def check_go(module, tmp):
    directory = ROOT / module
    files = unformatted(directory, tmp)
    if files:
        raise CheckError("chưa gofmt: " + ", ".join(files))
    go = need("go")
    run([go, "vet", "./..."], directory, CGO_ENABLED="0")
    if module == "pc-agent" and not WINDOWS:
        run([go, "vet", "./..."], directory, CGO_ENABLED="0", GOOS="windows")
    run([go, "test", "./..."], directory, CGO_ENABLED="0")


def node_major(node):
    try:
        out = subprocess.run([node, "-v"], stdout=subprocess.PIPE, text=True).stdout
    except OSError:
        return 0
    match = re.match(r"v(\d+)\.", out)
    return int(match.group(1)) if match else 0


def find_node():
    """Node đủ mới dù `node` mặc định trong PATH là bản cũ."""
    override = os.environ.get("PC_CLOUD_NODE")
    if override:
        candidates = [override]
    else:
        name = "node.exe" if WINDOWS else "node"
        candidates = [os.path.join(d, name) for d in os.environ.get("PATH", "").split(os.pathsep) if d]
        if WINDOWS:
            candidates += glob.glob(os.path.join(
                os.environ.get("LOCALAPPDATA", ""),
                "Microsoft/WinGet/Packages/OpenJS.NodeJS*/node-v*/node.exe"))
    for node in candidates:
        if os.path.isfile(node) and node_major(node) >= NODE_MAJOR:
            return Path(node)
    raise CheckError(f"cần Node >= {NODE_MAJOR} (đặt PC_CLOUD_NODE, hoặc test trong Docker node:{NODE_MAJOR})")


def check_server(_module, tmp):
    directory = ROOT / "pc-server-nest"
    node = find_node()
    npm = node.parent / ("npm.cmd" if WINDOWS else "npm")
    simulator = Path(tmp) / ("pc-simulator.exe" if WINDOWS else "pc-simulator")
    run([need("go"), "build", "-o", simulator, "."], ROOT / "pc-simulator", CGO_ENABLED="0")
    env = {"PATH": str(node.parent) + os.pathsep + os.environ.get("PATH", ""),
           "PC_SIMULATOR_BIN": str(simulator)}
    installed = directory / "node_modules" / ".package-lock.json"
    lock = directory / "package-lock.json"
    if not installed.exists() or installed.stat().st_mtime < lock.stat().st_mtime:
        run([npm, "ci"], directory, **env)
    run([npm, "test"], directory, **env)


def qt_version(qmake):
    for part in reversed(Path(qmake).parts):
        if re.fullmatch(r"\d+(\.\d+)+", part):
            return tuple(map(int, part.split(".")))
    return (0,)


def find_qmake():
    override = os.environ.get("PC_CLOUD_QMAKE")
    if override:
        if not os.path.isfile(override):
            raise CheckError("PC_CLOUD_QMAKE không trỏ tới file nào")
        return override
    found = shutil.which("qmake6") or shutil.which("qmake")
    if not found and WINDOWS:
        kits = [q for drive in string.ascii_uppercase[2:]
                for q in glob.glob(f"{drive}:/Qt/*/msvc*_64/bin/qmake.exe")]
        found = max(kits, key=qt_version, default=None)
    if not found:
        raise CheckError("không tìm thấy qmake của Qt 6 (đặt PC_CLOUD_QMAKE)")
    return found


# Trên Windows không có console, Qt Test chỉ ghi ra debugger, nên cho ghi ra file rồi đọc lại.
QT_RESULTS = "qt-results.txt"
QT_TESTARGS = f"TESTARGS=-o {QT_RESULTS},txt"


def qt_summary(build):
    """Các dòng đáng đọc (FAIL, QWARN, Totals...) của mọi file kết quả; bỏ dòng PASS."""
    lines = []
    for report in sorted(Path(build).rglob(QT_RESULTS)):
        text = report.read_text(encoding="utf-8", errors="replace")
        lines += [line for line in text.splitlines() if not line.startswith(("PASS ", "Config:", "****"))]
    return lines


def run_qt_tests(args, build):
    try:
        run(args, build)
    finally:
        summary = qt_summary(build)
        print("\n".join(summary), flush=True)
    if not any(line.startswith("Totals:") for line in summary):
        raise CheckError("không có kết quả Qt Test nào")


def check_client(_module, tmp):
    qmake = find_qmake()
    project = ROOT / "pc-client" / "tests" / "pc-client-tests.pro"
    build = Path(tmp) / "client"
    build.mkdir()
    if not WINDOWS:
        run([qmake, project], build)
        run_qt_tests([need("make"), "check", QT_TESTARGS], build)
        return
    vswhere = shutil.which("vswhere") or os.path.join(
        os.environ.get("ProgramFiles(x86)", ""), "Microsoft Visual Studio/Installer/vswhere.exe")
    if not os.path.isfile(vswhere):
        raise CheckError("không tìm thấy vswhere (cần Visual Studio Build Tools)")
    install = subprocess.run(
        [vswhere, "-latest", "-products", "*", "-requires",
         "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath"],
        stdout=subprocess.PIPE, text=True).stdout.strip()
    if not install:
        raise CheckError("Visual Studio chưa cài C++ x64 tools")
    # vcvarsall chỉ đặt môi trường trong cmd đang gọi nó, nên gom cả chuỗi lệnh vào một file .bat.
    script = build / "check.bat"
    script.write_text("\n".join([
        "@echo off",
        "chcp 65001 >nul",
        # Claude Code đặt biến này; target_wrapper.bat của qmake gọi exe ở thư mục hiện tại.
        "set NoDefaultCurrentDirectoryInExePath=",
        f'call "{install}\\VC\\Auxiliary\\Build\\vcvarsall.bat" x64 >nul || exit /b 1',
        f'set "PATH={Path(qmake).parent};%PATH%"',
        f'"{Path(qmake)}" "{project}" || exit /b 1',
        f'nmake /NOLOGO check "{QT_TESTARGS}" || exit /b 1',
    ]), encoding="utf-8")
    run_qt_tests(["cmd", "/d", "/c", script], build)


def check_network(_module, _tmp):
    docker = shutil.which("docker")
    if not docker or subprocess.run([docker, "info"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode:
        raise CheckSkipped("Docker không chạy trên máy này, xem job \"IT mạng\" trên CI")
    run([sys.executable, ROOT / "pc-client" / "tests" / "network" / "run.py"], ROOT)


CHECKS = {"pc-agent": check_go, "pc-simulator": check_go,
          "pc-server-nest": check_server, "pc-client": check_client, "it-network": check_network}


def main(argv=None):
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description="Kiểm tra module tại máy, giống CI")
    parser.add_argument("target", nargs="?", default="changed", choices=["changed", "all", *MODULES])
    parser.add_argument("--base", default="origin/main", help="nhánh so sánh khi dùng 'changed'")
    args = parser.parse_args(argv)

    if args.target == "changed":
        try:
            paths = changed_paths(args.base)
        except CheckError as error:
            print(f"LỖI: {error}")
            return 1
        modules = modules_for(paths)
        if select(paths, main=False)["sunshine"]:
            print("Lưu ý: patch Sunshine (pc-agent/sunshine) chỉ được kiểm trên CI, script này không chạy.")
    else:
        modules = MODULES if args.target == "all" else [args.target]
    if not modules:
        print("Không có module nào cần kiểm tra.")
        return 0

    results = []
    for module in modules:
        print(f"\n=== {module} ===", flush=True)
        start = time.monotonic()
        try:
            with tempfile.TemporaryDirectory(prefix="pc-cloud-check-", ignore_cleanup_errors=True) as tmp:
                CHECKS[module](module, tmp)
            status, note = "PASS", ""
        except CheckSkipped as reason:
            status, note = "BỎ QUA", str(reason)
        except CheckError as failure:
            status, note = "LỖI ", str(failure)
        results.append((module, status, note, time.monotonic() - start))

    print("\n=== Kết quả ===")
    for module, status, note, seconds in results:
        print(f"{status} {module} ({seconds:.0f}s)" + (f": {note}" if note else ""))
    return 1 if any(status == "LỖI " for _, status, _, _ in results) else 0


if __name__ == "__main__":
    sys.exit(main())

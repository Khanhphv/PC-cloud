import json
import os
import subprocess

GO = {"pc-server": "ubuntu-latest", "pc-agent": "windows-2025", "pc-simulator": "ubuntu-latest"}
MODULES = set(GO) | {"pc-client"}


def select(paths, main):
    selected = set()
    for path in paths:
        root = path.partition("/")[0]
        if path.endswith(".md"):
            continue
        if root not in MODULES:
            selected = MODULES.copy()
            break
        selected.add(root)
    release = main and bool(selected & {"pc-client", "pc-agent"})
    if release:
        selected.update(("pc-client", "pc-agent"))
    matrix = [{"module": m, "os": system} for m, system in GO.items() if m in selected]
    return {"matrix": {"include": matrix}, "go": bool(matrix),
            "client": "pc-client" in selected, "release": release}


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

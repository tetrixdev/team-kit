#!/usr/bin/env python3
"""tools/test-open.py   Which page server may open the person's browser (open_page in orgchart.py).
The opening command is a stand-in that only writes down what it was asked, and PATH is an empty
folder, so no real browser can open. Exit 0 = all pass."""
import json, os, pwd, subprocess, sys, tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CHILD = r"""
import json, platform, subprocess, sys
from pathlib import Path
sys.dont_write_bytecode = True
root, here, system, port = sys.argv[1:]
sys.path.insert(0, root)
import orgchart as m
ran, read = [], Path.read_text
def run(cmd, **kw):
    ran.append(cmd)
subprocess.run = run
platform.system = lambda: "Darwin" if system == "mac" else "Linux"
def read_text(self, *a, **k):
    if str(self) == "/proc/version":
        if system == "mac": raise FileNotFoundError(str(self))
        return "Linux version 6 microsoft-standard-WSL2" if system == "wsl" else "Linux version 6"
    return read(self, *a, **k)
Path.read_text = read_text
m.HERE, m.PORT = Path(here), int(port)
print(json.dumps([m.open_page("abc"), ran]))
"""
failed = 0
with tempfile.TemporaryDirectory() as tmp:
    T = Path(tmp)
    for d in ("clone/.git", "installed", "worktree", "submodule", "empty", "home/.claude/projects", "copied"):
        (T / d).mkdir(parents=True)
    (T / "worktree/.git").write_text("gitdir: /src/plugin/.git/worktrees/fix\n")
    (T / "submodule/.git").write_text("gitdir: ../.git/modules/plugin\n")
    home = pwd.getpwuid(os.getuid()).pw_dir
    (T / "homelink").symlink_to(home)
    base = {k: v for k, v in os.environ.items() if k not in ("TK_NO_OPEN", "TEAM_CHART_PROJECTS")}
    base.update(HOME=home, PATH=str(T / "empty"))
    url = lambda port: f"http://127.0.0.1:{port}/?id=abc"
    linux, mac = (lambda p: ["xdg-open", url(p)]), (lambda p: ["open", url(p)])
    wsl = lambda p: ["powershell.exe", "-NoProfile", "-Command", f"Start-Process '{url(p)}'"]
    CASES = [  # name, code folder, system, port, extra environment, the command wanted (None: must not open)
        ("real, Linux", "clone", "linux", 8765, {}, linux),
        ("real, WSL", "clone", "wsl", 8765, {}, wsl),
        ("real, macOS", "clone", "mac", 8765, {}, mac),
        ("installed copy, other port", "installed", "linux", 19662, {}, linux),
        ("submodule", "submodule", "linux", 8766, {}, linux),
        ("real projects folder named", "clone", "linux", 8765, {"TEAM_CHART_PROJECTS": f"{home}/.claude/projects"}, linux),
        ("home through a link", "clone", "linux", 8765, {"HOME": str(T / "homelink")}, linux),
        ("TK_NO_OPEN=0", "clone", "linux", 8765, {"TK_NO_OPEN": "0"}, linux),
        ("worktree", "worktree", "wsl", 8765, {}, None),
        ("other projects folder", "clone", "wsl", 8765, {"TEAM_CHART_PROJECTS": str(T / "copied")}, None),
        ("other home", "clone", "wsl", 8765, {"HOME": str(T / "home")}, None),
        ("other home, real projects", "clone", "wsl", 8765, {"HOME": str(T / "home"), "TEAM_CHART_PROJECTS": f"{home}/.claude/projects"}, None),
        ("TK_NO_OPEN=1", "clone", "wsl", 8765, {"TK_NO_OPEN": "1"}, None),
    ]
    runs = [subprocess.Popen([sys.executable, "-c", CHILD, str(ROOT), str(T / where), system, str(port)],
                             env={**base, **extra}, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            for _, where, system, port, extra, _ in CASES]
    for (name, _, _, port, _, cmd), p in zip(CASES, runs):
        out, err = p.communicate(timeout=8)
        want = [True, [cmd(port)]] if cmd else [False, []]
        if p.returncode or json.loads(out) != want:
            failed += 1
            print(f"FAIL {name}: got {out.strip() or err[-300:]}, want {json.dumps(want)}")
print(f"{len(CASES) - failed} of {len(CASES)} cases pass")
sys.exit(1 if failed else 0)

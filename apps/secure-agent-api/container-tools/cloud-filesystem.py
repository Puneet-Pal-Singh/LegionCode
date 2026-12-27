"""Prepare and merge a private Cloud workspace without replacing the task's Git metadata."""
import filecmp
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys

BASE = Path("/opt/legioncode/build-source")
WORK = Path("/opt/legioncode/build-work")
LAYER = Path("/opt/legioncode/prepared")
EXTRA = "cloud-repos"
UID = 65532


def require(condition):
    if not condition:
        raise ValueError("Unsafe or conflicting environment content")


def install():
    # Copy worktrees only. The installer never receives credentials or Git metadata.
    shutil.copytree(BASE, WORK, symlinks=True, ignore=shutil.ignore_patterns(".git"))
    for root, dirs, files in os.walk(WORK):
        for path in [Path(root), *(Path(root, name) for name in dirs + files)]:
            os.chown(path, UID, UID, follow_symlinks=False)
    home = Path("/tmp/legion-build-home")
    home.mkdir(mode=0o700)
    os.chown(home, UID, UID)
    variables = Path("/opt/legioncode/variables.json")
    values = json.loads(variables.read_text()) if variables.exists() else {}
    with open("/opt/legioncode/install.sh", "rb") as script:
        result = subprocess.run(
            ["/usr/bin/setpriv", "--no-new-privs", "--reuid", str(UID), "--regid", str(UID),
             "--clear-groups", "/bin/bash", "-eu", "-o", "pipefail", "-s"],
            stdin=script, cwd=WORK, timeout=240, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            env={**values, "HOME": str(home), "PATH": "/usr/local/bin:/usr/bin:/bin", "LANG": "C.UTF-8",
                 "CI": "true", "GIT_TERMINAL_PROMPT": "0"},
        )
    require(result.returncode == 0)
    # Refuse a snapshot while any installer process could still race the walk.
    for process in Path("/proc").glob("[0-9]*"):
        try:
            require(process.stat().st_uid != UID)
        except FileNotFoundError:
            pass


def validate(path):
    for root, dirs, files in os.walk(path, onerror=raise_error):
        for name in dirs + files:
            node = Path(root, name)
            require(name.casefold() != ".git" and not any(ord(c) < 32 for c in name))
            mode = node.lstat().st_mode
            # Restore ownership after the unprivileged install, including secondary Git roots.
            os.chown(node, 0, 0, follow_symlinks=False)
            if stat.S_ISLNK(mode):
                require(not os.path.isabs(os.readlink(node)) and node.resolve().is_relative_to(path))
            else:
                require(stat.S_ISDIR(mode) or stat.S_ISREG(mode))
                node.chmod(0o755 if stat.S_ISDIR(mode) or mode & 0o111 else 0o644)


def raise_error(error):
    raise error


def collect(source, installed, layer, checkout):
    # All repositories must retain their original files. Secondary checkouts
    # are archived whole, so only move new outputs for the primary checkout.
    for original in source.iterdir():
        if (original.name == ".git" and source == checkout) or (original.name == EXTRA and source == BASE):
            continue
        item = installed / original.name
        if original.is_symlink():
            require(item.is_symlink() and os.readlink(item) == os.readlink(original))
        elif original.is_dir():
            require(item.is_dir() and not item.is_symlink())
            collect(original, item, layer / item.name if layer else None, checkout)
        else:
            require(item.is_file() and not item.is_symlink() and filecmp.cmp(original, item, shallow=False))
            require(bool(original.stat().st_mode & 0o111) == bool(item.stat().st_mode & 0o111))
    if layer is None:
        return
    for item in installed.iterdir():
        if not os.path.lexists(source / item.name):
            layer.mkdir(parents=True, exist_ok=True)
            item.rename(layer / item.name)


def prepare(repos):
    require(not os.path.lexists(BASE / EXTRA) or len(repos) > 0)
    install()
    require(not os.path.lexists(WORK / EXTRA) or len(repos) > 0)
    validate(WORK)
    LAYER.mkdir()
    collect(BASE, WORK, LAYER, BASE)
    if repos:
        for repo in repos:
            saved = BASE / EXTRA / repo
            target = WORK / EXTRA / repo
            require(target.is_dir() and target.resolve() == target)
            collect(saved, target, None, saved)
            (saved / ".git").rename(target / ".git")
        (WORK / EXTRA).rename(LAYER / EXTRA)


def merge(layer, target, root, exclusions):
    for item in layer.iterdir():
        dest = target / item.name
        require(item.name.casefold() != ".git")
        if os.path.lexists(dest):
            require(item.name != EXTRA and item.is_dir() and not item.is_symlink()
                    and dest.is_dir() and not dest.is_symlink())
            merge(item, dest, root, exclusions)
        else:
            item.rename(dest)
            relative = str(dest.relative_to(root))
            exclusions.append("/" + "".join("\\" + c if c in "\\*?[] " else c for c in relative))


def restore(root):
    require(root.resolve() == root and root.is_dir() and (root / ".git").is_dir())
    exclude = root / ".git/info/exclude"
    require(exclude.resolve() == exclude)
    exclusions = []
    merge(LAYER, root, root, exclusions)
    with exclude.open("a") as stream:
        stream.write("\n" + "\n".join(exclusions) + "\n")
    shutil.rmtree(LAYER)


if __name__ == "__main__":
    if sys.argv[1] == "prepare":
        prepare(sys.argv[2:])
    elif sys.argv[1] == "restore-native":
        # The privileged Git reader only receives real directories from the
        # admitted archive. Never walk a checkout-controlled symlink.
        root = Path(sys.argv[2])
        repositories = json.load(sys.stdin)
        restore(root)
        for repo in repositories:
            metadata = Path(repo) / ".git"
            require(metadata.is_relative_to(root / EXTRA) and metadata.is_dir()
                    and metadata.resolve(strict=True) == metadata)
    elif sys.argv[1] == "restore":
        restore(Path(sys.argv[2]))
    else:
        raise ValueError("Invalid filesystem operation")

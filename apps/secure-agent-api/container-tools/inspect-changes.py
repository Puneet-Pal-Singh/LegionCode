"""Bounded worktree review. Never update the real index or execute a pager."""
import json
import os
from pathlib import Path
import resource
import subprocess
import sys

root = Path(sys.argv[1])
if root.resolve(strict=True) != root or (root / '.git').is_symlink() or not (root / '.git').is_dir():
    raise ValueError("Checkout unavailable")
os.chdir(root)
resource.setrlimit(resource.RLIMIT_AS, (256 << 20, 256 << 20))
env = {"HOME": "/nonexistent", "PATH": "/usr/bin:/bin", "LANG": "C.UTF-8",
       "GIT_CONFIG_NOSYSTEM": "1", "GIT_OPTIONAL_LOCKS": "0", "GIT_NO_LAZY_FETCH": "1",
       "GIT_ALLOW_PROTOCOL": ""}


def git(*args, limit=1000000, different=False):
    command = ["git", "--no-pager", "-c", "safe.directory=" + str(root),
               "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null",
               "-c", "core.untrackedCache=false", *args]
    with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=env) as proc:
        data = proc.stdout.read(limit + 1)
        if len(data) > limit:
            proc.kill()
            return data
        if proc.wait() not in ((0, 1) if different else (0,)):
            raise RuntimeError("Git review unavailable")
        return data


base = git("rev-parse", "--verify", sys.argv[2] + "^{tree}").decode().strip()
branch = git("rev-parse", "--abbrev-ref", "HEAD").decode().strip()
if branch == "HEAD":
    branch = git("rev-parse", "--short", "HEAD").decode().strip()
options = ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--ignore-submodules=all"]
stats = git(*options, "--numstat", base, "--")
untracked = git("ls-files", "-z", "--others", "--exclude-standard")
if max(len(stats), len(untracked)) > 1000000:
    raise ValueError("Review too large")
added = removed = 0
for line in stats.splitlines():
    a, d, _ = line.split(b"\t", 2)
    if a.isdigit():
        added += int(a)
        removed += int(d)
limit = 190000
patch = git(*options, "--patch", base, "--", limit=limit)
truncated = len(patch) > limit
for name in untracked.split(b"\0"):
    if not name:
        continue
    path = root / os.fsdecode(name)
    if path.is_symlink() or not path.is_file() or path.resolve() != path or len(patch) >= limit:
        truncated = True
        break
    extra = git(*options, "--no-index", "--", "/dev/null", os.fsdecode(name),
                limit=limit - len(patch), different=True)
    added += sum(line.startswith(b"+") for line in extra.partition(b"\n@@ ")[2].splitlines()[1:])
    patch += extra
    if len(patch) > limit:
        truncated = True
        break
print(json.dumps(dict(kind="changes", branch=branch, base=base, additions=added, deletions=removed,
                      patch=patch[:limit].decode("utf-8", "replace"), truncated=truncated)))

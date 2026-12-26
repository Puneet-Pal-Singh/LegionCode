"""Bounded text operations on an existing isolated checkout. No shell or Git writes."""
import errno
import fnmatch
import hashlib
import json
import os
import re
import resource
import stat
import subprocess
import sys
import uuid
from contextlib import ExitStack

DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
MAX_READ = 1048576
MAX_WRITE = 200000


def require(allowed):
    if not allowed:
        raise ValueError()


def open_file(parent, name):
    try:
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
    except OSError as error:
        # O_NOFOLLOW rejects a final symlink before the regular-file check.
        # This is a known input rejection, never retry it by following the link.
        if error.errno == errno.ELOOP:
            raise ValueError() from error
        raise
    stream = os.fdopen(fd, "rb")
    try:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size <= MAX_READ)
        return stream, info
    except Exception:
        stream.close()
        raise


def read(parent, name):
    stream, info = open_file(parent, name)
    with stream:
        data = stream.read(MAX_READ + 1)
        require(len(data) <= MAX_READ and b"\0" not in data)
        return data, info


def write(parent, name, request):
    data = request["content"].encode()
    require(len(data) <= MAX_WRITE and b"\0" not in data)
    expected = request.get("expectedSha256")
    try:
        original, info = read(parent, name)
    except FileNotFoundError:
        original, info = None, None
    if expected is not None and (original is None or hashlib.sha256(original).hexdigest() != expected.lower()):
        return {"error": "conflict"}
    temporary = ".legioncode-edit-" + uuid.uuid4().hex
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fchmod(fd, info.st_mode & 0o777 if info else 0o644)
        if info is None:
            os.link(temporary, name, src_dir_fd=parent, dst_dir_fd=parent, follow_symlinks=False)
        else:
            current = os.stat(name, dir_fd=parent, follow_symlinks=False)
            require(os.path.samestat(info, current) and info.st_ctime_ns == current.st_ctime_ns)
            os.replace(temporary, name, src_dir_fd=parent, dst_dir_fd=parent)
    finally:
        try:
            os.unlink(temporary, dir_fd=parent)
        except FileNotFoundError:
            pass
    return {"output": ""}


def search(folder, request, source=None):
    os.fchdir(folder)
    args = ["/usr/bin/rg", "--no-config", "--no-follow", "--sort", "path"]
    if request.get("pattern") is None:
        args.append("--files")
    else:
        args.extend(["--line-number", "--no-filename" if source else "--with-filename", "--max-columns", "500", "--regexp", request["pattern"]])
        if not request.get("caseSensitive"):
            args.append("--ignore-case")
    if request.get("glob"):
        if source:
            pattern = request["glob"]
            path = request["path"]
            if not fnmatch.fnmatchcase(path if "/" in pattern else os.path.basename(path), pattern):
                return {"output": ""}
        else:
            args.extend(["--glob", request["glob"]])
    args.extend(["--iglob", "!.git", "--iglob", "!**/.git/**", "--", "-" if source else "."])
    with subprocess.Popen(args, env={"LANG": "C.UTF-8"}, stdin=source, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, user=65532, group=65532, extra_groups=[]) as proc:
        data = proc.stdout.read(24001)
        if len(data) > 24000:
            proc.kill()
        elif proc.wait() not in (0, 1):
            raise ValueError()
    limit = min(request.get("maxResults", 50), 200)
    rows = data[:24000].decode(errors="replace").splitlines()
    prefix = request["path"] + ":" if source else ""
    output = "\n".join(prefix + row for row in rows[:limit]).encode()
    truncated = len(data) > 24000 or len(rows) > limit or len(output) > 24000
    return {"output": output[:24000].decode(errors="ignore") + ("\n[output truncated]" if truncated else "")}


def execute(root, request, stack):
    require(re.fullmatch(r"/home/sandbox/checkouts/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*", root))
    def directory(parent, name):
        fd = os.open(name, DIRECTORY, dir_fd=parent)
        stack.callback(os.close, fd)
        return fd
    folder = directory(None, "/")
    for component in root[1:].split("/"):
        folder = directory(folder, component)
    require(stat.S_ISDIR(os.stat(".git", dir_fd=folder, follow_symlinks=False).st_mode))
    action = request["action"]
    path = request["path"]
    parts = [] if path == "." else path.split("/")
    require(len(parts) <= 128 and len(path) <= 4096 and not re.search(r"[\x00-\x1f\\]", path))
    require(all(p.casefold() not in ("", ".", "..", ".git") for p in parts))
    if action in ("read", "write"):
        require(parts)
        name = parts.pop()
    for index, part in enumerate(parts):
        if action == "search" and request.get("pattern") is not None and index == len(parts) - 1:
            if stat.S_ISREG(os.stat(part, dir_fd=folder, follow_symlinks=False).st_mode):
                # Feed rg the checked descriptor. Never reopen a path after validation.
                source, _ = open_file(folder, part)
                with source:
                    return search(folder, request, source)
        if action == "mkdir":
            try:
                os.mkdir(part, mode=0o755, dir_fd=folder)
            except FileExistsError:
                pass
        folder = directory(folder, part)
    if action == "read":
        return {"output": read(folder, name)[0].decode()}
    if action == "write":
        return write(folder, name, request)
    if action == "mkdir":
        return {"output": "Directory created"}
    if action == "list":
        with os.scandir(folder) as entries:
            names = sorted(e.name + ("/" if e.is_dir(follow_symlinks=False) else "")
                           for e in entries if not e.name.startswith("."))
        start = request.get("offset", 0)
        end = start + min(200, request.get("limit", 20))
        return {"output": "\n".join(names[start:end]) + ("\n[more files]" if end < len(names) else "")}
    require(action == "search")
    return search(folder, request)


resource.setrlimit(resource.RLIMIT_AS, (256 << 20, 256 << 20))
try:
    with ExitStack() as stack:
        result = execute(sys.argv[1], json.load(sys.stdin), stack)
except FileNotFoundError:
    result = {"error": "missing"}
except (ValueError, IsADirectoryError, NotADirectoryError, PermissionError):
    result = {"error": "invalid"}
print(json.dumps(result))

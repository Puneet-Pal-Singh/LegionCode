"""One X display per disposable sandbox. No listening TCP ports or public URLs."""
import base64
import fcntl
import io
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import time

from PIL import ImageGrab

root = Path(sys.argv[1])
if root.resolve(strict=True) != root or not root.is_dir():
    raise ValueError("Checkout unavailable")
request = json.loads(sys.argv[2])
home = Path("/home/viewer")
display = ":91"
env = {"DISPLAY": display, "HOME": str(home), "USER": "viewer", "LOGNAME": "viewer",
       "PATH": "/usr/local/bin:/usr/bin:/bin", "LANG": "C.UTF-8",
       "XAUTHORITY": str(home / ".Xauthority")}
options = dict(cwd=root, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
               stderr=subprocess.DEVNULL, user=65531, group=65531, extra_groups=[])


def run(*command):
    subprocess.run(command, **options, timeout=3, check=True)


def spawn(*command):
    subprocess.Popen(command, **options, start_new_session=True)


def desktop():
    # The controller identity lives outside the GUI user's home.
    state = Path("/run/legioncode/display.json")
    now = time.monotonic()
    if state.exists() and request["action"] == "open":
        try:
            run("xdotool", "getdisplaygeometry")
        except subprocess.CalledProcessError:
            # A stopped X server invalidates the old control lease.
            state.unlink()
    if not state.exists():
        if request["action"] != "open":
            raise RuntimeError("Reconnect to desktop")
        run("xauth", "add", display, ".", secrets.token_hex(16))
        spawn("Xvfb", display, "-screen", "0", "1024x768x24", "-nolisten", "tcp",
              "-auth", env["XAUTHORITY"], "-noreset")
        for _ in range(50):
            try:
                run("xdotool", "getdisplaygeometry")
                break
            except subprocess.CalledProcessError:
                time.sleep(.06)
        else:
            raise RuntimeError("Display unavailable")
        spawn("openbox")
        spawn("xterm", "-geometry", "94x28+92+80", "-fa", "DejaVu Sans Mono", "-fs", "11",
              "-bg", "#15181e", "-fg", "#edf2fc", "-title", "Workspace")
        saved = {"root": str(root), "holder": None, "expires": 0}
    else:
        saved = json.loads(state.read_text())
        if saved["root"] != str(root):
            raise RuntimeError("Workspace changed")
    if saved["expires"] <= now:
        saved["holder"] = None
    action = request["action"]
    if action == "take" and not saved["holder"]:
        saved["holder"] = request["viewer"]
    if saved["holder"] == request["viewer"]:
        if action == "release":
            saved["holder"] = None
        else:
            saved["expires"] = now + 15
    mine = saved["holder"] == request["viewer"]
    state.write_text(json.dumps(saved))
    if action == "input":
        if not mine:
            raise RuntimeError("Control expired")
        for event in request["events"]:
            if "button" in event:
                button = {"left": "1", "right": "3", "up": "4", "down": "5"}[event["button"]]
                run("xdotool", "mousemove", str(event["x"]), str(event["y"]), "click", button)
            elif "app" in event:
                spawn(*{"files": ["pcmanfm", str(root)], "browser": ["netsurf-gtk"],
                        "terminal": ["xterm", "-bg", "#15181e", "-fg", "white"]}[event["app"]])
            elif len(event["key"]) == 1 and not event["ctrl"]:
                run("xdotool", "type", "--", event["key"])
            else:
                run("xdotool", "key", "--", ("ctrl+" if event["ctrl"] else "") + event["key"])
        time.sleep(.06)
    # Capture untrusted pixels as the unprivileged viewer too.
    os.setgroups([])
    os.setgid(65531)
    os.setuid(65531)
    os.environ.update(env)
    frame = io.BytesIO()
    ImageGrab.grab(xdisplay=display).save(frame, "JPEG", quality=72)
    print(json.dumps(dict(kind="desktop", frame=base64.b64encode(frame.getvalue()).decode(),
                          control="mine" if mine else "busy" if saved["holder"] else "view")))


Path("/run/legioncode").mkdir(mode=0o700, exist_ok=True)
with open("/run/legioncode/display.lock", "w") as lock:
    fcntl.flock(lock, fcntl.LOCK_EX)
    desktop()

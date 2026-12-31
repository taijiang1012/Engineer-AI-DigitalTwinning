"""Install for this OS user, or remove startup registration with --remove."""
import json
import os
import plistlib
import re
import shutil
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

SITE = "https://smartbridge-michigan-lab.thankfulolive16.chatgpt.site"
WIN = os.name == "nt"
root = Path(os.environ.get("LOCALAPPDATA") or Path.home() / ".local/share") / "Engineer-AI-DigitalTwinning"
script = root / "smartbridge_connector.py"
label = "site.engineer-ai-digitaltwinning.assistant"
plist = Path.home() / "Library/LaunchAgents" / (label + ".plist")
startup = Path(os.environ.get("APPDATA", ".")) / "Microsoft/Windows/Start Menu/Programs/Startup/Engineer-AI-DigitalTwinning.lnk"

def registration(remove=False):
    if WIN:
        if remove:
            startup.unlink(missing_ok=True)
            return
        pythonw = Path(sys.executable).with_name("pythonw.exe")
        if not pythonw.is_file():
            raise RuntimeError("A Windows Python installation with pythonw.exe is required.")
        env = dict(os.environ, FEM_SHORTCUT=str(startup), FEM_PYTHON=str(pythonw), FEM_SCRIPT=str(script))
        ps = """$ErrorActionPreference='Stop'; $s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:FEM_SHORTCUT);
$s.TargetPath=$env:FEM_PYTHON; $s.Arguments='"'+$env:FEM_SCRIPT+'" --assistant'; $s.WorkingDirectory=Split-Path $env:FEM_SCRIPT; $s.Save()"""
        subprocess.run(["powershell.exe", "-NoProfile", "-Command", ps], env=env, check=True)
        os.startfile(str(startup))
    else:
        domain = "gui/" + str(os.getuid())
        subprocess.run(["launchctl", "bootout", domain + "/" + label], capture_output=True)
        if remove:
            plist.unlink(missing_ok=True)
            return
        plist.parent.mkdir(parents=True, exist_ok=True)
        plist.write_bytes(plistlib.dumps(dict(Label=label, ProgramArguments=[sys.executable, str(script), "--assistant"],
            EnvironmentVariables={"PATH":os.environ["PATH"]}, RunAtLoad=True)))
        subprocess.run(["launchctl", "bootstrap", domain, str(plist)], check=True)

def bundled_build():
    match = re.search(r'^BUILD = "([^"]+)"', Path(__file__).with_name(script.name).read_text(encoding="utf-8"), re.M)
    return match.group(1) if match else ""

def running_build():
    """Build of the connector on port 8789; "" for one older than the build field."""
    req = urllib.request.Request("http://127.0.0.1:8789/assistant/info", headers={"Origin":SITE})
    try:
        with urllib.request.urlopen(req, timeout=1) as response:
            return str(json.loads(response.read()).get("build", ""))
    except (OSError, ValueError):
        return ""

def stop_running():
    """Stop an older connector so the new one can take port 8789."""
    if WIN:
        ps = ("Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*smartbridge_connector.py*--assistant*' } "
              "| ForEach-Object { Stop-Process -Id $_.ProcessId -Force }")
        subprocess.run(["powershell.exe", "-NoProfile", "-Command", ps], capture_output=True)
    else:
        subprocess.run(["launchctl", "bootout", "gui/" + str(os.getuid()) + "/" + label], capture_output=True)
    for _ in range(25):
        if not ready():
            return
        time.sleep(.2)

def ready():
    req = urllib.request.Request("http://127.0.0.1:8789/assistant/version", headers={"Origin":SITE})
    try:
        with urllib.request.urlopen(req, timeout=1) as response:
            return response.read() == b'{"version": 1}'
    except OSError:
        return False

if __name__ == "__main__":
    if not WIN and sys.platform != "darwin":
        sys.exit("Windows and macOS are supported.")
    if "--remove" in sys.argv:
        registration(remove=True)
        (root / "browser.sha256").unlink(missing_ok=True)
        sys.exit("Startup registration and browser pairing removed.")
    if sys.version_info < (3, 9):
        sys.exit("Install Python 3.9 or later.")
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    if ready() and running_build() != bundled_build():
        stop_running()
    if not ready():
        shutil.copy2(Path(__file__).with_name(script.name), script)
        shutil.copytree(Path(__file__).with_name("solve-kit"), root / "solve-kit", dirs_exist_ok=True)
        registration()
    for _ in range(25):
        if ready():
            print("Assistant ready (build " + (running_build() or "unknown") + "). Return to the setup page; it continues automatically.")
            if "--from-site" not in sys.argv:
                import webbrowser
                webbrowser.open(SITE + "/#/setup")
            break
        time.sleep(.4)
    else:
        sys.exit("Assistant could not start. Close the previous connector on port 8789 and run the installer again.")

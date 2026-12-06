"""Install for this OS user, or remove startup registration with --remove."""
import os
import plistlib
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
    if not ready():
        shutil.copy2(Path(__file__).with_name(script.name), script)
        registration()
    for _ in range(25):
        if ready():
            print("Assistant ready. Open the workspace and choose Pair this browser.")
            if "--from-site" not in sys.argv:
                import webbrowser
                webbrowser.open(SITE + "/#/projects")
            break
        time.sleep(.4)
    else:
        sys.exit("Assistant could not start. Close the previous connector on port 8789 and run the installer again.")

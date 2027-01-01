"""Install for this OS user, or remove startup registration with --remove."""
from http.client import HTTPConnection, HTTPException
import json
import os
import plistlib
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

# Development checkout and the flat, packaged installer use the same connector.
payload = Path(__file__).resolve().parent
if not (payload / "smartbridge_connector.py").is_file() and payload.name == "local-assistant":
    sys.path.insert(0, str(payload.parents[1] / "public/abaqus"))
import smartbridge_connector as connector

SITE = connector.ORIGIN
WIN = os.name == "nt"
root = connector.ASSISTANT_DIR
script = root / "smartbridge_connector.py"
label = "site.engineer-ai-digitaltwinning.assistant"
plist = Path.home() / "Library/LaunchAgents" / (label + ".plist")
startup = Path(os.environ.get("APPDATA", ".")) / "Microsoft/Windows/Start Menu/Programs/Startup/Engineer-AI-DigitalTwinning.lnk"


def registration(remove=False):
    if connector.TEST_MODE:
        if not remove:
            proc = subprocess.Popen([sys.executable, "-Es", str(script), "--assistant"], cwd=root,
                                    stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                    start_new_session=True)
            (root / "test.pid").write_text(str(proc.pid), encoding="ascii")
        return
    if WIN:
        if remove:
            startup.unlink(missing_ok=True)
            return
        pythonw = Path(sys.executable).with_name("pythonw.exe")
        startup.parent.mkdir(parents=True, exist_ok=True)
        env = dict(os.environ, FEM_SHORTCUT=str(startup), FEM_PYTHON=str(pythonw if pythonw.is_file() else sys.executable),
                   FEM_SCRIPT=str(script))
        ps = """$ErrorActionPreference='Stop'; $s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:FEM_SHORTCUT);
$s.TargetPath=$env:FEM_PYTHON; $s.Arguments='-Es "'+$env:FEM_SCRIPT+'" --assistant'; $s.WorkingDirectory=Split-Path $env:FEM_SCRIPT; $s.Save()"""
        subprocess.run(["powershell.exe", "-NoProfile", "-Command", ps], env=env, check=True)
        os.startfile(str(startup))
    else:
        domain = "gui/" + str(os.getuid())
        subprocess.run(["launchctl", "bootout", domain + "/" + label], capture_output=True)
        if remove:
            plist.unlink(missing_ok=True)
            return
        plist.parent.mkdir(parents=True, exist_ok=True)
        claude = connector.agent_program("claude")
        paths = ([str(Path(claude).parent)] if claude else []) + ["/usr/bin", "/bin", "/usr/sbin", "/sbin"]
        plist.write_bytes(plistlib.dumps(dict(Label=label, ProgramArguments=[sys.executable, "-Es", str(script), "--assistant"],
                                              EnvironmentVariables={"PATH": os.pathsep.join(paths)}, RunAtLoad=True)))
        subprocess.run(["launchctl", "bootstrap", domain, str(plist)], check=True)


def bundled_build():
    return connector.BUILD


def query(endpoint):
    conn = HTTPConnection(*connector.ADDRESS, timeout=1)
    try:
        conn.request("GET", "/assistant/" + endpoint, headers={"Origin": SITE})
        response = conn.getresponse()
        if response.status == 200:
            data = json.loads(response.read(4096))
            if isinstance(data, dict):
                return data
    except (HTTPException, OSError, ValueError):
        pass
    finally:
        conn.close()
    return {}


def ready():
    return query("version") == {"version": 1}


def stop_running():
    """Only replace our own registered assistant. Leave other profiles and preview processes alone."""
    if connector.TEST_MODE:
        sys.exit("The test port is already occupied.")
    if WIN:
        ps = """Get-CimInstance Win32_Process | Where-Object {
            $_.Name -in 'python.exe','pythonw.exe' -and
            $_.CommandLine -and $_.CommandLine.Contains('"' + $env:FEM_SCRIPT + '" --assistant') -and
            $_.CommandLine -notmatch '--preview'
        } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"""
        subprocess.run(["powershell.exe", "-NoProfile", "-Command", ps], capture_output=True,
                       env=dict(os.environ, FEM_SCRIPT=str(script)))
    else:
        subprocess.run(["launchctl", "bootout", "gui/" + str(os.getuid()) + "/" + label], capture_output=True)
    for _ in range(25):
        if not ready():
            return
        time.sleep(.2)
    sys.exit("Close the previous assistant and rerun setup. / 请关闭旧版本机助手后重试。")


def main():
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="replace")  # a legacy code page cannot print every message
    if not WIN and sys.platform != "darwin":
        sys.exit("Windows and macOS are supported.")
    if "--remove" in sys.argv:
        registration(remove=True)
        (root / "browser.sha256").unlink(missing_ok=True)
        print("Startup registration and browser pairing removed.")
        return
    if sys.version_info < (3, 9):
        sys.exit("Install Python 3.9 or later.")
    import setup_components
    import setup_runtime
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    connector.setup_runtime = setup_runtime
    if ready():
        build = str(query("info").get("build", ""))
        if re.fullmatch(r"\d+(?:\.\d+)+", build) and tuple(map(int, build.split("."))) > tuple(map(int, bundled_build().split("."))):
            sys.exit("A newer assistant is already installed. / 已安装更新版本。")
        if build != bundled_build():
            stop_running()
    elif not connector.TEST_MODE:
        stop_running()  # an older helper may hold the port without being able to answer
    if (payload / "plugin-source.json").is_file():
        shutil.copyfile(payload / "plugin-source.json", root / "plugin-source.json")
    setup_components.SOURCE = root / "plugin-source.json"
    manager = setup_components.Manager(connector)
    # Own the setup before the helper starts, so the page never sees "missing" while this installer is about to run.
    try:
        lock = setup_components.acquire_lock(root)
    except RuntimeError:
        print("Setup already running. / 正在安装中。")
        return
    manager._progress("python", {})
    if not ready():
        for name in ("setup_components.py", "setup_runtime.py"):
            shutil.copy2(payload / name, root / name)
        shutil.copy2(connector.__file__, script)
        shutil.copytree(connector.SOLVE_KIT_DIR, root / "solve-kit", dirs_exist_ok=True)
        registration()
    for _ in range(50):
        if ready() and query("info").get("build") == bundled_build():
            break
        time.sleep(.3)
    else:
        sys.exit("Assistant could not start. Close the previous assistant and retry. / 助手启动失败，请关闭旧版后重试。")

    print("Assistant started. Keep setup open. / 本机助手已启动，请等待组件安装完成。", flush=True)
    if "--from-site" not in sys.argv and not connector.TEST_MODE:
        import webbrowser
        webbrowser.open(SITE + "/#/setup")
    manager._install(setup_components.IDS, lock, lambda name: print("Installing / 正在安装", name, flush=True))
    for item in manager.status()["components"]:
        print(item["id"], item["state"], item["version"] or item["detail"] or "", flush=True)
    print("Return to the setup page to continue. / 请返回设置页面继续。")


if __name__ == "__main__":
    try:
        main()
    except (OSError, subprocess.SubprocessError):
        sys.exit("Could not install or start the assistant. Check permissions and retry. / 安装或启动失败，请检查权限后重试。")

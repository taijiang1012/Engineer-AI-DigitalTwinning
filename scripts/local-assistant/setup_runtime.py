"""Per-user runtime discovery and installation shared by setup and repair."""
import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.request


WIN = os.name == "nt"
# Wheels for the managed Python and older corporate Python installations.
if sys.version_info >= (3, 12):
    PINS = dict(PyMuPDF="1.28.2", numpy="2.6.0", scipy="1.18.1", pandas="3.1.2")
elif sys.version_info >= (3, 11):
    PINS = dict(PyMuPDF="1.28.2", numpy="2.4.6", scipy="1.17.1", pandas="3.1.2")
elif sys.version_info >= (3, 10):
    PINS = dict(PyMuPDF="1.28.2", numpy="2.2.6", scipy="1.15.3", pandas="2.3.3")
else:
    PINS = dict(PyMuPDF="1.26.5", numpy="2.0.2", scipy="1.13.1", pandas="2.3.3")

GIT_RELEASE = "https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/"
GIT_SHA256 = {
    "64-bit": "61c3b2828a05e801c8b0f70abfd6df3d8af8c25dfd117d96aadb28f6f326f391",
    "arm64": "6f417e0941afd7fb2db81ffea2984bb77b8df23e595cb183bc38fb3b6d43e30e",
}


class InstallError(RuntimeError):
    """The installer records a short reason code, never subprocess output."""


def venv_python(root):
    return root / "venv" / ("Scripts/python.exe" if WIN else "bin/python")


def _executable(paths):
    return next((str(p) for p in paths if p and p.is_absolute() and p.is_file() and os.access(p, os.X_OK)), None)


def claude_program(root):
    # The native installer adds its launcher after the assistant has started.
    native = Path.home() / ".local/bin" / ("claude.exe" if WIN else "claude")
    if os.environ.get("SMARTBRIDGE_TEST_NO_STARTUP") == "1":
        return _executable([native])
    found = shutil.which("claude")
    candidates = [native, Path(found) if found else None]
    if WIN and os.environ.get("APPDATA"):
        candidates.append(Path(os.environ["APPDATA"]) / "npm/claude.cmd")
    if not WIN:
        candidates.extend([Path("/opt/homebrew/bin/claude"), Path("/usr/local/bin/claude")])
    return _executable(candidates)


def bash_program(root):
    if not WIN:
        return _executable([Path("/bin/bash")]) or shutil.which("bash")
    # Windows' System32 bash.exe is a WSL launcher, not Git Bash.
    paths = [root / "git/bin/bash.exe"]
    if os.environ.get("CLAUDE_CODE_GIT_BASH_PATH"):
        paths.append(Path(os.environ["CLAUDE_CODE_GIT_BASH_PATH"]))
    for key, folder in (("LOCALAPPDATA", "Programs/Git"), ("ProgramFiles", "Git"), ("ProgramFiles(x86)", "Git")):
        if os.environ.get(key):
            paths.append(Path(os.environ[key]) / folder / "bin/bash.exe")
    git = shutil.which("git.exe")
    if git:
        paths.append(Path(git).parent.parent / "bin/bash.exe")
    return _executable(paths)


def _run(args, root, timeout, env=None):
    return subprocess.run(args, check=True, timeout=timeout, cwd=root, env=env, stdin=subprocess.DEVNULL,
                          capture_output=True, text=True, errors="replace",
                          creationflags=subprocess.CREATE_NO_WINDOW if WIN else 0).stdout.strip()


def probe(component_id, connector):
    """Return a checked numeric version or a path-free diagnostic. Never check login here."""
    root = connector.ASSISTANT_DIR
    if component_id == "python":
        if sys.version_info < (3, 9) or not Path(sys.executable).is_file():
            return None, "Run the assistant installer to restore Python."
        return ".".join(map(str, sys.version_info[:3])), None
    try:
        if component_id == "pymupdf":
            python = venv_python(root)
            if not python.is_file():
                return None, "The modeling environment is missing."
            # Some fitz releases print a deprecation warning to stdout even on success.
            check = ("import sys, fitz, numpy, scipy, pandas; from importlib.metadata import version; "
                     f"pins = {PINS!r}; "
                     "sys.exit(0 if all(version(k) == v for k, v in pins.items()) else 1)")
            _run([python, "-I", "-c", check], root, 30)
            return PINS["PyMuPDF"], None
        elif component_id == "bash":
            bash = bash_program(root)
            if not bash:
                return None, "Git Bash is missing." if WIN else "Bash is missing."
            output = _run([bash, "--version"], root, 8, dict(os.environ, LC_ALL="C"))
            match = re.match(r"GNU bash, version (\d+(?:\.\d+){1,3})", output)
            if match:
                return match[1], None
        elif component_id == "claude":
            command = connector.agent_command("claude")
            if not command:
                return None, "Claude Code is missing or unavailable."
            output = _run([*command, "--version"], root, 15, connector.agent_env())
            match = re.fullmatch(r"(\d+\.\d+\.\d+)(?: \(Claude Code\))?", output)
            if match:
                return match[1], None
    except (OSError, subprocess.SubprocessError):
        pass
    return None, "The installed component did not pass its check."


def _install_venv(root):
    python = Path(sys.executable)
    if python.name.lower() == "pythonw.exe":
        python = python.with_name("python.exe")
    _run([python, "-I", "-m", "venv", root / "venv"], root, 120)
    # Reinstall even if metadata survived an interrupted install but imports fail.
    _run([venv_python(root), "-I", "-m", "pip", "install", "--disable-pip-version-check",
          "--no-input", "--only-binary=:all:", "--force-reinstall",
          *(f"{name}=={version}" for name, version in PINS.items())], root, 600)


def _install_git(root):
    arch = os.environ.get("PROCESSOR_ARCHITEW6432") or os.environ.get("PROCESSOR_ARCHITECTURE")
    target = "arm64" if arch == "ARM64" else "64-bit"
    name = f"PortableGit-2.56.1.2-{target}.7z.exe"
    with tempfile.TemporaryDirectory(dir=root) as temp:
        package = Path(temp) / name
        digest = hashlib.sha256()
        with urllib.request.urlopen(GIT_RELEASE + name, timeout=90) as response, package.open("wb") as dest:
            while chunk := response.read(1024 * 1024):
                digest.update(chunk)
                dest.write(chunk)
        if digest.hexdigest() != GIT_SHA256[target]:
            raise InstallError("git_hash")
        _run([package, "-y", "-o" + str(root / "git")], root, 240)


def _install_claude(root, env):
    if WIN:
        # UseBasicParsing prevents an interactive prompt on patched Windows PowerShell 5.1.
        ps = """$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$PSDefaultParameterValues['Invoke-WebRequest:UseBasicParsing'] = $true
Invoke-RestMethod -UseBasicParsing -Uri 'https://claude.ai/install.ps1' | Invoke-Expression"""
        _run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", ps], root, 600, env)
    else:
        with tempfile.TemporaryDirectory(dir=root) as temp:
            script = Path(temp) / "install.sh"
            _run(["/usr/bin/curl", "-qfsSL", "--proto", "=https", "--output", script,
                  "https://claude.ai/install.sh"], root, 90, env)
            _run(["/bin/bash", script], root, 600, env)


def install(component_id, connector):
    """Called only after a failed probe. The caller probes again after return."""
    root = connector.ASSISTANT_DIR
    try:
        if component_id == "pymupdf":
            _install_venv(root)
        elif component_id == "bash" and WIN:
            _install_git(root)
        elif component_id == "claude":
            if connector.agent_program("claude"):
                raise InstallError("claude_broken")
            _install_claude(root, connector.agent_env())
        else:
            raise InstallError("rerun")
    except (OSError, subprocess.SubprocessError) as exc:
        raise InstallError("install") from exc

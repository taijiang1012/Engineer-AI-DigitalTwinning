"""Shared, per-user setup for the installer and the paired assistant."""
import hashlib
import json
import ntpath
import os
from pathlib import Path, PureWindowsPath
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import urllib.request
import zipfile

import setup_runtime

IDS = ("python", "pymupdf", "bash", "claude", "plugin")
SOURCE = Path(__file__).with_name("plugin-source.json")
MAX_BYTES = 100 * 1024 * 1024
VERSION = re.compile(r"[A-Za-z0-9][A-Za-z0-9._+-]{0,63}")
NEED_ZIP = "Choose the fem plugin zip you were given."
ERRORS = {
    "git_hash": "Git Bash download failed its checksum check.",
    "plugin_hash": "Plugin checksum mismatch. Check the supplied archive.",
    "plugin_invalid": "Check the configured plugin source, version and zip.",
    "claude_broken": "Existing Claude Code failed its check. Repair that installation first.",
    "rerun": "Run the assistant installer to restore this component.",
    "verify": "Installation finished but verification failed.",
    "install": "Installation failed. Check network access and retry.",
}


def reserved(name):
    if hasattr(ntpath, "isreserved"):
        return ntpath.isreserved(name)
    return PureWindowsPath(name).is_reserved()


def valid_version(value):
    return (isinstance(value, str) and VERSION.fullmatch(value) and not value.endswith(".")
            and not reserved(value))


def read_source(allow_test=False):
    """Validate at packaging time and again before downloading. Never accept a URL from the browser."""
    try:
        data = json.loads(SOURCE.read_bytes())
        if not isinstance(data, dict) or set(data) != {"url", "sha256", "version"}:
            raise ValueError
        url, digest, version = data["url"], data["sha256"], data["version"]
        u = urllib.parse.urlsplit(url)
        local_test = (allow_test and os.environ.get("SMARTBRIDGE_TEST_NO_STARTUP") == "1" and os.environ.get("SMARTBRIDGE_TEST_PORT")
                      and u.scheme == "http" and u.hostname == "127.0.0.1" and u.port and u.port not in (8789, 8790))
        if ((u.scheme != "https" and not local_test) or not u.hostname or u.username is not None or u.query
                or u.fragment or not re.fullmatch(r"[a-fA-F0-9]{64}", digest) or not valid_version(version)):
            raise ValueError
        return url, digest.lower(), version
    except (OSError, ValueError, TypeError, AttributeError, RecursionError):
        raise ValueError("Invalid plugin source configuration.") from None


def choose_plugin_zip():
    if os.name == "nt":
        command = ["powershell.exe", "-NoProfile", "-STA", "-Command",
                   "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms; "
                   "$p=New-Object System.Windows.Forms.OpenFileDialog; $p.Title='Choose the fem plugin zip'; "
                   "$p.Filter='Zip archive (*.zip)|*.zip'; if($p.ShowDialog() -eq 'OK'){[Console]::WriteLine($p.FileName)}"]
    elif sys.platform == "darwin":
        command = ["/usr/bin/osascript", "-e",
                   'POSIX path of (choose file with prompt "Choose the fem plugin zip" of type {"public.zip-archive"})']
    else:
        return None
    result = subprocess.run(command, capture_output=True, timeout=180, encoding="utf-8",
                            creationflags=0x08000000 if os.name == "nt" else 0)
    path = result.stdout.rstrip("\r\n")
    return Path(path) if result.returncode == 0 and path else None


def extract_plugin(path, stage):
    # Extract only regular files and directories, including when a Windows zip is opened on macOS.
    with zipfile.ZipFile(path) as archive:
        entries = archive.infolist()
        if len(entries) > 5000 or sum(i.file_size for i in entries) > MAX_BYTES:
            raise ValueError
        for item in entries:
            name = item.orig_filename
            parts = (name[:-1] if item.is_dir() else name).split("/")
            kind = stat.S_IFMT(item.external_attr >> 16)
            if (kind not in (0, stat.S_IFREG, stat.S_IFDIR) or item.flag_bits & 1
                    or re.search(r"[\\:\x00-\x1f]", name)
                    or any(not p or p.endswith((".", " ")) or reserved(p) for p in parts)):
                raise ValueError
            if parts[0] == "__MACOSX" or parts[-1] == ".DS_Store":
                continue
            dest = stage.joinpath(*parts)
            if item.is_dir():
                dest.mkdir(parents=True, exist_ok=True)
            else:
                dest.parent.mkdir(parents=True, exist_ok=True)
                with archive.open(item) as src, dest.open("xb") as out:
                    shutil.copyfileobj(src, out)
                if item.external_attr >> 16 & 0o111:
                    dest.chmod(0o700)
    children = list(stage.iterdir())
    return children[0] if len(children) == 1 and children[0].is_dir() else stage


def install_plugin_zip(connector, path, expected=None):
    if connector.fem_plugin():
        return
    root = connector.ASSISTANT_DIR
    plugins = root / "plugin"
    try:
        if path.suffix.lower() != ".zip" or not path.is_file() or plugins.is_symlink():
            raise ValueError
        plugins.mkdir(mode=0o700, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=plugins) as tmp:
            folder = extract_plugin(path, Path(tmp))
            version = connector.fem_plugin_version(folder)
            if version == "?":
                version = expected or "local"
            if not valid_version(version) or (expected and version != expected):
                raise ValueError
            dest = plugins / version
            # Recheck after extraction in case the engineer selected a plugin in the meantime.
            if connector.fem_plugin():
                return
            if dest.exists() or dest.is_symlink():
                raise ValueError
            folder.rename(dest)
            try:
                connector._fem_atomic_write_json(root / "fem.json", {"plugin": dest.relative_to(root).as_posix()})
            except Exception:
                shutil.rmtree(dest, ignore_errors=True)
                raise
    except Exception:
        raise ValueError("Cannot install this zip. Choose a valid fem plugin archive.") from None


def download_plugin(connector):
    url, expected, version = read_source(allow_test=connector.TEST_MODE)
    with tempfile.TemporaryDirectory(dir=connector.ASSISTANT_DIR) as tmp:
        path = Path(tmp) / "plugin.zip"
        digest = hashlib.sha256()
        with urllib.request.urlopen(url, timeout=45) as response, path.open("xb") as out:
            if url.startswith("https:") and not response.url.startswith("https:"):
                raise ValueError
            while chunk := response.read(1024 * 1024):
                if out.tell() + len(chunk) > MAX_BYTES + 8 * 1024 * 1024:
                    raise ValueError
                digest.update(chunk)
                out.write(chunk)
        if digest.hexdigest() != expected:
            raise setup_runtime.InstallError("plugin_hash")
        install_plugin_zip(connector, path, version)


def acquire_lock(root):
    """A process or thread can own setup. Closing the file (also on a crash) releases the lock."""
    handle = (root / "setup.lock").open("a+b")
    try:
        if os.name == "nt":
            import msvcrt
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return handle
    except OSError as exc:
        handle.close()
        raise RuntimeError("Setup is already running.") from exc


class Manager:
    def __init__(self, connector):
        self.connector = connector
        self.root = connector.ASSISTANT_DIR
        self.state = self.root / "setup-state.json"
        self.cache = {}
        self.probing = threading.Lock()

    def _read(self):
        try:
            data = json.loads(self.state.read_bytes())
            if isinstance(data, dict) and isinstance(data.get("failed"), dict):
                data["failed"] = {n: reason for n, reason in data["failed"].items()
                                  if n in IDS and isinstance(reason, str) and reason in ERRORS}
                return data
        except (OSError, ValueError, RecursionError):
            pass
        return {"failed": {}}

    def _progress(self, active, failed):
        self.connector._fem_atomic_write_json(self.state, {
            "running": bool(active), "active": active, "failed": failed, "updated": time.time_ns()
        })

    def _check(self, name):
        if name == "plugin":
            folder = self.connector.fem_plugin()
            version = self.connector.fem_plugin_version(folder) if folder else None
            return version, None
        return setup_runtime.probe(name, self.connector)

    def _component(self, name, data):
        state, version, detail = "missing", None, None
        if name == data.get("active"):
            state = "installing"
        else:
            try:
                # A new installer checkpoint invalidates negative checks in the already-running helper.
                with self.probing:
                    key = data.get("updated")
                    cached = self.cache.get(name)
                    if name == "plugin" or not cached or cached[0] != key or time.monotonic() >= cached[1]:
                        result = self._check(name)
                        self.cache[name] = key, time.monotonic() + (30 if result[0] else 4), result
                    version, detail = self.cache[name][2]
            except Exception:
                state, detail = "failed", "Component check failed."
            if version:
                state = "ready"
                if not valid_version(version):
                    version = None
            elif name == "plugin" and not SOURCE.is_file():
                state, detail = "needs_file", NEED_ZIP
            elif name in data["failed"]:
                state, detail = "failed", ERRORS[data["failed"][name]]
        repairable = state in ("missing", "failed") and name != "python" and (name != "bash" or os.name == "nt")
        return dict(id=name, state=state, version=version, detail=detail, repairable=repairable)

    def status(self):
        data = self._read()
        if data.get("active"):
            # A journal entry alone never proves that the worker survived an interruption.
            try:
                acquire_lock(self.root).close()
            except RuntimeError:
                pass
            else:
                data["active"] = None
        return {"running": bool(data.get("active")), "components": [self._component(n, data) for n in IDS]}

    def _install(self, names, lock, on_install=None):
        with lock:
            failed = self._read()["failed"]
            try:
                for name in names:
                    failed.pop(name, None)
                    if name == "plugin" and not SOURCE.is_file():
                        continue
                    self._progress(name, failed)
                    try:
                        if self._check(name)[0]:
                            continue
                        if on_install:
                            on_install(name)
                        if name == "plugin":
                            download_plugin(self.connector)
                        else:
                            setup_runtime.install(name, self.connector)
                        if not self._check(name)[0]:
                            failed[name] = "verify"
                    except setup_runtime.InstallError as exc:
                        failed[name] = str(exc) if str(exc) in ERRORS else "install"
                    except ValueError:
                        failed[name] = "plugin_invalid" if name == "plugin" else "install"
                    except Exception:
                        failed[name] = "install"
            finally:
                self._progress(None, failed)

    def install_all(self, on_install=None):
        self._install(IDS, acquire_lock(self.root), on_install)

    def repair(self, name):
        if name not in IDS:
            raise ValueError("Unknown component.")
        lock = acquire_lock(self.root)
        try:
            self._progress(name, self._read()["failed"])
            threading.Thread(target=self._install, args=((name,), lock), daemon=True).start()
        except Exception:
            lock.close()
            raise
        return self.status()

    def plugin_file(self):
        with acquire_lock(self.root):
            if not self.connector.fem_plugin():
                failed = self._read()["failed"]
                self._progress("plugin", failed)
                try:
                    path = choose_plugin_zip()
                    if not path:
                        raise ValueError("No plugin zip selected.")
                    install_plugin_zip(self.connector, path)
                    failed.pop("plugin", None)
                except (OSError, UnicodeError, subprocess.SubprocessError):
                    raise ValueError("Could not open the file chooser.") from None
                finally:
                    self._progress(None, failed)
        return self.status()

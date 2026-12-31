"""Build the single-file Windows launcher anywhere, and the macOS disk image on macOS."""
import base64
import io
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

from package import assets, here, payload_files

files = list(payload_files())
payload = io.BytesIO()
with ZipFile(payload, "w", ZIP_DEFLATED) as archive:
    for path, name in files:
        archive.write(path, name)
    archive.write(here / "bootstrap-windows.ps1", "bootstrap-windows.ps1")

# Keep the command line short. Read the local payload from the final line of the CMD.
launcher = r"""@echo off
setlocal DisableDelayedExpansion
set "FEM_INSTALLER=%~f0"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -Command "$ErrorActionPreference='Stop'; $p=Join-Path $env:TEMP ([guid]::NewGuid().ToString()); [void][IO.Directory]::CreateDirectory($p); try { $data=Get-Content -LiteralPath $env:FEM_INSTALLER -Tail 1; $z=Join-Path $p 'setup.zip'; [IO.File]::WriteAllBytes($z,[Convert]::FromBase64String($data)); Expand-Archive -LiteralPath $z -DestinationPath $p; & ([scriptblock]::Create([IO.File]::ReadAllText((Join-Path $p 'bootstrap-windows.ps1')))) $p -FromSite; exit $LASTEXITCODE } finally { Remove-Item -LiteralPath $p -Recurse -Force }"
set "RESULT=%errorlevel%"
if not "%RESULT%"=="0" pause
exit /b %RESULT%
"""
(assets / "Enable-Modeling.cmd").write_bytes(launcher.replace("\n", "\r\n").encode("ascii") + base64.b64encode(payload.getvalue()) + b"\r\n")
if sys.platform != "darwin":
    print("Built Enable-Modeling.cmd. Run this script on macOS to rebuild Enable-Modeling.dmg.")
    sys.exit(0)

with tempfile.TemporaryDirectory() as folder:
    app = Path(folder) / "Enable Modeling.app"
    subprocess.run(["osacompile", "-o", app, here / "launch.applescript"], check=True)
    resources = app / "Contents/Resources"
    for path, name in files + [(assets / "install-mac.sh", "install-mac.sh")]:
        (resources / name).parent.mkdir(exist_ok=True)
        shutil.copyfile(path, resources / name)
    subprocess.run(["codesign", "--force", "--sign", "-", app], check=True)
    subprocess.run(["hdiutil", "create", "-ov", "-quiet", "-volname", "Engineer-AI-DigitalTwinning",
                    "-srcfolder", folder, "-format", "UDZO", assets / "Enable-Modeling.dmg"], check=True)

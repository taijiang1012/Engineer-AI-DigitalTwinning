"""Build the single-file Windows launcher anywhere, and the macOS disk image on macOS."""
import base64
import sys
import io
import shutil
import subprocess
import tempfile
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

here = Path(__file__).resolve().parent
assets = here.parents[1] / "public/abaqus"
files = [here / "install.py", assets / "smartbridge_connector.py"]
kit = [p for p in sorted((assets / "solve-kit").iterdir()) if p.is_file()]
payload = io.BytesIO()
with ZipFile(payload, "w", ZIP_DEFLATED) as archive:
    for path in files:
        archive.write(path, path.name)
    for path in kit:
        archive.write(path, "solve-kit/" + path.name)
# PowerShell reads the embedded archive from this file, avoiding command-length limits.
launcher = r"""@echo off
setlocal
set "FEM_INSTALLER=%~f0"
powershell.exe -NoProfile -Command "$ErrorActionPreference='Stop'; $p=Join-Path $env:TEMP ([guid]::NewGuid()); [void](New-Item -Type Directory $p); try { $data=(Get-Content -LiteralPath $env:FEM_INSTALLER -Tail 1); $z=Join-Path $p setup.zip; [IO.File]::WriteAllBytes($z,[Convert]::FromBase64String($data)); Expand-Archive -LiteralPath $z -DestinationPath $p; $s=Join-Path $p install.py; if(Test-Path 'C:\VApps\Anaconda3\python.exe'){ & 'C:\VApps\Anaconda3\python.exe' $s --from-site } elseif(Get-Command py -ErrorAction SilentlyContinue){py -3 $s --from-site} else {python $s --from-site}; exit $LASTEXITCODE } finally {Remove-Item -LiteralPath $p -Recurse -Force}"
if errorlevel 1 pause
exit /b
"""
(assets / "Enable-Modeling.cmd").write_bytes(launcher.replace("\n", "\r\n").encode("ascii") + base64.b64encode(payload.getvalue()) + b"\r\n")
if sys.platform != "darwin":
    print("Built Enable-Modeling.cmd. Run this script on macOS to rebuild Enable-Modeling.dmg.")
    sys.exit(0)
with tempfile.TemporaryDirectory() as folder:
    app = Path(folder) / "Enable Modeling.app"
    subprocess.run(["osacompile", "-o", app, here / "launch.applescript"], check=True)
    for path in files:
        shutil.copy2(path, app / "Contents/Resources")
    (app / "Contents/Resources/solve-kit").mkdir()
    for path in kit:
        shutil.copy2(path, app / "Contents/Resources/solve-kit")
    subprocess.run(["codesign", "--force", "--sign", "-", app], check=True)
    subprocess.run(["hdiutil", "create", "-ov", "-quiet", "-volname", "Engineer-AI-DigitalTwinning",
                    "-srcfolder", folder, "-format", "UDZO", assets / "Enable-Modeling.dmg"], check=True)

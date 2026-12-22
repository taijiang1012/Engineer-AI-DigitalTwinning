"""Build the public solver zip using an explicit, code-only allow list."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

here = Path(__file__).resolve().parent
assets = here.parents[1] / "public" / "abaqus"
with ZipFile(assets / "Start-Solver.zip", "w", ZIP_DEFLATED) as archive:
    for path in [here / "Start-Solver.cmd", here / "solver.py", assets / "smartbridge_connector.py"]:
        data = path.read_bytes()
        if path.suffix == ".cmd":
            data = data.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
        archive.writestr(path.name, data)

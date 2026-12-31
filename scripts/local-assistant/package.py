from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
here = Path(__file__).resolve().parent
assets = here.parents[1] / "public" / "abaqus"
with ZipFile(assets / "local-assistant.zip", "w", ZIP_DEFLATED) as archive:
    for path in [here / "install.py", here / "Install-Windows.cmd", here / "Install-Mac.command", assets / "smartbridge_connector.py"]:
        archive.write(path, "Engineer-AI-Assistant/" + path.name)
    for path in sorted((assets / "solve-kit").iterdir()):
        if path.is_file():
            archive.write(path, "Engineer-AI-Assistant/solve-kit/" + path.name)

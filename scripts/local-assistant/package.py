"""Explicit payload shared by the zip, Windows launcher and Mac app."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

here = Path(__file__).resolve().parent
assets = here.parents[1] / "public" / "abaqus"


def payload_files():
    for path in (here / "install.py", here / "setup_components.py", here / "setup_runtime.py",
                 assets / "smartbridge_connector.py"):
        yield path, path.name
    source = here / "plugin-source.json"
    if source.is_file():
        # Published packages must never include credentials or unrecognized fields.
        from setup_components import read_source
        read_source()
        yield source, source.name
    for path in sorted((assets / "solve-kit").iterdir()):
        if path.is_file():
            yield path, "solve-kit/" + path.name


if __name__ == "__main__":
    prefix = "Engineer-AI-Assistant/"
    files = list(payload_files())
    with ZipFile(assets / "local-assistant.zip", "w", ZIP_DEFLATED) as archive:
        for path, name in files:
            archive.write(path, prefix + name)
        for path in (here / "Install-Mac.command", assets / "install-mac.sh", here / "bootstrap-windows.ps1"):
            archive.write(path, prefix + path.name)
        cmd = here / "Install-Windows.cmd"
        archive.writestr(prefix + cmd.name, cmd.read_bytes().replace(b"\r\n", b"\n").replace(b"\n", b"\r\n"))

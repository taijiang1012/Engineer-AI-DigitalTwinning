#!/usr/bin/env python3
"""The downloads on the site carry the current connector, and the installed copy can build solve packages."""
import base64
import io
from pathlib import Path
import sys
import unittest
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "public/abaqus"
CONNECTOR = (ASSETS / "smartbridge_connector.py").read_bytes()
KIT = {p.name: p.read_bytes() for p in (ASSETS / "solve-kit").iterdir() if p.is_file()}
HINT = "run package.py, package-solver.py and build-launchers.py in scripts/local-assistant"


class PackageTest(unittest.TestCase):
    def check(self, archive, prefix=""):
        self.assertEqual(archive.read(prefix + "smartbridge_connector.py"), CONNECTOR, HINT)
        self.assertEqual(archive.read(prefix + "install.py"), (ROOT / "scripts/local-assistant/install.py").read_bytes(), HINT)
        self.assertEqual({n.split("/")[-1]: archive.read(n) for n in archive.namelist() if "solve-kit/" in n}, KIT, HINT)

    def test_mac_zip(self):
        with ZipFile(ASSETS / "local-assistant.zip") as z:
            self.check(z, "Engineer-AI-Assistant/")

    def test_windows_launcher(self):
        data = (ASSETS / "Enable-Modeling.cmd").read_bytes().rstrip().split(b"\r\n")[-1]
        with ZipFile(io.BytesIO(base64.b64decode(data))) as z:
            self.check(z)

    def test_solver_zip(self):
        with ZipFile(ASSETS / "Start-Solver.zip") as z:
            self.assertEqual(z.read("smartbridge_connector.py"), CONNECTOR, HINT)


if __name__ == "__main__":
    unittest.main(verbosity=1)

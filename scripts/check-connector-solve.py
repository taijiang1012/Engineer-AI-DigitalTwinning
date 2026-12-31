"""Security, packaging, binding, and fake-Abaqus end-to-end tests for M1-B solve workflow.

Covers:
  - GET /fem/tasks/solve-package (auth, origin, task validation, manifest, sha256, tools, solve-kit)
  - POST /fem/tasks/results (valid upload, version dedup/no-overwrite, task/run/model_sha256 mismatch,
    missing manifest rejection vs unbound=1, path traversal, symlink, nested zip, >2000 entries, zip bomb)
  - GET /fem/tasks/results (list with dynamic modelMatches, download zip, format=json summary)
  - End-to-end fake-Abaqus stub execution of public/abaqus/solve-kit/run_solve.py

Uses temporary HOME/tasks directory and an ephemeral loopback port; never touches
~/SmartBridge-FEM or ports 4278/8790.
"""

import hashlib
import http.client
import io
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.parse
import zipfile
from http.server import ThreadingHTTPServer
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "public" / "abaqus"))
import smartbridge_connector as connector

ORIGIN = connector.ORIGIN
SECRET = "ef" * 32
TASK_ID = "sb-fem-123456abcdef"
OTHER_TASK_ID = "sb-fem-999999abcdef"
RUN_ID = "run-001"
PLUGIN_DIR = Path.home() / "Downloads" / "python" / "Engineer-AI-DigitalTwinning"

MINIMAL_INP = (
    "*HEADING\n"
    "Generic Test Bridge\n"
    "*NODE\n"
    "1, 0.0, 0.0, 0.0\n"
    "2, 120.0, 0.0, 0.0\n"
    "*ELEMENT, TYPE=B31, ELSET=EALL\n"
    "1, 1, 2\n"
    "*MATERIAL, NAME=STEEL\n"
    "*ELASTIC\n"
    "29000000.0, 0.3\n"
    "*DENSITY\n"
    "0.000734\n"
    "*BEAM SECTION, ELSET=EALL, MATERIAL=STEEL, SECTION=RECT\n"
    "10.0, 10.0\n"
    "*BOUNDARY\n"
    "1, 1, 6\n"
    "2, 2, 3\n"
    "*STEP\n"
    "*FREQUENCY, EIGENSOLVER=LANCZOS\n"
    "4\n"
    "*END STEP\n"
).encode("utf-8")

FAKE_ABAQUS_PY = """#!/usr/bin/env python3
import json, os, sys
from pathlib import Path

args = sys.argv[1:]
cwd = Path.cwd()
if "information=version" in args:
    print("Abaqus 2026 (fake stub)")
    sys.exit(0)
if args and args[0] == "python":
    # Handle `abaqus python <script> ...`
    script = args[1]
    if os.path.basename(script) == "export_odb.py":
        out_dir = Path(args[3])
        out_dir.mkdir(parents=True, exist_ok=True)
        if (out_dir / "selfweight.inp").is_file() or out_dir.name == "selfweight":
            (out_dir / "static_summary.json").write_text(json.dumps({
                "reaction_sum": [0.0, 0.0, 100.0],
                "max_abs_u": [0.0, 0.0, 0.05],
                "max_u": 0.05,
            }), encoding="utf-8")
            (out_dir / "static_rf.csv").write_text("instance_name,node_label,RF1,RF2,RF3\\nPART-1-1,1,0,0,50\\nPART-1-1,2,0,0,50\\n", encoding="utf-8")
            (out_dir / "static_u.csv").write_text("instance_name,node_label,U1,U2,U3\\nPART-1-1,1,0,0,0\\nPART-1-1,2,0,0,-0.05\\n", encoding="utf-8")
        else:
            (out_dir / "modal_frequencies.csv").write_text("mode_number,frequency_hz\\n1,2.345\\n2,6.789\\n", encoding="utf-8")
            (out_dir / "modal_nodes.csv").write_text("instance_name,node_label,x,y,z\\nPART-1-1,1,0,0,0\\nPART-1-1,2,120,0,0\\n", encoding="utf-8")
            (out_dir / "modal_elements.csv").write_text("instance_name,element_label,element_type,nodes\\nPART-1-1,1,B31,1 2\\n", encoding="utf-8")
            (out_dir / "modal_shapes.csv").write_text("mode_number,instance_name,node_label,U1,U2,U3\\n1,PART-1-1,1,0,0,0\\n1,PART-1-1,2,0,0,1.0\\n", encoding="utf-8")
            (out_dir / "model_info.json").write_text(json.dumps({"supports": [], "nodes": 2, "elements": 1}), encoding="utf-8")
            (out_dir / "meta.json").write_text(json.dumps({"job": "stub", "version": "v1"}), encoding="utf-8")
        sys.exit(0)
    rc = os.spawnv(os.P_WAIT, sys.executable, [sys.executable] + args[1:])
    sys.exit(rc)

job = None
for a in args:
    if a.startswith("job="):
        job = a.split("=", 1)[1]
if job:
    (cwd / f"{job}.sta").write_text("THE ANALYSIS HAS COMPLETED SUCCESSFULLY\\n", encoding="utf-8")
    (cwd / f"{job}.odb").write_bytes(b"FAKE-ODB-LARGE-BINARY")
    (cwd / ".modal_cache.pkl").write_bytes(b"FAKE-PICKLE-CACHE")
    (cwd / f"{job}.dat").write_text(
        "EIGENVALUE OUTPUT\\n"
        "      MODE NO   EIGENVALUE   FREQUENCY(RAD/TIME)  FREQUENCY(CYCLES/TIME)  GENERALIZED MASS\\n"
        "           1     2.170E+02      1.473E+01             2.345E+00             1.000E+00\\n"
        "           2     1.820E+03      4.266E+01             6.789E+00             1.000E+00\\n"
        "\\n"
        "PARTICIPATION FACTORS\\n"
        "      MODE NO    X-COMP       Y-COMP       Z-COMP       X-ROT        Y-ROT        Z-ROT\\n"
        "           1    0.000E+00    0.000E+00    1.200E+00    0.000E+00    0.000E+00    0.000E+00\\n"
        "           2    0.000E+00    1.100E+00    0.000E+00    0.000E+00    0.000E+00    0.000E+00\\n"
        "\\n"
        "EFFECTIVE MASS\\n"
        "      MODE NO    X-COMP       Y-COMP       Z-COMP       X-ROT        Y-ROT        Z-ROT\\n"
        "           1    0.000E+00    0.000E+00    1.440E+00    0.000E+00    0.000E+00    0.000E+00\\n"
        "           2    0.000E+00    1.210E+00    0.000E+00    0.000E+00    0.000E+00    0.000E+00\\n",
        encoding="utf-8",
    )
    sys.exit(0)
sys.exit(0)
"""


def make_zip(entries):
    """entries: list of (name, bytes_or_str, optional_external_attr)"""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for item in entries:
            if len(item) == 2:
                name, data = item
                attr = None
            else:
                name, data, attr = item
            payload = data.encode("utf-8") if isinstance(data, str) else data
            zi = zipfile.ZipInfo(name)
            zi.compress_type = zipfile.ZIP_DEFLATED
            if attr is not None:
                zi.external_attr = attr
            zf.writestr(zi, payload)
    return buf.getvalue()


class ConnectorSolveTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        root = Path(cls.tmp.name)
        cls.assistant_dir = root / "assistant"
        cls.assistant_dir.mkdir(mode=0o700)
        (cls.assistant_dir / "browser.sha256").write_text(
            hashlib.sha256(SECRET.encode()).hexdigest(), encoding="ascii"
        )
        cls.tasks_root = root / "tasks"
        cls.tasks_root.mkdir()
        cls.task_dir = cls.tasks_root / TASK_ID
        (cls.task_dir / "inputs").mkdir(parents=True)
        cls.run_dir = cls.task_dir / "workspace" / "runs" / RUN_ID
        cls.model_dir = cls.run_dir / "model"
        cls.model_dir.mkdir(parents=True)
        (cls.run_dir / "ledger").mkdir(parents=True)
        (cls.run_dir / "ledger" / "evidence.json").write_text('{"components":[],"parameters":[]}', encoding="utf-8")
        (cls.task_dir / "workspace" / "fem-workspace.json").write_text(
            json.dumps({"active_run": RUN_ID}), encoding="utf-8"
        )
        cls.inp_path = cls.model_dir / "initial.inp"
        cls.inp_path.write_bytes(MINIMAL_INP)
        cls.inp_sha256 = hashlib.sha256(MINIMAL_INP).hexdigest()
        (cls.model_dir / "params.json").write_text(json.dumps({"_units": "in-lbf-s"}), encoding="utf-8")
        (cls.model_dir / "initial.build.json").write_text(json.dumps({"schema": "inpgen-build-v1"}), encoding="utf-8")

        # Secondary run with vNN.inp (no initial.inp)
        cls.run2_dir = cls.task_dir / "workspace" / "runs" / "run-002"
        (cls.run2_dir / "model").mkdir(parents=True)
        (cls.run2_dir / "model" / "v01.inp").write_bytes(MINIMAL_INP)
        (cls.run2_dir / "model" / "v02.inp").write_bytes(MINIMAL_INP + b"*comment\n")
        (cls.run2_dir / "model" / "variant_slide.inp").write_bytes(MINIMAL_INP + b"*variant\n")

        (cls.run2_dir / "work").mkdir()
        (cls.run2_dir / "work" / "model_sheet.json").write_text(json.dumps({"units": "m-kg-s (Pa)"}), encoding="utf-8")
        cls.run3_dir = cls.task_dir / "workspace" / "runs" / "run-003"
        (cls.run3_dir / "model").mkdir(parents=True)
        (cls.run3_dir / "model" / "initial.inp").write_bytes(MINIMAL_INP)
        cls.v02_sha256 = hashlib.sha256(MINIMAL_INP + b"*comment\n").hexdigest()

        # Fake plugin directory if real plugin isn't needed or override with real read-only plugin
        cls.plugin_path = str(PLUGIN_DIR) if PLUGIN_DIR.is_dir() else str(root / "fake_plugin")
        if not PLUGIN_DIR.is_dir():
            (root / "fake_plugin" / "tools").mkdir(parents=True)
            for tn in connector.FEM_SOLVE_TOOLS:
                (root / "fake_plugin" / "tools" / tn).write_text("# stub\n", encoding="utf-8")

        cls.patches = [
            patch.object(connector, "ASSISTANT", True),
            patch.object(connector, "ASSISTANT_DIR", cls.assistant_dir),
            patch.object(connector, "FEM_TASKS", cls.tasks_root),
            patch.object(connector, "fem_plugin", return_value=cls.plugin_path),
            patch.object(connector, "find_abaqus", return_value=None),
        ]
        for p in cls.patches:
            p.start()
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), connector.Handler)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        for p in cls.patches:
            p.stop()
        cls.tmp.cleanup()

    def call(self, method, path, body=None, auth=True, origin=ORIGIN, host="127.0.0.1:8789", content_type="application/zip"):
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=30)
        headers = {}
        if host is not None:
            headers["Host"] = host
        if origin is not None:
            headers["Origin"] = origin
        if auth is True:
            headers["Authorization"] = "Bearer " + SECRET
        if body is not None:
            headers["Content-Type"] = content_type
            headers["Content-Length"] = str(len(body))
        conn.request(method, path, body=body, headers=headers)
        resp = conn.getresponse()
        raw = resp.read()
        hdrs = dict(resp.getheaders())
        conn.close()
        return resp.status, hdrs, raw

    def test_01_auth_and_validation(self):
        self.assertEqual(self.call("GET", f"/fem/tasks/solve-package?task={TASK_ID}", auth=False)[0], 403)
        self.assertEqual(self.call("GET", f"/fem/tasks/solve-package?task={TASK_ID}", origin="https://evil.example")[0], 403)
        self.assertEqual(self.call("GET", "/fem/tasks/solve-package?task=bad-id")[0], 400)
        self.assertEqual(self.call("GET", f"/fem/tasks/results?task={TASK_ID}", auth=False)[0], 403)
        self.assertEqual(self.call("POST", f"/fem/tasks/results?task={TASK_ID}", body=b"abc", auth=False)[0], 403)
        self.assertEqual(self.call("OPTIONS", f"/fem/tasks/results?task={TASK_ID}", auth=False)[0], 204)
        self.assertEqual(self.call("OPTIONS", f"/fem/tasks/solve-package?task={TASK_ID}", auth=False)[0], 204)

    def test_02_solve_package_contents_and_manifest(self):
        status, hdrs, raw = self.call("GET", f"/fem/tasks/solve-package?task={TASK_ID}")
        self.assertEqual(status, 200)
        self.assertEqual(hdrs.get("Content-Type"), "application/zip")
        self.assertEqual(hdrs.get("X-Model-Sha256"), self.inp_sha256)
        self.assertEqual(hdrs.get("X-Model-File"), "initial.inp")
        self.assertEqual(hdrs.get("X-Run-Id"), RUN_ID)

        with zipfile.ZipFile(io.BytesIO(raw), "r") as zf:
            names = set(zf.namelist())
            for req in ("manifest.json", "run_solve.py", "RUN-SOLVE.bat", "README-zh.txt", "README-en.txt",
                        "model/initial.inp", "model/params.json", "model/initial.build.json",
                        "tools/abaqus_job.py", "tools/export_odb.py", "tools/model_check.py"):
                self.assertIn(req, names, f"missing {req}")
            manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
            self.assertEqual(manifest["task"], TASK_ID)
            self.assertEqual(manifest["run"], RUN_ID)
            self.assertEqual(manifest["model"], "initial.inp")
            self.assertEqual(manifest["model_sha256"], self.inp_sha256)
            self.assertEqual(manifest["units"], "in-lbf-s")
            self.assertAlmostEqual(manifest["gravity"], 386.089)
            bat = zf.read("RUN-SOLVE.bat")
            bat.decode("ascii")
            self.assertIn(b"\r\n", bat)
            self.assertNotIn(b"\n", bat.replace(b"\r\n", b""))

        # Check vNN.inp selection when initial.inp is absent
        status2, hdrs2, raw2 = self.call("GET", f"/fem/tasks/solve-package?task={TASK_ID}&run=run-002")
        self.assertEqual(status2, 200)
        self.assertEqual(hdrs2.get("X-Model-File"), "v02.inp")
        with zipfile.ZipFile(io.BytesIO(raw2)) as zf:  # metric run: g must not fall back to 386.089
            self.assertAlmostEqual(json.loads(zf.read("manifest.json"))["gravity"], 9.80665)

        # Without the plugin's solve tools the package could not run: refuse instead of exporting it
        with patch.object(connector, "fem_plugin", return_value=None):
            status4, _, _ = self.call("GET", f"/fem/tasks/solve-package?task={TASK_ID}")
        self.assertEqual(status4, 404)

        # No recorded unit system: refuse instead of guessing gravity
        status3, _, _ = self.call("GET", f"/fem/tasks/solve-package?task={TASK_ID}&run=run-003")
        self.assertEqual(status3, 400)

    def test_03_security_rejections_on_results_upload(self):
        manifest = json.dumps({"task": TASK_ID, "run": RUN_ID, "model": "initial.inp", "model_sha256": self.inp_sha256})
        bad_cases = [
            ("traversal", make_zip([("manifest.json", manifest), ("../evil.txt", "x")])),
            ("abs_path", make_zip([("manifest.json", manifest), ("/etc/passwd", "x")])),
            ("win_abs", make_zip([("manifest.json", manifest), ("C:\\Windows\\win.ini", "x")])),
            ("symlink", make_zip([("manifest.json", manifest), ("link.txt", "target", (stat.S_IFLNK | 0o777) << 16)])),
            ("nested_zip", make_zip([("manifest.json", manifest), ("nested.zip", b"PK\x03\x04")])),
            ("too_many_entries", make_zip([("manifest.json", manifest)] + [(f"f{i}.txt", "a") for i in range(2001)])),
        ]
        for label, payload in bad_cases:
            status, _, raw = self.call("POST", f"/fem/tasks/results?task={TASK_ID}&run={RUN_ID}", body=payload)
            self.assertIn(status, (400, 413), f"{label}: got {status} {raw}")

        # Zip bomb (high ratio > 100x and > 50MB uncompressed)
        bomb_buf = io.BytesIO()
        with zipfile.ZipFile(bomb_buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("manifest.json", manifest)
            zf.writestr("huge.txt", b"0" * (60 * 1024 * 1024))
        status, _, raw = self.call("POST", f"/fem/tasks/results?task={TASK_ID}&run={RUN_ID}", body=bomb_buf.getvalue())
        self.assertEqual(status, 413, raw)

    def test_04_binding_and_version_dedup(self):
        # Wrong task
        z_task = make_zip([("manifest.json", json.dumps({"task": OTHER_TASK_ID, "run": RUN_ID, "model_sha256": self.inp_sha256}))])
        st, _, raw = self.call("POST", f"/fem/tasks/results?task={TASK_ID}&run={RUN_ID}", body=z_task)
        self.assertEqual(st, 409)
        self.assertEqual(json.loads(raw)["code"], "task_mismatch")

        # Wrong run
        z_run = make_zip([("manifest.json", json.dumps({"task": TASK_ID, "run": "other-run", "model_sha256": self.inp_sha256}))])
        st, _, raw = self.call("POST", f"/fem/tasks/results?task={TASK_ID}&run={RUN_ID}", body=z_run)
        self.assertEqual(st, 409)
        self.assertEqual(json.loads(raw)["code"], "run_mismatch")

        # Wrong model sha256
        z_sha = make_zip([("manifest.json", json.dumps({"task": TASK_ID, "run": RUN_ID, "model_sha256": "0" * 64}))])
        st, _, raw = self.call("POST", f"/fem/tasks/results?task={TASK_ID}&run={RUN_ID}", body=z_sha)
        self.assertEqual(st, 409)
        self.assertEqual(json.loads(raw)["code"], "model_sha256_mismatch")

        # A later model file of the run is accepted when it is the one that was solved
        (self.model_dir / "v02.inp").write_bytes(MINIMAL_INP + b"*comment\n")
        z_v02 = make_zip([("manifest.json", json.dumps({"task": TASK_ID, "run": RUN_ID, "model": "v02.inp", "model_sha256": self.v02_sha256}))])
        st, _, raw = self.call("POST", f"/fem/tasks/results?task={TASK_ID}&run={RUN_ID}&label=index.json", body=z_v02)
        self.assertEqual(st, 200, raw)
        self.assertTrue(json.loads(raw)["record"]["modelMatches"])
        (self.model_dir / "v02.inp").write_bytes(MINIMAL_INP + b"*edited\n")
        st, _, raw = self.call("GET", f"/fem/tasks/results?task={TASK_ID}&run={RUN_ID}")
        self.assertFalse(json.loads(raw)["versions"][-1]["modelMatches"])
        (self.model_dir / "v02.inp").unlink()

        # A manifest without the model SHA-256 is never "bound"
        z_nosha = make_zip([("manifest.json", json.dumps({"task": TASK_ID, "run": RUN_ID}))])
        st, _, _ = self.call("POST", f"/fem/tasks/results?task={TASK_ID}&run={RUN_ID}", body=z_nosha)
        self.assertEqual(st, 409)

        # Missing manifest rejected by default
        z_no = make_zip([("results/modal/modal_frequencies.csv", "mode_number,frequency_hz\n1,1.5\n")])
        st, _, raw = self.call("POST", f"/fem/tasks/results?task={TASK_ID}&run={RUN_ID}", body=z_no)
        self.assertEqual(st, 409)
        self.assertEqual(json.loads(raw)["code"], "missing_manifest")

        # No manifest, but the input file Abaqus solved lies next to the modal results and is this run's model
        freq = ("results/modal/modal_frequencies.csv", "mode_number,frequency_hz\n1,1.5\n")
        for extra, code in ((("results/modal/job.inp", MINIMAL_INP + b"*other\n"), 409),   # another model
                            (("results/selfweight/job.inp", MINIMAL_INP), 409)):            # not the modal job
            st, _, raw = self.call("POST", f"/fem/tasks/results?task={TASK_ID}&run={RUN_ID}", body=make_zip([freq, extra]))
            self.assertEqual((st, json.loads(raw).get("code")), (code, "missing_manifest"))
        st, _, raw = self.call("POST", f"/fem/tasks/results?task={TASK_ID}&run={RUN_ID}&label=by-inp", body=make_zip([freq, ("results/modal/job.inp", MINIMAL_INP)]))
        self.assertEqual(st, 200, raw)
        rec_inp = json.loads(raw)["record"]
        self.assertEqual((rec_inp["bindingStatus"], rec_inp["boundBy"], rec_inp["modelMatches"]), ("bound", "solved_inp", True))

        # Missing manifest allowed with unbound=1
        st, _, raw = self.call("POST", f"/fem/tasks/results?task={TASK_ID}&run={RUN_ID}&label=offline-old&unbound=1", body=z_no)
        self.assertEqual(st, 200, raw)
        rec0 = json.loads(raw)["record"]
        self.assertEqual(rec0["bindingStatus"], "unbound")
        self.assertIsNone(rec0["modelMatches"])

        # Valid upload + dedup (does not overwrite)
        good_manifest = json.dumps({
            "schema": "smartbridge-results-v1",
            "task": TASK_ID,
            "run": RUN_ID,
            "model": "initial.inp",
            "model_sha256": self.inp_sha256,
            "source": "CAEN manual",
        })
        z_good = make_zip([
            ("manifest.json", good_manifest),
            ("results/modal/modal_frequencies.csv", "mode_number,frequency_hz\n1,2.345\n2,6.789\n"),
            ("results/selfweight/selfweight_check.json", json.dumps({"rf_z_over_weight": 0.9999})),
        ])
        st1, _, raw1 = self.call("POST", f"/fem/tasks/results?task={TASK_ID}&run={RUN_ID}&label=v1", body=z_good)
        self.assertEqual(st1, 200, raw1)
        r1 = json.loads(raw1)["record"]
        self.assertEqual(r1["version"], "v1")
        self.assertTrue(r1["modelMatches"])
        self.assertEqual(r1["modes"], 2)

        st2, _, raw2 = self.call("POST", f"/fem/tasks/results?task={TASK_ID}&run={RUN_ID}&label=v1", body=z_good)
        self.assertEqual(st2, 200, raw2)
        r2 = json.loads(raw2)["record"]
        self.assertEqual(r2["version"], "v1-2")

        # GET list, zip, and format=json
        stl, _, rawl = self.call("GET", f"/fem/tasks/results?task={TASK_ID}&run={RUN_ID}")
        self.assertEqual(stl, 200)
        listed = json.loads(rawl)
        self.assertFalse(listed["abaqusAvailable"])
        self.assertEqual(len(listed["versions"]), 5)

        stz, _, rawz = self.call("GET", f"/fem/tasks/results?task={TASK_ID}&run={RUN_ID}&version=v1")
        self.assertEqual(stz, 200)
        self.assertEqual(rawz, z_good)

        stj, _, rawj = self.call("GET", f"/fem/tasks/results?task={TASK_ID}&run={RUN_ID}&version=v1&format=json")
        self.assertEqual(stj, 200)
        sj = json.loads(rawj)
        self.assertEqual(len(sj["modes"]), 2)
        self.assertAlmostEqual(sj["selfWeight"]["rf_z_over_weight"], 0.9999)

    def test_05_fake_abaqus_end_to_end(self):
        # Download solve package from connector
        st, _, pkg_bytes = self.call("GET", f"/fem/tasks/solve-package?task={TASK_ID}&run={RUN_ID}")
        self.assertEqual(st, 200)

        with tempfile.TemporaryDirectory() as td:
            pkg_dir = Path(td) / "solve"
            pkg_dir.mkdir()
            with zipfile.ZipFile(io.BytesIO(pkg_bytes), "r") as zf:
                zf.extractall(pkg_dir)

            fake_abq = Path(td) / "fake_abaqus"
            fake_abq.write_text(FAKE_ABAQUS_PY, encoding="utf-8")
            fake_abq.chmod(0o755)

            proc = subprocess.run(
                [sys.executable, str(pkg_dir / "run_solve.py"), "--root", str(pkg_dir), "--abaqus", str(fake_abq), "--modes", "2", "--cpus", "1"],
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=60,
            )
            self.assertEqual(proc.returncode, 0, proc.stdout)

            zips = list(pkg_dir.glob("results-*.zip"))
            self.assertEqual(len(zips), 1, proc.stdout)
            res_bytes = zips[0].read_bytes()

            with zipfile.ZipFile(io.BytesIO(res_bytes), "r") as zf:
                names = set(zf.namelist())
                self.assertIn("manifest.json", names)
                self.assertIn("run.log", names)
                self.assertIn("results/run_summary.json", names)
                self.assertIn("results/modal/modal_participation.csv", names)
                self.assertFalse(any(n.lower().endswith(".odb") for n in names))
                self.assertFalse(any(n.lower().endswith(".pkl") for n in names))
                m = json.loads(zf.read("manifest.json").decode("utf-8"))
                self.assertEqual(m["task"], TASK_ID)
                self.assertEqual(m["run"], RUN_ID)
                self.assertEqual(m["model_sha256"], self.inp_sha256)

            # Upload produced zip back to connector
            stu, _, rawu = self.call("POST", f"/fem/tasks/results?task={TASK_ID}&run={RUN_ID}&label=stub-e2e", body=res_bytes)
            self.assertEqual(stu, 200, rawu)
            rec = json.loads(rawu)["record"]
            self.assertTrue(rec["modelMatches"])
            self.assertEqual(rec["modes"], 2)

    def test_06_metric_solve_and_unit_validation(self):
        solve_script = ROOT / "public" / "abaqus" / "solve-kit" / "run_solve.py"
        metric_inp = (
            "*HEADING\n"
            "Metric Test Bridge\n"
            "*NODE\n"
            "1, 0.0, 0.0, 0.0\n"
            "2, 10.0, 0.0, 0.0\n"
            "*ELEMENT, TYPE=B31, ELSET=EALL\n"
            "1, 1, 2\n"
            "*MATERIAL, NAME=STEEL\n"
            "*ELASTIC\n"
            "200000000000.0, 0.3\n"
            "*DENSITY\n"
            "7850.0\n"
            "*BEAM SECTION, ELSET=EALL, MATERIAL=STEEL, SECTION=RECT\n"
            "0.2, 0.2\n"
            "*BOUNDARY\n"
            "1, 1, 6\n"
            "2, 2, 3\n"
            "*STEP\n"
            "*FREQUENCY, EIGENSOLVER=LANCZOS\n"
            "2\n"
            "*END STEP\n"
        ).encode("utf-8")

        def run_with_manifest(manifest_obj, inp_bytes=metric_inp):
            with tempfile.TemporaryDirectory() as td:
                pkg = Path(td) / "pkg"
                (pkg / "model").mkdir(parents=True)
                (pkg / "tools").mkdir(parents=True)
                (pkg / "model" / "initial.inp").write_bytes(inp_bytes)
                if manifest_obj is not None:
                    (pkg / "manifest.json").write_text(json.dumps(manifest_obj), encoding="utf-8")
                fake_abq = Path(td) / "fake_abaqus"
                fake_abq.write_text(FAKE_ABAQUS_PY, encoding="utf-8")
                fake_abq.chmod(0o755)
                proc = subprocess.run(
                    [sys.executable, str(solve_script), "--root", str(pkg), "--abaqus", str(fake_abq), "--modes", "2", "--cpus", "1"],
                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=60,
                )
                zips = list(pkg.glob("results-*.zip"))
                sw = None
                manifest_out = None
                if zips:
                    with zipfile.ZipFile(zips[0], "r") as zf:
                        manifest_out = json.loads(zf.read("manifest.json").decode("utf-8"))
                        if "results/selfweight/selfweight_check.json" in zf.namelist():
                            sw = json.loads(zf.read("results/selfweight/selfweight_check.json").decode("utf-8"))
                return proc, manifest_out, sw

        # Missing manifest / missing units / unknown units / missing gravity / mismatched gravity must all fail loudly
        bad_manifests = [
            None,
            {"task": TASK_ID, "run": RUN_ID, "model": "initial.inp"},
            {"task": TASK_ID, "run": RUN_ID, "model": "initial.inp", "units": "furlong-stone-s", "gravity": 9.81},
            {"task": TASK_ID, "run": RUN_ID, "model": "initial.inp", "units": "m-kg-s (Pa)"},
            {"task": TASK_ID, "run": RUN_ID, "model": "initial.inp", "units": "m-kg-s (Pa)", "gravity": 386.089},
        ]
        for bm in bad_manifests:
            proc, _, _ = run_with_manifest(bm)
            self.assertNotEqual(proc.returncode, 0, f"Expected failure for manifest={bm}, got rc=0:\n{proc.stdout}")

        # Valid metric run with SI steel -> material_check pass + neutral fields present
        ok_proc, ok_m, ok_sw = run_with_manifest({
            "task": TASK_ID, "run": RUN_ID, "model": "initial.inp",
            "units": "m-kg-s (Pa)", "gravity": 9.80665, "up": "Z",
        })
        self.assertEqual(ok_m["units"], "m-kg-s (Pa)")
        self.assertAlmostEqual(ok_m["gravity"], 9.80665)
        self.assertEqual(ok_m["material_check_status"], "pass", ok_proc.stdout)

        # Mismatched material values (imperial steel declared as m-kg-s) -> material_check warn
        warn_proc, warn_m, _ = run_with_manifest({
            "task": TASK_ID, "run": RUN_ID, "model": "initial.inp",
            "units": "m-kg-s (Pa)", "gravity": 9.80665, "up": "Z",
        }, inp_bytes=MINIMAL_INP)
        self.assertEqual(warn_m["material_check_status"], "warn", warn_proc.stdout)


if __name__ == "__main__":
    unittest.main(verbosity=2)

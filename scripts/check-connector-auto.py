"""F48: solve calibration work on this computer's own Abaqus, driven by a stand-in Abaqus with known physics.

Uses the fixtures of check-connector-rounds.py (temporary tasks folder, ephemeral ports) and the real
solve-kit run_solve.py; only the `abaqus` command and the plugin's tools are stand-ins.
"""

import importlib.util
import json
import os
from pathlib import Path
import sys
import time
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("rounds_check", HERE / "check-connector-rounds.py")
rounds = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rounds)
connector, TASK_ID, RUN_ID = rounds.connector, rounds.TASK_ID, rounds.RUN_ID
E_PATH, K_PATH = "materials.C40.E", "springs[0]"

# V1 and V2 answer differently to E and to the spring, so one pair of values gives the measured 2.0 and 5.0 Hz
FAKE = '''#!%s
import json, re, sys, time
from pathlib import Path
args, cwd, ctl = sys.argv[1:], Path.cwd(), Path(%r)
mode = ctl.read_text() if ctl.is_file() else ""
if "information=version" in args:
    print("Abaqus stand-in"); sys.exit(0)
if args[0] == "python":
    out = Path(args[3])
    if out.name == "selfweight":
        (out / "static_summary.json").write_text(json.dumps({"reaction_sum": [0, 0, 1000 * 9.80665]})); sys.exit(0)
    t = Path(args[args.index("--inp") + 1]).read_text()
    E = float(re.search(r"\\*Elastic\\n([^,]+)", t).group(1)) / 3e10
    k = float(re.search(r"elset=S0\\n1\\n(\\S+)", t).group(1)) / 100
    f = {1: 2.3 * E ** .5 * k ** .1, 2: 5.4 * E ** .5 * k ** -.05, 3: 9.12345 * E ** .5}
    nodes, shapes = json.loads(%r)
    (out / "modal_frequencies.csv").write_text("mode_number,frequency_hz\\n" + "".join("%%d,%%.12g\\n" %% x for x in f.items()))
    (out / "modal_nodes.csv").write_text("instance_name,node_label,x,y,z\\n" + "".join("DECK,%%d,%%g,0,0\\n" %% tuple(n) for n in nodes))
    (out / "modal_shapes.csv").write_text("mode_number,instance_name,node_label,u1,u2,u3\\n" + "".join("%%d,DECK,%%d,0,0,%%g\\n" %% tuple(s) for s in shapes))
    sys.exit(0)
job = next(a[4:] for a in args if a.startswith("job="))
with (ctl.parent / "solves.txt").open("a") as fh: fh.write(job + "\\n")
if mode == "slow": time.sleep(1.5)
if mode in ("license", "error"):
    (cwd / (job + ".log")).write_text("Abaqus Error: License for standard could not be checked out.\\n" if mode == "license"
        else "Abaqus License Manager checked out the following licenses:\\n***ERROR: TOO MANY ATTEMPTS MADE FOR THIS INCREMENT\\n")
    sys.exit(1)
(cwd / (job + ".sta")).write_text("THE ANALYSIS HAS COMPLETED SUCCESSFULLY\\n"); (cwd / (job + ".odb")).write_bytes(b"x"); (cwd / (job + ".dat")).write_text("")
'''


@unittest.skipIf(os.name == "nt", "the stand-in Abaqus is a POSIX script")
class LocalAbaqusTest(rounds.ConnectorRoundsTest):
    def setUp(self):
        super().setUp()
        self.ctl = self.root / "mode.txt"
        nodes = json.dumps([[[n, x] for (_, n), (x, _, _) in rounds.NODES.items()],
                            [[m, n, v[2]] for m, s in rounds.DEFAULT_SHAPES.items() for (_, n), v in s.items()]])
        abaqus = self.root / "abaqus"
        abaqus.write_text(FAKE % (sys.executable, str(self.ctl), nodes), encoding="utf-8")
        abaqus.chmod(0o755)
        (self.tools_dir / "abaqus_job.py").write_text("import sys; sys.exit(1)\n")
        (self.tools_dir / "model_check.py").write_text("import shutil\ndef selfweight_input(a, b, g, up='Z'): shutil.copy(a, b)\n")
        (self.tools_dir / "model_review.py").write_text(
            "class Model:\n    def __init__(self, p): self.emass, self.pm_node, self.nodes, self.etype, self.undefined = {1: 1000.0}, {}, {}, {}, []\n")
        self.find = patch.object(connector, "find_abaqus", return_value=str(abaqus))
        self.find.start()
        self.patches.append(self.find)

    def _auto(self, code=200, **body):
        st, raw, _ = self._req("POST", "/fem/tasks/calibration/auto", {"task": TASK_ID, "run": RUN_ID, **body})
        self.assertEqual(st, code, raw.decode())
        return json.loads(raw)

    def _wait(self):
        for _ in range(600):
            st, raw, _ = self._req("GET", f"/fem/tasks/calibration/auto?task={TASK_ID}&run={RUN_ID}")
            self.assertEqual(st, 200)
            state = json.loads(raw)["state"]
            if state["status"] not in ("running", "stopping") and not connector._fem_auto_live(TASK_ID, RUN_ID):
                return state
            time.sleep(0.1)
        self.fail("the local run did not end")

    def _status(self):
        return json.loads(self._req("GET", f"/fem/tasks/calibration/rounds?task={TASK_ID}&run={RUN_ID}")[1])

    def _solves(self):
        p = self.root / "solves.txt"
        return [x for x in p.read_text().split() if x != "selfweight"] if p.is_file() else []

    def _ready(self, tol=1.0, rounds_max=5):
        self._signoff_stopa()
        self._upload_measured()
        self._freeze_plan(freq_tol=tol)
        self._register(E_PATH, 2e10, 4e10)
        self._register(K_PATH, 50, 150)
        st, raw, _ = self._req("POST", "/fem/tasks/calibration/budget", {
            "task": TASK_ID, "run": RUN_ID, "max_rounds": 10, "max_solves": 10, "max_no_improve": 3, "reason": "test"})
        self.assertEqual(st, 200, raw.decode())
        self._grant(rounds_max)

    def _grant(self, rounds_max):
        st, raw, _ = self._req("POST", "/fem/tasks/calibration/authorization", {
            "task": TASK_ID, "run": RUN_ID, "action": "grant", "max_rounds": rounds_max, "max_solves": 10, "reason": "test",
            "expires_at": "2099-01-01T00:00:00Z",
            "allowed_params": [{"path": E_PATH, "lower": 2e10, "upper": 4e10}, {"path": K_PATH, "lower": 50, "upper": 150}]})
        self.assertEqual(st, 200, raw.decode())

    def test_loop_reaches_the_measurement_without_seeing_the_holdout(self):
        self._ready()
        self._auto(action="start")
        self._auto(code=409, action="start")  # one local run at a time
        state = self._wait()
        self.assertEqual((state["status"], state["code"]), ("done", "met"), state)
        st = self._status()
        self.assertEqual(len(self._solves()), 1 + len(st["rounds"]))  # the baseline, then one solve per round
        self.assertLessEqual(len(st["rounds"]), 5)
        self.assertEqual({r["approved_by"] for r in st["rounds"]}, {"multi_round_auth"})
        self.assertEqual(st["bestFeasibleId"], st["rounds"][-1]["round_id"])
        for r in st["rounds"]:
            for ch in r["changes"]:
                self.assertTrue(ch["lower"] <= ch["new"] <= ch["upper"])
        kept = json.dumps([state, st], ensure_ascii=False)
        self.assertNotIn(str(rounds.HOLDOUT_SECRET_HZ), kept)
        self.assertNotIn("H1 ", " ".join(r["expected_effect"] for r in st["rounds"]))

    def test_authorisation_limit_and_missing_authorisation(self):
        self._ready(rounds_max=1)
        self._auto(action="start")
        state = self._wait()
        self.assertEqual((state["status"], state["code"]), ("stopped", "auth_ended"), state)
        self.assertEqual(len(self._status()["rounds"]), 1)
        self._auto(action="start")
        self.assertEqual(self._wait()["code"], "auth_ended")
        self.assertEqual(len(self._solves()), 2)

    def test_license_failure_keeps_the_round_and_solver_error_counts(self):
        self._ready()
        self._upload_and_eval_baseline()
        self.ctl.write_text("license")
        self._auto(action="start")
        state = self._wait()
        self.assertEqual((state["status"], state["code"]), ("failed", "license_failed"), state)
        st = self._status()
        self.assertEqual((len(st["rounds"]), st["solveCount"]), (1, 0))
        self.ctl.write_text("error")
        self._auto(action="start")
        state = self._wait()
        self.assertEqual(state["code"], "solve_failed", state)
        self.assertTrue(any("TOO MANY ATTEMPTS" in e for e in state["errors"]))
        st = self._status()
        self.assertEqual((len(st["rounds"]), st["solveCount"], st["stopCondition"]["code"]), (1, 1, "solve_failed"))

    def test_stop_ends_after_the_current_solve(self):
        self._ready()
        self.ctl.write_text("slow")
        self._auto(action="start")
        time.sleep(0.5)
        self._auto(action="stop")
        state = self._wait()
        self.assertEqual((state["status"], state["code"]), ("stopped", "manual_stop"), state)
        self.assertEqual(len(self._solves()), 1)
        self.assertTrue(self._status()["baselineEvaluated"])

    def test_single_solves_and_refusals(self):
        self._ready()
        self._upload_and_eval_baseline()
        self._req("POST", "/fem/tasks/calibration/authorization", {"task": TASK_ID, "run": RUN_ID, "action": "revoke"})
        pid = json.loads(self._propose([{"path": E_PATH, "new": 2.6e10}])[1])["proposal"]["proposal_id"]
        self._auto(code=404, action="solve", kind="round", id="R001")  # not approved yet
        rid = json.loads(self._approve(pid)[1])["roundId"]
        self._auto(action="solve", kind="round", id=rid)
        self.assertEqual(self._wait()["code"], "solved")
        self.assertEqual(self._status()["rounds"][0]["solve_status"], "solved")
        self._auto(code=409, action="solve", kind="round", id=rid)
        self._auto(code=400, action="solve", kind="round", id="../x")
        with patch.object(connector, "find_abaqus", return_value=None):
            self.assertEqual(self._auto(code=409, action="start")["code"], "no_abaqus")

    def test_batch_and_response_surface_samples(self):
        self._ready()
        self._upload_and_eval_baseline()
        base = {"kind": "model", "id": "initial.inp", "model_sha256": self.initial_sha}
        st, raw, _ = self._req("POST", "/fem/tasks/calibration/batches", {"task": TASK_ID, "run": RUN_ID, "base": base, "params": [E_PATH]})
        self.assertEqual(st, 200, raw.decode())
        items = [("batch", "batches", "batch_id", json.loads(raw)["batch"])]
        real = Path.home() / "Downloads/python/Engineer-AI-DigitalTwinning/tools"
        python = Path.home() / ".local/share/fem-venv/bin/python"
        if (real / "rsm.py").is_file() and python.is_file():  # the design comes from the plugin's own tool
            for tool in real.glob("*.py"):
                if tool.name not in ("abaqus_job.py", "model_check.py", "model_review.py"):
                    (self.tools_dir / tool.name).write_bytes(tool.read_bytes())
            with patch.object(connector, "python_for_fem", return_value=str(python)):
                st, raw, _ = self._req("POST", "/fem/tasks/calibration/rsm", {"task": TASK_ID, "run": RUN_ID, "params": [E_PATH], "n_fit": 4, "seed": 1})
            self.assertEqual(st, 200, raw.decode())
            items.append(("rsm", "rsm", "rsm_id", json.loads(raw)["rsm"]))
        for kind, route, key, rec in items:
            st, raw, _ = self._req("POST", f"/fem/tasks/calibration/{route}/decision", {
                "task": TASK_ID, "run": RUN_ID, key: rec[key], "action": "approve", "reason": "test", "requestId": kind})
            self.assertEqual(st, 200, raw.decode())
            before = len(self._solves())
            self._auto(action="solve", kind=kind, id=rec[key])
            self.assertEqual(self._wait()["code"], "solved")
            self.assertEqual(len(self._solves()) - before, len(rec["samples"]))
            got = json.loads(self._req("GET", f"/fem/tasks/calibration/{route}?task={TASK_ID}&run={RUN_ID}")[1])
            done = next(r for r in got.get("batches") or got["runs"] if r[key] == rec[key])
            self.assertEqual({s["solve_status"] for s in done["samples"]}, {"ok"}, kind)
        if len(items) < 2:
            return
        rsm_id = items[1][3]["rsm_id"]
        with patch.object(connector, "python_for_fem", return_value=str(python)):
            st, raw, _ = self._req("POST", "/fem/tasks/calibration/rsm/fit", {"task": TASK_ID, "run": RUN_ID, "rsm_id": rsm_id, "requestId": "fit"})
        self.assertEqual(st, 200, raw.decode())
        cand = json.loads(raw)["rsm"]["candidates"][0]["candidate_id"]
        self._auto(code=400, action="solve", kind="candidate", id=rsm_id)
        self._auto(action="solve", kind="candidate", id=f"{rsm_id}:{cand}")
        state = self._wait()
        self.assertEqual(state["code"], "solved", state)
        got = json.loads(self._req("GET", f"/fem/tasks/calibration/rsm?task={TASK_ID}&run={RUN_ID}")[1])
        self.assertTrue(got["runs"][-1]["candidates"][0]["real_solved"])

    def test_model_and_component_change(self):
        self._auto(action="solve", kind="model")
        self.assertEqual(self._wait()["code"], "solved")
        found = json.loads(self._req("GET", f"/fem/tasks/results?task={TASK_ID}&run={RUN_ID}")[1])["versions"]
        self.assertEqual([(v["modelMatches"], v["source"], v["rfZOverWeight"]) for v in found], [(True, "Abaqus on this computer", 1.0)])
        # an applied component change, as the change panel writes it
        cid, folder = "CHG-20261230T000000-abcdef12", connector._fem_comp_changes_dir(self.run_dir, create=True)
        (folder / cid).mkdir()
        text = (self.model_dir / "initial.inp").read_text().replace("1., 1.", "1.05, 1.")
        (folder / cid / "initial.inp").write_text(text)
        (folder / cid / "params.json").write_text((self.model_dir / "params.json").read_text())
        sha = connector.fem_sha256_file(folder / cid / "initial.inp")
        (folder / cid / "change.json").write_text(json.dumps({"change_id": cid, "model_file": "initial.inp", "model_sha256": sha}))
        (folder / "decisions.jsonl").write_text(json.dumps({"changeId": cid, "decision": "apply", "status": "applied", "newModelSha256": sha}) + "\n")
        self._auto(action="solve", kind="change", id=cid)
        state = self._wait()
        self.assertEqual(state["code"], "solved", state)
        found = json.loads(self._req("GET", f"/fem/tasks/results?task={TASK_ID}&run={RUN_ID}")[1])["versions"]
        self.assertEqual((found[-1]["modelSha256"], found[-1]["bindingStatus"]), (sha, "bound"))

    def test_interrupted_run_is_reported(self):
        self._ready()
        folder = connector._fem_auto_dir(self.run_dir, create=True)
        (folder / "state.json").write_text(json.dumps({"status": "running", "log": []}))
        self.assertEqual(self._wait()["status"], "interrupted")

    def test_step_rules(self):
        step = connector._fem_auto_step
        d, _ = step([([0.5, 0.2], {"V1": 3.0})], 0, 0)
        self.assertEqual(sum(1 for v in d if v), 1)  # one new parameter per round
        d, pred = step([([0.5], {"V1": 3.0}), ([0.6], {"V1": 5.0})], 0, 0)
        self.assertAlmostEqual(d[0], -0.15, places=2)
        self.assertLess(abs(pred["V1"]), 0.1)
        self.assertAlmostEqual(step([([0.5], {"V1": 30.0}), ([0.6], {"V1": 32.0})], 0, 1)[0][0], -0.2)  # smaller after no improvement
        self.assertAlmostEqual(step([([0.1], {"V1": 30.0}), ([0.2], {"V1": 32.0})], 0, 0)[0][0], -0.1)  # stays in range
        self.assertIsNone(step([([0.0], {"V1": 3.0}), ([0.1], {"V1": 5.0})], 0, 0))  # nothing better inside the range


# The inherited tests already run in check-connector-rounds.py
for name in [n for n in dir(rounds.ConnectorRoundsTest) if n.startswith("test_")]:
    setattr(LocalAbaqusTest, name, None)

if __name__ == "__main__":
    unittest.main()

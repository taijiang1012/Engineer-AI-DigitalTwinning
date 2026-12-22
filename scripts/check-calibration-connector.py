"""End-to-end contract test with simulated Abaqus output. No external requests
unless P1_LIVE_CODEX=1 is explicitly set to test the advisor on synthetic data."""
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
from http.server import ThreadingHTTPServer
from unittest.mock import patch
from types import SimpleNamespace as Obj

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "public" / "abaqus"))
import smartbridge_connector as c
sys.path.insert(0, str(ROOT / "scripts" / "local-assistant"))
from solver import SolverHandler


def mock_abaqus(launcher, work, args, timeout, stage):
    if stage == "solve":
        assert args == ["job=probe", "input=probe.inp", "interactive"]
        assert not (work / "probe.sta").exists()
        (work / "probe.sta").write_text("THE ANALYSIS HAS COMPLETED SUCCESSFULLY\n")
    elif stage == "extract":
        # Run the real ODB extractor with an in-memory synthetic ODB interface.
        k = c.bridge_deck((work / "probe.inp").read_text())["TEST"]
        frames = []
        for twist in (False, True):
            for order in range(1, 5):
                freq = math.sqrt(k * (4*math.sin(order*math.pi/10)**2 + (.36 if twist else 0)))/(2*math.pi)
                vals = [Obj(nodeLabel=j+1, instance=Obj(name="BRIDGE"), data=(0, 0,
                        math.sin((1+j//2)*order*math.pi/5) * (-1 if twist and j % 2 else 1))) for j in range(8)]
                frames.append(Obj(mode=len(frames)+1, frequency=freq, fieldOutputs={"U":Obj(values=vals)}))
        odb = Obj(steps={"Modes":Obj(frames=frames)}, rootAssembly=Obj(instances={"BRIDGE":None}), close=lambda:None)
        def local(name, *args):
            return open(work / name, *args)
        with patch.dict(sys.modules, {"odbAccess": Obj(openOdb=lambda *a, **k:odb)}):
            exec(c.BRIDGE_EXTRACT, {"open":local})
    elif stage == "save":
        (work / "SmartBridge.cae").write_text("TEST STUB")
    else:
        raise AssertionError(stage)


class LocalRequest(c.Handler):
    def allowed_origin(self):
        # Ephemeral port in a non-browser test only.
        return self.headers["Host"] == "127.0.0.1:" + str(self.server.server_port)

    def log_message(self, *args):
        pass


class SolverRequest(SolverHandler, LocalRequest):
    def do_GET(self):
        with patch.object(c, "agent_status", return_value="missing"):
            super().do_GET()


with tempfile.TemporaryDirectory(prefix="bridge-fixture-") as tmp:
    root = Path(tmp)
    inp = root / "synthetic.inp"
    inp.write_text("*Material, name=TEST\n*Elastic\n1000, 0.3\n*Step, name=Modes\n*Frequency\n8,\n*End step\n")
    (root / "sensor_mapping.json").write_text(json.dumps({"mapping": [
        {"name":("W" if i%2 else "E")+str(1+i//2)+"V","dof":"U3","node_label":i+1} for i in range(8)]}))
    c.CAL_SELECTED, c.OUTPUT_DIR, c.ASSISTANT, c.ASSISTANT_DIR = inp, root / "jobs", True, root
    c.find_abaqus = lambda: "mock"
    c.agent_status = lambda name: "ready"
    c.invoke = mock_abaqus
    c.run_claude = lambda *a, **kw: {"choice":0,"reason":"Test signed residuals","watch":"Test MAC"}
    split = os.environ.get("P1_SPLIT") == "1"
    with ThreadingHTTPServer(("127.0.0.1",0),LocalRequest) as server, ThreadingHTTPServer(
            ("127.0.0.1",0), SolverRequest) as solver:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        if split:
            threading.Thread(target=solver.serve_forever,daemon=True).start()
        try:
            subprocess.run(["node","--import","tsx","scripts/calibration-http.ts"],cwd=ROOT,
                env=dict(os.environ,P1_LOCAL_PORT=str(solver.server_port if split else server.server_port),
                         P1_AGENT_PORT=str(server.server_port),P1_TEST_KEY=c.TOKEN),check=True,timeout=450)
            assert len(list(c.OUTPUT_DIR.glob("*/probe.inp"))) == len(c.JOBS)
            assert inp.read_text().count("1000, 0.3")==1
        finally:
            server.shutdown()
            if split:
                solver.shutdown()


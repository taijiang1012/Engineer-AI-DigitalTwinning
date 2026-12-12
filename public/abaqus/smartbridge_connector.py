"""Local connector for beam and bridge modal analysis in Abaqus."""

import argparse
import platform
import hashlib
import hmac
import math
import os
import re
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from http.client import HTTPConnection, HTTPException
import json
from pathlib import Path
import secrets
import shutil
import subprocess
import tempfile
import threading
import time
import uuid
import zipfile

ORIGIN = "https://smartbridge-michigan-lab.thankfulolive16.chatgpt.site"
ADDRESS = ("127.0.0.1", 8789)
TOKEN = secrets.token_urlsafe(24)
SOLVING = threading.Lock()
FEM_HOST_PORT = None
FEM_REVIEW_LOCK = threading.Lock()


def fem_request(path, body=None):
    # These paths are chosen by the connector. The browser cannot supply a URL or filesystem path.
    connection = HTTPConnection("127.0.0.1", FEM_HOST_PORT, timeout=4)
    try:
        connection.request("GET" if body is None else "POST", path,
                           body=None if body is None else json.dumps(body).encode("utf-8"),
                           headers={"Content-Type": "application/json"})
        response = connection.getresponse()
        if response.status == 404 and path == "/api/state":
            return None
        data = response.read(8_388_609)
        if len(data) > 8_388_608:
            raise ValueError("FEM response exceeds the size limit.")
        result = json.loads(data)
        if not isinstance(result, dict):
            raise ValueError("Invalid FEM response.")
        if response.status != 200:
            raise ValueError(result.get("error") or "FEM host rejected the request.")
        return result
    finally:
        connection.close()


def fem_snapshot():
    state = fem_request("/api/state")
    if not state:
        return {"runId": None, "steps": [], "questions": []}
    run = state.get("run_id")
    if not isinstance(run, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", run):
        raise ValueError("Invalid FEM run ID.")
    progress = fem_request("/api/progress")
    host = fem_request("/api/host")
    latest = fem_request("/api/state") or {}
    if any(state.get(key) != latest.get(key) for key in ("run_id", "stage", "state")):
        raise ValueError("The FEM run is changing. Refresh its progress.")
    if progress.get("error"):
        raise ValueError("The FEM host could not read the progress checklist.")
    steps = []
    for step in progress.get("steps", []):
        item = {key: step[key] for key in ("id", "status", "running", "read", "unread", "conflicts", "materials",
                                           "missing", "estimated", "fail", "warn", "blocking", "n", "questions") if key in step}
        for key in ("files", "jobs", "folders"):
            if key in step:
                item[key] = [str(value.get("name") if isinstance(value, dict) else value)[:240] for value in step[key][:12]]
        steps.append(item)
    questions = []
    at_review = state.get("state") == "waiting" and state.get("stage") in (1, 2)
    if at_review:
        ledger = fem_request("/runs/" + run + "/ledger/evidence.json")
        for question in ledger.get("questions", []):
            qid = question.get("id")
            if question.get("status") != "asked" or not isinstance(qid, str) or not re.fullmatch(r"Q[0-9]+", qid):
                continue
            questions.append({"id": qid, "text": str(question.get("text") or qid)[:4000],
                              "why": str(question.get("why") or "")[:2000],
                              "options": [{"label": str(option["label"]), "text": str(option["text"])}
                                          for option in question.get("options", [])
                                          if option.get("label") and option.get("text")]})
    return {"runId": run, "stage": state.get("stage"), "state": state.get("state"), "busy": bool(host.get("busy")),
            "steps": steps, "questions": questions, "atReview": at_review}


def fem_review(body):
    with FEM_REVIEW_LOCK:
        snapshot = fem_snapshot()
        if not snapshot.get("atReview") or snapshot["busy"] or body.get("runId") != snapshot["runId"]:
            raise ValueError("This FEM review is no longer waiting for an answer.")
        answers = body.get("answers")
        questions = {q["id"]: q for q in snapshot["questions"]}
        if not isinstance(answers, dict) or answers.keys() != questions.keys():
            raise ValueError("Answer all open questions from the current review.")
        payloads = []
        for qid, question in questions.items():
            answer = answers[qid]
            if not isinstance(answer, dict):
                raise ValueError("Invalid review answer.")
            choice, note = answer.get("choice", ""), answer.get("text", "")
            if (not isinstance(choice, str) or not isinstance(note, str) or len(note) > 2000 or
                (choice and choice not in {option["label"] for option in question["options"]}) or
                not (choice or note.strip())):
                raise ValueError("Choose an offered option or enter a response.")
            payloads.append({"run": snapshot["runId"], "question": qid, "choice": choice, "text": note.strip()})
        for payload in payloads:
            result = fem_request("/api/answer", payload)
            if not result.get("ok"):
                raise ValueError(result.get("error") or "The FEM host could not record the answer.")
        return fem_request("/api/submit", {"run": snapshot["runId"]})
DECK = """*Heading
SmartBridge connector frequency test
*Node
1, 0, 0, 0
2, 1, 0, 0
*Element, type=T3D2, elset=BAR
1, 1, 2
*Solid Section, elset=BAR, material=TEST
1.
*Material, name=TEST
*Elastic
1000., 0.3
*Density
1.
*Boundary
1, 1, 3
2, 2, 3
*Step
*Frequency, eigensolver=Lanczos
1,
*End Step
"""
EXTRACT = """import json
from odbAccess import openOdb
odb = openOdb('probe.odb', readOnly=True)
try:
    step = list(odb.steps.values())[-1]
    frequencies = [frame.frequency for frame in step.frames
                   if getattr(frame, 'mode', 0) > 0 and frame.frequency > 0]
    with open('frequencies.json', 'w') as output:
        json.dump(frequencies, output)
finally:
    odb.close()
"""


def find_abaqus():
    installed = Path(r"C:\SIMULIA\Commands\abaqus.bat")
    return str(installed) if installed.is_file() else shutil.which("abaqus")


def build_demo_model(params, path, progress=lambda _: None):
    bounds = {
        "span": (0.1, 1000), "width": (0.001, 100), "depth": (0.001, 100),
        "elasticModulus": (1e6, 1e12), "density": (1, 30000),
        "poisson": (0, 0.499),
    }
    if not isinstance(params, dict) or params.keys() != bounds.keys():
        raise ValueError("请填写全部六个建模参数。")
    for name, (low, high) in bounds.items():
        value = params[name]
        if type(value) not in (int, float) or not low <= value <= high:
            raise ValueError(f"参数超出允许范围：{name}")
    progress("material")
    material = ["*Material, name=BEAM", "*Elastic", f"{params['elasticModulus']}, {params['poisson']}",
                "*Density", str(params["density"])]
    progress("mesh")
    elements = 24
    lines = ["*Heading", "Engineer-AI-DigitalTwinning rectangular beam", "*Node"]
    for i in range(elements + 1):
        lines.append(f"{i + 1}, {params['span'] * i / elements:.15g}, 0., 0.")
    lines.append("*Element, type=B31, elset=GIRDER")
    for i in range(1, elements + 1):
        lines.append(f"{i}, {i}, {i + 1}")
    lines.extend(material)
    lines.extend(["*Beam Section, elset=GIRDER, material=BEAM, section=RECT",
                  f"{params['width']}, {params['depth']}", "0., 1., 0."])
    progress("constraints")
    lines.extend(["*Boundary", "1, 1, 4", f"{elements + 1}, 2, 3",
                  "*Step, name=Modal, perturbation", "*Frequency, eigensolver=Lanczos", "6,",
                  "*Output, field, variable=PRESELECT", "*End Step"])
    path.write_text("\n".join(lines) + "\n", encoding="ascii")



BRIDGE_EXTRACT = """import json
import math
from odbAccess import openOdb
odb = openOdb('probe.odb', readOnly=True)
try:
    config = json.load(open('sensors.json'))
    step = odb.steps[config['step']] if config.get('step') else list(odb.steps.values())[-1]
    out = []
    for frame in step.frames:
        if getattr(frame, 'mode', 0) <= 0 or frame.frequency <= 0:
            continue
        values = {}
        peak = 0.
        for v in frame.fieldOutputs['U'].values:
            try:
                data = tuple(float(x) for x in v.data)
            except Exception:
                data = tuple(float(x) for x in v.dataDouble)
            values[(v.instance.name, v.nodeLabel)] = data
            peak = max(peak, math.sqrt(sum(x*x for x in data)))
        vector = []
        for sensor in config['mapping']:
            instance = sensor.get('instance')
            if not instance and len(odb.rootAssembly.instances) == 1:
                instance = list(odb.rootAssembly.instances.keys())[0]
            if not instance:
                raise ValueError('Explicit instance is required for a multi-instance model')
            vector.append(values[(instance, sensor['node_label'])][int(sensor['dof'][1])-1])
        if not peak:
            continue
        edges = config.get('deck_pairs', [])
        symmetry = None
        if edges:
            same, opposite = 0., 0.
            for a, b in edges:
                first, second = vector[a], vector[b]
                same += (first + second)**2
                opposite += (first - second)**2
            if same + opposite:
                symmetry = same / (same + opposite)
        out.append({'mode': int(frame.mode), 'frequencyHz': float(frame.frequency), 'values': vector,
                    'sensorParticipation': math.sqrt(sum(u*u for u in vector)/len(vector))/peak,
                    'deckSymmetry': symmetry})
    with open('modes.json', 'w') as output:
        json.dump({'sensorNames': [s['name'] for s in config['mapping']], 'modes': out}, output, allow_nan=False)
finally:
    odb.close()
"""

CAE_EXPORT = """from abaqus import mdb
mdb.ModelFromInputFile(name='SmartBridge', inputFileName='probe.inp')
mdb.saveAs(pathName='SmartBridge.cae')
"""

MATERIAL = re.compile(r'(?im)^\*material\s*,\s*name\s*=\s*([^,\r\n]+)[^\r\n]*$')
ELASTIC = re.compile(r'(?im)^(\*elastic[ \t]*(?:,\s*type\s*=\s*isotropic)?[ \t]*\n[ \t]*)([0-9.eE+\-]+)(?=[ \t]*,)')
PILOT_MODULI = {"drawing": 18_800_000, "description": 29_000_000}  # psi
PILOT_ARTIFACTS = {"inp": "probe.inp", "cae": "SmartBridge.cae"}


def pilot_sources(archive_path, deck):
    expected_deck = "32652d497b9e76468de88ae9450087fd71c78bac3a18e4fac54ffddc9cda481e"
    if hashlib.sha256(deck.encode("ascii")).hexdigest() != expected_deck:
        raise ValueError("The Smart Bridge pilot requires its reviewed baseline_scan.inp.")
    with zipfile.ZipFile(archive_path) as archive:
        sources = {}
        for key, name, limit in (("drawing", "Bridge Structurals.pdf", 10_485_760),
                                 ("description", "description.txt", 65_536)):
            entry = archive.getinfo(name)
            if not 0 < entry.file_size <= limit:
                raise ValueError("Invalid pilot source size: " + name)
            sources[key] = hashlib.sha256(archive.read(entry)).hexdigest()
        return sources


def pilot_decision(request, reviewed_sources):
    if reviewed_sources is None or not isinstance(request, dict) or request.get("sources") != reviewed_sources:
        raise ValueError("Choose the original drawing and description from the configured Smart Bridge case.")
    source = request.get("modulusSource")
    if not isinstance(source, str) or source not in PILOT_MODULI:
        raise ValueError("Confirm which source sets the cable and hanger modulus.")
    return {"sources": reviewed_sources, "modulusSource": source, "youngModulusPsi": PILOT_MODULI[source]}


def pilot_artifacts(work):
    return [key for key, filename in PILOT_ARTIFACTS.items()
            if (work / filename).is_file() and (work / filename).stat().st_size > 0]


def bridge_deck(text, changes=None):
    """Only replace scalar isotropic Young's moduli, preserving all other deck cards."""
    keyword = re.search(r"(?im)^\*step\b", text)
    end_of_model = keyword.start() if keyword else len(text)
    hits = list(MATERIAL.finditer(text, 0, end_of_model))
    moduli = {}
    for index, hit in enumerate(hits):
        end = hits[index + 1].start() if index + 1 < len(hits) else end_of_model
        block = text[hit.end():end]
        elastic = ELASTIC.search(block)
        if elastic:
            name = hit[1].strip()
            if name in moduli:
                raise ValueError("Duplicate material in the input deck.")
            value = float(elastic[2])
            if math.isfinite(value) and value > 0:
                moduli[name] = (value, hit.end() + elastic.start(2), hit.end() + elastic.end(2))
    if changes is None:
        return {name: fields[0] for name, fields in moduli.items()}
    edits = []
    for name, value in changes.items():
        if name not in moduli or type(value) not in (int, float) or not 0 < value <= 1e15:
            raise ValueError("Invalid Young's modulus for " + name)
        original, start, end = moduli[name]
        if value != original:
            edits.append((start, end, format(value, ".12g")))
    for start, end, value in sorted(edits, reverse=True):
        text = text[:start] + value + text[end:]
    return text


def sensor_map(path):
    config = json.loads(path.read_text(encoding="utf-8-sig"))
    sensors = config["mapping"]
    if not isinstance(sensors, list) or not 2 <= len(sensors) <= 500:
        raise ValueError("Provide at least two and at most 500 mapped sensor DOFs.")
    names = [sensor["name"] for sensor in sensors]
    if len(names) != len(set(names)) or any(not isinstance(name, str) or not name.strip() for name in names):
        raise ValueError("Sensor names must be unique and nonempty.")
    for sensor in sensors:
        if sensor["dof"] not in ("U1", "U2", "U3") or type(sensor["node_label"]) is not int or sensor["node_label"] < 1:
            raise ValueError("Each sensor needs a positive node label and a U1, U2, or U3 DOF.")
    if "deck_pairs" not in config:
        names_to_index = {name: i for i, name in enumerate(names)}
        config["deck_pairs"] = [[i, names_to_index["W" + name[1:]]] for i, name in enumerate(names)
                                if re.fullmatch(r"E[0-9]+V", name) and "W" + name[1:] in names_to_index]
    if any(len(pair) != 2 or any(type(i) is not int or not 0 <= i < len(sensors) for i in pair)
           for pair in config["deck_pairs"]):
        raise ValueError("Deck pairs must refer to two sensor indices.")
    return config


def invoke(launcher, work, args, timeout, stage):
    command = (["cmd.exe", "/d", "/c", launcher, *args]
               if os.name == "nt" and launcher.lower().endswith((".bat", ".cmd"))
               else [launcher, *args])
    result = subprocess.run(command, cwd=work, capture_output=True, text=True, errors="replace", timeout=timeout)
    (work / (stage + ".log")).write_text(result.stdout + "\n" + result.stderr, encoding="utf-8")
    if result.returncode:
        lines = (result.stdout + "\n" + result.stderr).strip().splitlines()
        raise RuntimeError("Abaqus " + stage + " failed.\n" + "\n".join(lines[-12:]))


def run_analysis(launcher, work, params=None, bridge=False, progress=lambda _: None, source_deck=None):
    progress("model")
    if bridge:
        text = source_deck if source_deck is not None else BRIDGE_INPUT.read_text(encoding="ascii")
        if re.search(r'(?im)^\*(?:include|restart|import)\b', text):
            raise ValueError("The bridge deck must be self-contained.")
        (work / "probe.inp").write_text(bridge_deck(text, params), encoding="ascii")
        (work / "sensors.json").write_text(json.dumps(SENSORS, ensure_ascii=True), encoding="ascii")
        extract = BRIDGE_EXTRACT
    elif params is None:
        (work / "probe.inp").write_text(DECK, encoding="ascii")
        extract = EXTRACT
    else:
        build_demo_model(params, work / "probe.inp", progress)
        extract = EXTRACT
    (work / "extract.py").write_text(extract, encoding="ascii")
    progress("solve")
    invoke(launcher, work, ["job=probe", "input=probe.inp", "interactive"], JOB_TIMEOUT if bridge else 120, "solve")
    if bridge:
        if source_deck is not None and not analysis_completed(work):
            raise RuntimeError("Abaqus did not report that the pilot analysis completed successfully.")
        return export_bridge(launcher, work, progress)
    progress("extract")
    invoke(launcher, work, ["python", "extract.py"], 120, "extract")
    frequencies = json.loads((work / "frequencies.json").read_text())
    if not frequencies or any(not math.isfinite(value) or value <= 0 for value in frequencies):
        raise RuntimeError("Abaqus returned no positive modal frequencies.")
    return {"frequencies": frequencies, **({"inputDeck": (work / "probe.inp").read_text()} if params is not None else {})}


def export_bridge(launcher, work, progress=lambda _: None):
    progress("extract")
    (work / "extract.py").write_text(BRIDGE_EXTRACT, encoding="ascii")
    invoke(launcher, work, ["python", "extract.py"], 180, "extract")
    result = json.loads((work / "modes.json").read_text())
    if not result["modes"]:
        raise RuntimeError("Abaqus returned no modes with sensor displacement output.")
    progress("save")
    (work / "save_cae.py").write_text(CAE_EXPORT, encoding="ascii")
    try:
        invoke(launcher, work, ["cae", "noGUI=save_cae.py"], 300, "save")
    except (OSError, RuntimeError, subprocess.TimeoutExpired):
        result["caeWarning"] = True
    if not (work / "SmartBridge.cae").is_file():
        result["caeWarning"] = True
    return result


def analysis_completed(work):
    status = work / "probe.sta"
    return (status.is_file() and not (work / "probe.lck").exists()
            and "THE ANALYSIS HAS COMPLETED SUCCESSFULLY" in status.read_text(errors="replace").upper())


def archived_job(job_id):
    work = OUTPUT_DIR / job_id
    snapshot = work / "beam-job.json"
    if snapshot.is_file():
        try:
            job = json.loads(snapshot.read_text(encoding="utf-8"))
            if job["id"] == job_id and job["status"] == "completed":
                return job
        except (OSError, ValueError, KeyError, TypeError):
            pass
    if not (work / "modes.json").is_file() or not analysis_completed(work):
        return None
    try:
        result = json.loads((work / "modes.json").read_text(encoding="utf-8"))
        if not result.get("modes"):
            return None
        record = work / "review.json"
        if record.is_file():
            result["decision"] = json.loads(record.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    result["folder"] = str(work)
    if (result.get("decision") or {}).get("pilot"):
        artifacts = work / "pilot-artifacts.json"
        try:
            recorded = json.loads(artifacts.read_text(encoding="ascii"))
        except (OSError, ValueError):
            recorded = []
        result["artifacts"] = [key for key in pilot_artifacts(work) if isinstance(recorded, list) and key in recorded]
    if not (work / "SmartBridge.cae").is_file():
        result["caeWarning"] = True
    milestones = ["queued", "model", "solve", "extract", "complete"]
    if (work / "save.log").is_file():
        milestones.insert(-1, "save")
    return {"id": job_id, "status": "completed", "stage": "complete", "events": milestones, "result": result}


def recover_job(work):
    if not all((work / filename).is_file() for filename in ("probe.inp", "probe.odb", "probe.sta", "sensors.json")):
        raise ValueError("The job directory is missing its deck, ODB, status, or sensor map.")
    if not analysis_completed(work):
        raise ValueError("The Abaqus job must finish successfully before recovery.")
    launcher = find_abaqus()
    if not launcher:
        raise ValueError("Abaqus was not found.")
    result = export_bridge(launcher, work)
    print("Extracted %d modes across %d sensor DOFs." % (len(result["modes"]), len(result["sensorNames"])))
    if result.get("caeWarning"):
        print("CAE export could not be verified. See save.log.")
    else:
        print("Saved SmartBridge.cae.")


def solve(launcher, params=None):
    with tempfile.TemporaryDirectory(prefix="smartbridge-probe-") as folder:
        return run_analysis(launcher, Path(folder), params)


def run_job(job_id, launcher, config):
    def progress(stage):
        with JOBS_LOCK:
            job = JOBS[job_id]
            job["stage"] = stage
            job["events"].append(stage)

    try:
        work = OUTPUT_DIR / job_id
        work.mkdir(parents=True, exist_ok=False)
        if "decision" in config:
            (work / "review.json").write_text(json.dumps(config["decision"], ensure_ascii=False, indent=2), encoding="utf-8")
        bridge = config["kind"] == "bridge"
        result = run_analysis(launcher, work, config["parameters"], bridge=bridge, progress=progress,
                              source_deck=BRIDGE_PILOT_DECK if config["decision"].get("pilot") else None)
        result["folder"] = str(work)
        if config["decision"].get("pilot"):
            result["decision"] = config["decision"]
            result["artifacts"] = [key for key in pilot_artifacts(work) if key != "cae" or not result.get("caeWarning")]
            (work / "pilot-artifacts.json").write_text(json.dumps(result["artifacts"]), encoding="ascii")
        if not bridge:
            result["decision"] = config["decision"]
            snapshot = {**JOBS[job_id], "stage": "complete", "status": "completed",
                        "events": [*JOBS[job_id]["events"], "complete"], "result": result}
            pending = work / "beam-job.tmp"
            pending.write_text(json.dumps(snapshot, ensure_ascii=True), encoding="utf-8")
            pending.replace(work / "beam-job.json")
        with JOBS_LOCK:
            JOBS[job_id].update(status="completed", stage="complete", result=result)
            JOBS[job_id]["events"].append("complete")
    except (OSError, RuntimeError, ValueError, KeyError, subprocess.TimeoutExpired) as exc:
        with JOBS_LOCK:
            JOBS[job_id].update(status="failed", error=str(exc))
    finally:
        SOLVING.release()


ASSISTANT = False
PAIR_LOCK = threading.Lock()
LOGIN_LOCK = threading.Lock()
LOGIN_PROCESSES = {}
ASSISTANT_DIR = Path(os.environ.get("LOCALAPPDATA") or Path.home() / ".local" / "share") / "Engineer-AI-DigitalTwinning"


def paired_digest():
    try:
        return (ASSISTANT_DIR / "browser.sha256").read_text(encoding="ascii").strip()
    except OSError:
        return ""


def confirm_pair():
    message = "Allow Engineer-AI-DigitalTwinning to use this computer for modeling and agent sign-in? This replaces the previously paired browser."
    if os.name == "nt":
        import ctypes
        return ctypes.windll.user32.MessageBoxW(None, message, "Pair modeling workspace", 0x40024) == 6
    if sys.platform == "darwin":
        dialog = 'display dialog "' + message + '" buttons {"Cancel", "Allow"} default button "Cancel" with title "Pair modeling workspace"'
        return subprocess.run(["/usr/bin/osascript", "-e", dialog], capture_output=True, timeout=90).returncode == 0
    return False


def agent_program(name):
    found = shutil.which(name)
    if found:
        return found
    home = Path.home()
    suffix = ".exe" if os.name == "nt" else ""
    candidates = [home / ".local/bin" / (name + suffix), Path("/opt/homebrew/bin") / name,
                  Path("/usr/local/bin") / name]
    if name == "codex" and sys.platform == "darwin":
        candidates.append(Path("/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"))
    if os.name == "nt":
        candidates.append(Path(os.environ.get("APPDATA", "")) / "npm" / (name + ".cmd"))
    return next((str(p) for p in candidates if p.is_file()), None)


def agent_status(name):
    program = agent_program(name)
    if not program:
        return "missing"
    with LOGIN_LOCK:
        proc = LOGIN_PROCESSES.get(name)
        if proc and proc.poll() is None:
            return "pending"
        failed = proc is not None and proc.returncode != 0
    args = ["login", "status"] if name == "codex" else ["auth", "status"]
    try:
        check = subprocess.run([program, *args], capture_output=True, text=True, errors="replace", timeout=8,
                               cwd=ASSISTANT_DIR, stdin=subprocess.DEVNULL)
        if name == "codex":
            if check.returncode == 0:
                return "ready" if "chatgpt" in (check.stdout + check.stderr).lower() else "other"
        else:
            data = json.loads(check.stdout)
            if check.returncode == 0 and data.get("loggedIn"):
                return "ready" if data.get("authMethod") in ("claude.ai", "oauth_token", "oauth") else "other"
        return "failed" if failed else "signedOut"
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return "unknown"


def start_agent_login(name):
    program = agent_program(name)
    if not program:
        return False
    args = ["login"] if name == "codex" else ["auth", "login"]
    with LOGIN_LOCK:
        current = LOGIN_PROCESSES.get(name)
        if current is None or current.poll() is not None:
            LOGIN_PROCESSES[name] = subprocess.Popen([program, *args], cwd=ASSISTANT_DIR,
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return True


# Build of this connector. The setup page compares it with the build it expects and asks
# the user to re-run the installer when the running connector is older.
BUILD = "2026.12.3"
FEATURES = ["selftest", "claude-turn", "fem"]
AGENT_LOCKS = {"claude": threading.Lock(), "codex": threading.Lock()}
MAX_TURN_BYTES = 16 * 1024 * 1024
SELFTEST_TIMEOUT = 150
TURN_TIMEOUT = 300
# The website chooses the prompt, so the local agent gets no tools, no MCP servers and no
# customizations: it can only read what it is sent and answer in the requested JSON shape.
CLAUDE_FLAGS = ["-p", "--safe-mode", "--tools", "", "--strict-mcp-config", "--no-session-persistence", "--model", "sonnet"]


def agent_command(name):
    """Command prefix for an agent CLI, without going through cmd.exe quoting on Windows."""
    program = agent_program(name)
    if not program:
        return None
    if os.name == "nt" and program.lower().endswith((".cmd", ".bat")):
        modules = Path(program).parent / "node_modules"
        if name == "claude":
            native = modules / "@anthropic-ai" / "claude-code" / "bin" / "claude.exe"
            return [str(native)] if native.is_file() else None
        script = modules / "@openai" / "codex" / "bin" / "codex.js"
        node = shutil.which("node")
        return [node, str(script)] if node and script.is_file() else None
    return [program]


def agent_version(command):
    try:
        out = subprocess.run([*command, "--version"], capture_output=True, text=True, errors="replace", timeout=15,
                             stdin=subprocess.DEVNULL)
        return (out.stdout or out.stderr).strip().splitlines()[0][:80] if (out.stdout or out.stderr).strip() else ""
    except (OSError, subprocess.TimeoutExpired):
        return ""


def claude_result(stdout):
    """Pick the final result record from Claude Code's json or stream-json output."""
    records = []
    try:
        records = [json.loads(stdout)]
    except ValueError:
        for line in stdout.splitlines():
            try:
                records.append(json.loads(line))
            except ValueError:
                continue
    final = next((r for r in reversed(records) if isinstance(r, dict) and r.get("type") == "result"), None)
    if final is None:
        raise RuntimeError("Claude Code returned no result.")
    if final.get("is_error") or final.get("subtype") != "success":
        raise RuntimeError("Claude Code: " + str(final.get("result") or final.get("subtype") or "error")[:400])
    structured = final.get("structured_output")
    if not isinstance(structured, dict):
        raise RuntimeError("Claude Code did not return the requested JSON.")
    return structured


def run_claude(system, schema, text=None, content=None, timeout=TURN_TIMEOUT):
    command = agent_command("claude")
    if not command:
        raise FileNotFoundError("claude")
    with tempfile.TemporaryDirectory(prefix="smartbridge-agent-") as folder:
        system_file = Path(folder) / "system.txt"
        system_file.write_text(system, encoding="utf-8")
        args = [*command, *CLAUDE_FLAGS, "--system-prompt-file", str(system_file), "--json-schema", json.dumps(schema)]
        if content is None:
            args += ["--output-format", "json"]
            stdin = text
        else:
            args += ["--input-format", "stream-json", "--output-format", "stream-json", "--verbose"]
            stdin = json.dumps({"type": "user", "message": {"role": "user", "content": content}}) + "\n"
        result = subprocess.run(args, input=stdin, capture_output=True, text=True, encoding="utf-8", errors="replace",
                                timeout=timeout, cwd=folder)
    try:
        return claude_result(result.stdout)
    except RuntimeError:
        if result.returncode and result.stderr.strip():
            raise RuntimeError("Claude Code: " + result.stderr.strip().splitlines()[-1][:400])
        raise


def agent_selftest(name):
    """Send a one-line question with a random token and check that the answer carries it back."""
    command = agent_command(name)
    if not command:
        raise FileNotFoundError(name)
    token = "SB-" + secrets.token_hex(4)
    started = time.monotonic()
    if name == "claude":
        answer = run_claude("You are a connectivity check. Do exactly what the user asks.",
                            {"type": "object", "properties": {"token": {"type": "string"}}, "required": ["token"]},
                            text="Put this token in the token field: " + token, timeout=SELFTEST_TIMEOUT).get("token", "")
    else:
        with tempfile.TemporaryDirectory(prefix="smartbridge-agent-") as folder:
            last = Path(folder) / "last.txt"
            result = subprocess.run([*command, "exec", "--skip-git-repo-check", "--ephemeral", "--sandbox", "read-only",
                                     "--color", "never", "-o", str(last), "Reply with exactly this token and nothing else: " + token],
                                    capture_output=True, text=True, errors="replace", timeout=SELFTEST_TIMEOUT,
                                    cwd=folder, stdin=subprocess.DEVNULL)
            answer = last.read_text(encoding="utf-8", errors="replace") if last.is_file() else ""
            if not answer and result.returncode:
                lines = (result.stderr or result.stdout).strip().splitlines()
                raise RuntimeError("Codex: " + (lines[-1][:400] if lines else "exit " + str(result.returncode)))
    ok = token in answer
    return {"agent": name, "ok": ok, "seconds": round(time.monotonic() - started, 1), "version": agent_version(command),
            **({} if ok else {"detail": "The answer did not contain the test token."})}


def turn_content(body):
    """Validate a co-build step sent by the page: text blocks and at most one PDF document."""
    if not isinstance(body, dict) or not isinstance(body.get("system"), str) or len(body["system"]) > 40000:
        raise ValueError("Invalid system prompt.")
    if not isinstance(body.get("schema"), dict):
        raise ValueError("Invalid schema.")
    content = body.get("content")
    if not isinstance(content, list) or not 1 <= len(content) <= 20:
        raise ValueError("Invalid content.")
    documents = 0
    for block in content:
        if not isinstance(block, dict):
            raise ValueError("Invalid content.")
        if block.get("type") == "text" and isinstance(block.get("text"), str) and len(block["text"]) <= 400000 and len(block) == 2:
            continue
        source = block.get("source")
        if (block.get("type") == "document" and isinstance(source, dict) and source.get("type") == "base64"
                and source.get("media_type") == "application/pdf" and isinstance(source.get("data"), str)
                and re.fullmatch(r"JVBERi0[A-Za-z0-9+/]*={0,2}", source["data"]) and set(block) <= {"type", "source"}):
            documents += 1
            continue
        raise ValueError("Only text and one PDF document are accepted.")
    if documents > 1:
        raise ValueError("Only one PDF document is accepted.")
    return body["system"], body["schema"], content


# The fem plugin (Engineer-AI-DigitalTwinning002): Claude Code builds, solves and calibrates Abaqus models in a task
# folder while the engineer works on the plugin's own dashboard (tools/host.py). The connector finds the plugin, keeps
# the task folders under one root and starts a dashboard per task; the website shows that dashboard in a frame.
FEM_TASKS = Path.home() / "SmartBridge-FEM"
FEM_HOSTS = {}
FEM_LOCK = threading.Lock()
TASK_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,39}")


def fem_plugin_version(folder):
    """Version of the fem plugin in this folder, or "" when it is not one."""
    try:
        folder = Path(folder)
        manifest = json.loads((folder / ".claude-plugin" / "plugin.json").read_text(encoding="utf-8"))
        if manifest.get("name") == "fem" and (folder / "tools" / "host.py").is_file():
            return str(manifest.get("version") or "?")
    except (OSError, ValueError, TypeError):
        pass
    return ""


def fem_plugin():
    try:
        saved = json.loads((ASSISTANT_DIR / "fem.json").read_text(encoding="utf-8")).get("plugin")
    except (OSError, ValueError, AttributeError):
        saved = None
    candidates = [saved, os.environ.get("FEM_PLUGIN"), Path.home() / "fem-copilot", "D:/fem-copilot", "C:/fem-copilot",
                  Path.home() / "Engineer-AI-DigitalTwinning002"]
    plugins = Path.home() / ".claude" / "plugins"
    if plugins.is_dir():
        candidates += sorted(p.parent.parent for p in plugins.glob("*/*/*/.claude-plugin/plugin.json"))
        candidates += sorted(p.parent.parent for p in plugins.glob("*/*/.claude-plugin/plugin.json"))
    for folder in candidates:
        if folder and fem_plugin_version(folder):
            return str(Path(folder).resolve())
    return None


def python_for_fem():
    """A console Python (not pythonw) so the dashboard and its Claude Code session can run without windows popping up."""
    exe = Path(sys.executable)
    if exe.name.lower() == "pythonw.exe" and (exe.parent / "python.exe").is_file():
        return str(exe.parent / "python.exe")
    return sys.executable


def fem_env():
    plugin = fem_plugin()
    python = python_for_fem()
    try:
        fitz = subprocess.run([python, "-c", "import fitz"], capture_output=True, timeout=30, stdin=subprocess.DEVNULL).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        fitz = False
    bash = shutil.which("bash") is not None or (os.name == "nt" and Path(r"C:\Program Files\Git\bin\bash.exe").is_file())
    return {"plugin": plugin, "version": fem_plugin_version(plugin) if plugin else "", "python": python, "pymupdf": fitz,
            "bash": bash, "claude": agent_status("claude"), "abaqus": bool(find_abaqus()), "tasksRoot": str(FEM_TASKS)}


def fem_host_alive(port):
    try:
        conn = HTTPConnection("127.0.0.1", port, timeout=2)
        conn.request("GET", "/api/host", headers={"Host": "127.0.0.1:%d" % port})
        ok = conn.getresponse().status == 200
        conn.close()
        return ok
    except (OSError, HTTPException):
        return False


def fem_tasks():
    tasks = []
    if FEM_TASKS.is_dir():
        for folder in sorted(FEM_TASKS.iterdir()):
            if folder.is_dir() and TASK_NAME.fullmatch(folder.name) and (folder / "inputs").is_dir():
                with FEM_LOCK:
                    host = FEM_HOSTS.get(folder.name)
                running = host is not None and host["proc"].poll() is None
                tasks.append({"name": folder.name, "started": (folder / "workspace" / "fem-workspace.json").is_file(),
                              "port": host["port"] if running else None,
                              "inputs": sum(1 for f in (folder / "inputs").rglob("*") if f.is_file())})
    return tasks


def free_port():
    import socket
    for port in range(8700, 8800):
        with socket.socket() as s:
            try:
                s.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    raise RuntimeError("No free port between 8700 and 8799.")


def fem_open(name):
    """Create the task folder if needed and make sure its dashboard is running; returns where it is."""
    if not isinstance(name, str) or not TASK_NAME.fullmatch(name):
        raise ValueError("Task names use letters, digits, - and _ (up to 40).")
    plugin = fem_plugin()
    if not plugin:
        raise FileNotFoundError("fem plugin")
    task = FEM_TASKS / name
    (task / "inputs").mkdir(parents=True, exist_ok=True)
    with FEM_LOCK:
        host = FEM_HOSTS.get(name)
        if host and host["proc"].poll() is None and fem_host_alive(host["port"]):
            return {"name": name, "port": host["port"]}
        port = free_port()
        python = python_for_fem()
        env = dict(os.environ, FEM_NO_OPEN="1", FEM_PYTHON=python, PYTHONUTF8="1", PYTHONIOENCODING="utf-8")
        claude = agent_command("claude")
        if claude and len(claude) == 1:
            env["FEM_CLAUDE"] = claude[0]  # the same Claude Code that passed the setup test
        log = open(task / "dashboard.log", "ab")
        proc = subprocess.Popen([python, str(Path(plugin) / "tools" / "host.py"), "--task", str(task), "--port", str(port)],
                                cwd=str(task), env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                                creationflags=0x08000000 if os.name == "nt" else 0)
        log.close()
        FEM_HOSTS[name] = {"proc": proc, "port": port}
    for _ in range(80):
        if fem_host_alive(port):
            return {"name": name, "port": port}
        if proc.poll() is not None:
            break
        time.sleep(0.25)
    tail = (task / "dashboard.log").read_text(encoding="utf-8", errors="replace").strip().splitlines()[-3:]
    raise RuntimeError("The fem dashboard did not start. " + " ".join(tail))


def fem_stop(name):
    with FEM_LOCK:
        host = FEM_HOSTS.pop(name, None)
    if host and host["proc"].poll() is None:
        host["proc"].terminate()
        try:
            host["proc"].wait(timeout=10)
        except subprocess.TimeoutExpired:
            host["proc"].kill()
    return {"name": name, "stopped": bool(host)}


def confirm_plugin(path):
    message = "Use the fem plugin in " + str(path)[:200] + " for modeling from Engineer-AI-DigitalTwinning?"
    if os.name == "nt":
        import ctypes
        return ctypes.windll.user32.MessageBoxW(None, message, "fem plugin", 0x40024) == 6
    if sys.platform == "darwin":
        dialog = 'display dialog "' + message.replace('"', "'") + '" buttons {"Cancel", "Allow"} default button "Cancel" with title "fem plugin"'
        return subprocess.run(["/usr/bin/osascript", "-e", dialog], capture_output=True, timeout=90).returncode == 0
    return False


def fem_set_plugin(path):
    """The engineer points to the plugin folder; it is used only after they confirm on this computer."""
    if not isinstance(path, str) or not path.strip() or len(path) > 400:
        raise ValueError("Give the folder of the fem plugin.")
    folder = Path(path.strip()).expanduser()
    if not fem_plugin_version(folder):
        raise ValueError("This folder is not the fem plugin (no .claude-plugin/plugin.json named fem with tools/host.py).")
    if not confirm_plugin(folder.resolve()):
        raise PermissionError("Not confirmed on this computer.")
    pending = ASSISTANT_DIR / "fem.pending"
    pending.write_text(json.dumps({"plugin": str(folder.resolve())}), encoding="utf-8")
    pending.replace(ASSISTANT_DIR / "fem.json")
    return {"plugin": str(folder.resolve()), "version": fem_plugin_version(folder)}


class Handler(BaseHTTPRequestHandler):
    def reply(self, code, body=None, artifact=None):
        self.send_response(code)
        self.send_header("Cache-Control", "no-store")
        if self.headers.get("Origin") == ORIGIN:
            self.send_header("Access-Control-Allow-Origin", ORIGIN)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            if self.headers.get("Access-Control-Request-Private-Network") == "true":
                self.send_header("Access-Control-Allow-Private-Network", "true")
        if artifact is not None:
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(os.fstat(artifact.fileno()).st_size))
        elif body is not None:
            payload = json.dumps(body, ensure_ascii=False).encode("utf-8")
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        if artifact is not None:
            shutil.copyfileobj(artifact, self.wfile)
        elif body is not None:
            self.wfile.write(payload)

    def allowed_origin(self):
        return (self.headers.get("Host") == "127.0.0.1:8789"
                and self.headers.get("Origin") == ORIGIN)

    def authorized(self):
        supplied = self.headers.get("Authorization", "").encode("utf-8")
        pairing = paired_digest() if ASSISTANT and supplied.startswith(b"Bearer ") else ""
        if self.allowed_origin() and (hmac.compare_digest(supplied, ("Bearer " + TOKEN).encode())
                or (pairing and hmac.compare_digest(hashlib.sha256(supplied[7:]).hexdigest(), pairing))):
            return True
        self.reply(403, {"error": "连接码无效，请复制连接器窗口中的当前连接码。"})
        return False

    def do_OPTIONS(self):
        endpoint = self.path in ("/assistant/pair", "/assistant/tools", "/assistant/info", "/assistant/codex/login", "/assistant/claude/login",
                                 "/assistant/codex/selftest", "/assistant/claude/selftest", "/assistant/claude/turn",
                                 "/fem/env", "/fem/tasks", "/fem/plugin", "/fem/tasks/open", "/fem/tasks/stop", "/status", "/test", "/demo", "/jobs", "/measurements", "/fem/progress", "/fem/review") or re.fullmatch(r"/jobs/[a-f0-9]{32}(?:/artifacts/(?:inp|cae))?", self.path)
        self.reply(204 if self.allowed_origin() and endpoint else 403)

    def do_GET(self):
        if ASSISTANT and self.path == "/assistant/version" and self.allowed_origin():
            # Kept byte-for-byte for older installers, which compare this exact response.
            return self.reply(200, {"version": 1})
        if ASSISTANT and self.path == "/assistant/info" and self.allowed_origin():
            return self.reply(200, {"version": 1, "build": BUILD, "features": FEATURES})
        if self.authorized():
            if ASSISTANT and self.path == "/assistant/tools":
                self.reply(200, {"machine": platform.node(), "python": platform.python_version(),
                                 "abaqus": bool(find_abaqus()), "codex": agent_status("codex"), "claude": agent_status("claude"),
                                 "build": BUILD})
            elif ASSISTANT and self.path == "/fem/env":
                self.reply(200, fem_env())
            elif ASSISTANT and self.path == "/fem/tasks":
                self.reply(200, {"tasks": fem_tasks(), "root": str(FEM_TASKS)})
            elif self.path == "/status":
                self.reply(200, {"abaqusAvailable": bool(find_abaqus()), "demoAvailable": True,
                                 "jobProtocol": 1, "bridge": BRIDGE_META, "measurementsAvailable": MEASUREMENTS is not None,
                                 "pilotSources": BRIDGE_PILOT_SOURCES, "femProgress": FEM_HOST_PORT is not None})
            elif self.path == "/fem/progress" and FEM_HOST_PORT is not None:
                try:
                    snapshot = fem_snapshot()
                except (OSError, ValueError, HTTPException, KeyError, TypeError):
                    self.reply(503, {"error": "The local FEM progress source is temporarily unavailable."})
                else:
                    self.reply(200, snapshot)
            elif self.path == "/measurements" and MEASUREMENTS is not None:
                self.reply(200, MEASUREMENTS)
            elif re.fullmatch(r"/jobs/[a-f0-9]{32}", self.path):
                job_id = self.path.rsplit("/", 1)[1]
                with JOBS_LOCK:
                    job = JOBS.get(job_id)
                    response = json.loads(json.dumps(job)) if job else None
                if response is None or response["status"] == "failed":
                    response = archived_job(job_id) or response
                if response is None:
                    self.reply(404, {"error": "Job not found."})
                else:
                    self.reply(200, response)
            elif match := re.fullmatch(r"/jobs/([a-f0-9]{32})/artifacts/(inp|cae)", self.path):
                job_id, kind = match.groups()
                archived = archived_job(job_id)
                if archived and kind in archived["result"].get("artifacts", []):
                    path = OUTPUT_DIR / job_id / PILOT_ARTIFACTS[kind]
                    if path.resolve().is_relative_to(OUTPUT_DIR.resolve()):
                        try:
                            artifact = path.open("rb")
                        except OSError:
                            pass
                        else:
                            with artifact:
                                self.reply(200, artifact=artifact)
                            return
                self.reply(404, {"error": "Model artifact is unavailable."})
            else:
                self.reply(404)

    def do_POST(self):
        if ASSISTANT and self.path == "/assistant/pair":
            supplied = self.headers.get("Authorization", "")
            if not self.allowed_origin() or not re.fullmatch(r"Bearer [a-f0-9]{64}", supplied):
                return self.reply(403)
            if not PAIR_LOCK.acquire(blocking=False):
                return self.reply(409)
            try:
                if not confirm_pair():
                    return self.reply(403)
                digest = hashlib.sha256(supplied[7:].encode()).hexdigest()
                tmp = ASSISTANT_DIR / "browser.pending"
                tmp.write_text(digest, encoding="ascii")
                tmp.replace(ASSISTANT_DIR / "browser.sha256")
                return self.reply(200, {"paired": True})
            except (OSError, subprocess.TimeoutExpired):
                return self.reply(503)
            finally:
                PAIR_LOCK.release()
        if not self.authorized():
            return
        if ASSISTANT and self.path in ("/assistant/codex/login", "/assistant/claude/login"):
            try:
                started = start_agent_login(self.path.split("/")[2])
                return self.reply(200 if started else 404, {"started": started})
            except OSError:
                return self.reply(503)
        if ASSISTANT and (match := re.fullmatch(r"/assistant/(claude|codex)/selftest", self.path)):
            return self.agent_route(match.group(1), lambda: agent_selftest(match.group(1)), SELFTEST_TIMEOUT)
        if ASSISTANT and self.path in ("/fem/plugin", "/fem/tasks/open", "/fem/tasks/stop"):
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if self.headers.get("Transfer-Encoding") or not 0 < size <= 4096:
                    raise ValueError("Invalid request.")
                body = json.loads(self.rfile.read(size))
                if not isinstance(body, dict):
                    raise ValueError("Invalid request.")
                if self.path == "/fem/plugin":
                    return self.reply(200, fem_set_plugin(body.get("path")))
                if self.path == "/fem/tasks/open":
                    return self.reply(200, fem_open(body.get("name")))
                return self.reply(200, fem_stop(body.get("name")))
            except FileNotFoundError:
                return self.reply(404, {"error": "The fem plugin was not found on this computer."})
            except PermissionError as exc:
                return self.reply(403, {"error": str(exc)})
            except ValueError as exc:
                return self.reply(400, {"error": str(exc)})
            except (OSError, RuntimeError, subprocess.TimeoutExpired) as exc:
                return self.reply(502, {"error": str(exc)})
        if ASSISTANT and self.path == "/assistant/claude/turn":
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if self.headers.get("Transfer-Encoding") or not 0 < size <= MAX_TURN_BYTES:
                    raise ValueError("Request too large.")
                system, schema, content = turn_content(json.loads(self.rfile.read(size)))
            except ValueError as exc:
                return self.reply(400, {"error": str(exc)})
            return self.agent_route("claude", lambda: {"result": run_claude(system, schema, content=content)}, TURN_TIMEOUT)
        if self.path == "/fem/review" and FEM_HOST_PORT is not None:
            self.submit_fem_review()
            return
        if self.path not in ("/test", "/demo", "/jobs"):
            self.reply(404)
            return
        if self.path == "/jobs":
            self.start_job()
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if self.headers.get("Transfer-Encoding") or not 0 <= size <= 4096:
                raise ValueError()
            if self.path == "/test" and size:
                raise ValueError()
            params = None
            if self.path == "/demo":
                params = json.loads(self.rfile.read(size))
                if not isinstance(params, dict):
                    raise ValueError()
        except ValueError:
            self.reply(400, {"error": "请求格式无效。"})
            return
        launcher = find_abaqus()
        if not launcher:
            self.reply(503, {"error": "连接器找不到 Abaqus。"})
            return
        if not SOLVING.acquire(blocking=False):
            self.reply(409, {"error": "已有测试正在求解。"})
            return
        try:
            result = solve(launcher, params)
        except subprocess.TimeoutExpired:
            self.reply(504, {"error": "Abaqus 测试超时。请查看本机许可证和求解状态。"})
        except ValueError as exc:
            self.reply(400, {"error": str(exc)})
        except (OSError, RuntimeError) as exc:
            self.reply(502, {"error": str(exc)})
        else:
            self.reply(200, result)
        finally:
            SOLVING.release()


    def agent_route(self, name, work, timeout):
        lock = AGENT_LOCKS[name]
        if not lock.acquire(blocking=False):
            return self.reply(409, {"error": name + " is busy with another request."})
        try:
            return self.reply(200, work())
        except FileNotFoundError:
            return self.reply(404, {"error": name + " CLI was not found on this computer."})
        except subprocess.TimeoutExpired:
            return self.reply(504, {"error": name + " did not answer within " + str(timeout) + " s."})
        except (OSError, RuntimeError) as exc:
            return self.reply(502, {"error": str(exc)})
        finally:
            lock.release()

    def submit_fem_review(self):
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if self.headers.get("Transfer-Encoding") or not 0 < size <= 65_536:
                raise ValueError("Invalid review request size.")
            body = json.loads(self.rfile.read(size))
            if not isinstance(body, dict):
                raise ValueError("Invalid review request.")
            result = fem_review(body)
            self.reply(200 if result.get("ok") else 409, result)
        except (OSError, ValueError, HTTPException, KeyError, TypeError) as exc:
            self.reply(409, {"error": str(exc)})

    def start_job(self):
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if self.headers.get("Transfer-Encoding") or not 0 < size <= 65536:
                raise ValueError()
            config = json.loads(self.rfile.read(size))
            kind = config["kind"]
            decision = config.get("decision")
            if kind not in ("demo", "bridge") or not isinstance(config["parameters"], dict):
                raise ValueError()
            if not isinstance(decision, dict) or decision.get("inputConfirmed") is not True:
                self.reply(400, {"error": "Confirm the model inputs before submitting."})
                return
            if kind == "demo":
                decision.update(kind=kind, parameters=config["parameters"])
            if "pilot" in decision:
                if kind != "bridge":
                    raise ValueError()
                try:
                    reviewed = pilot_decision(decision["pilot"], BRIDGE_PILOT_SOURCES)
                except ValueError as exc:
                    self.reply(400, {"error": str(exc)})
                    return
                config["parameters"] = {"CABLE_A586": reviewed["youngModulusPsi"]}
                decision = config["decision"] = {**decision, "pilot": reviewed, "parameters": config["parameters"]}
            if kind == "bridge" and decision.get("mappingConfirmed") is not True:
                self.reply(400, {"error": "Confirm the sensor mapping before submitting."})
                return
            review = decision.get("review", [])
            if not isinstance(review, list) or any(not isinstance(item, dict) or not isinstance(item.get("answer"), str)
                                                   or not item["answer"].strip() for item in review):
                self.reply(400, {"error": "Answer the review questions before submitting."})
                return
            if kind == "bridge" and BRIDGE_META is None:
                self.reply(503, {"error": "The requested model is not configured in the connector."})
                return
        except (KeyError, TypeError, ValueError):
            self.reply(400, {"error": "Invalid model request."})
            return
        launcher = find_abaqus()
        if not launcher:
            self.reply(503, {"error": "连接器找不到 Abaqus。"})
            return
        if not SOLVING.acquire(blocking=False):
            self.reply(409, {"error": "已有测试正在求解。"})
            return
        job_id = uuid.uuid4().hex
        with JOBS_LOCK:
            while len(JOBS) >= 12:
                del JOBS[next(iter(JOBS))]
            JOBS[job_id] = {"id": job_id, "status": "running", "stage": "queued", "events": ["queued"]}
        try:
            threading.Thread(target=run_job, args=(job_id, launcher, config), daemon=True).start()
        except RuntimeError:
            SOLVING.release()
            with JOBS_LOCK:
                del JOBS[job_id]
            self.reply(503, {"error": "Could not start the solver job."})
            return
        self.reply(202, {"id": job_id})


BRIDGE_INPUT = None
BRIDGE_META = None
BRIDGE_PILOT_DECK = None
BRIDGE_PILOT_SOURCES = None
SENSORS = None
MEASUREMENTS = None
OUTPUT_DIR = Path.home() / "smartbridge-jobs"
JOB_TIMEOUT = 3600
JOBS = {}
JOBS_LOCK = threading.Lock()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--demo-root", type=Path, help=argparse.SUPPRESS)
    parser.add_argument("--bridge-input", type=Path, help="Locally reviewed self-contained bridge input deck")
    parser.add_argument("--sensor-map", type=Path, help="Local JSON sensor-to-node/DOF mapping")
    parser.add_argument("--smart-bridge-pilot", type=Path, help="Original Smart Bridge input.zip for the case-specific drawing workflow")
    parser.add_argument("--fem-host-port", type=int, help="Port of the local Engineer-AI-DigitalTwinning host.py")
    parser.add_argument("--measured", type=Path, help="Optional measured modal JSON the connected browser can import")
    parser.add_argument("--output-dir", type=Path, default=OUTPUT_DIR, help="Local directory for retained jobs")
    parser.add_argument("--job-timeout", type=int, default=JOB_TIMEOUT, help="Bridge solve timeout in seconds")
    parser.add_argument("--recover-job", type=Path, help="Re-export an already completed local bridge job without resubmitting it")
    parser.add_argument("--assistant", action="store_true")
    args = parser.parse_args()
    ASSISTANT = args.assistant
    if ASSISTANT:
        ASSISTANT_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
    if args.recover_job:
        try:
            recover_job(args.recover_job.resolve())
        except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired) as exc:
            parser.exit(1, "Recovery failed: " + str(exc) + "\n")
        sys.exit(0)
    if bool(args.bridge_input) != bool(args.sensor_map) or args.job_timeout <= 0:
        parser.error("Provide both --bridge-input and --sensor-map; job timeout must be positive.")
    if args.smart_bridge_pilot and not args.bridge_input:
        parser.error("The pilot also requires --bridge-input and --sensor-map.")
    if args.fem_host_port is not None and (not 1 <= args.fem_host_port <= 65535 or args.fem_host_port == ADDRESS[1]):
        parser.error("Choose the valid local port used by host.py, distinct from the connector port.")
    FEM_HOST_PORT = args.fem_host_port
    OUTPUT_DIR = args.output_dir.resolve()
    JOB_TIMEOUT = args.job_timeout
    if args.measured:
        try:
            if args.measured.stat().st_size > 2_000_000:
                raise ValueError("The measurement file is larger than 2 MB.")
            MEASUREMENTS = {"name": args.measured.name, "content": args.measured.read_text(encoding="utf-8-sig")}
        except (OSError, ValueError) as exc:
            parser.error(str(exc))
    if args.bridge_input:
        BRIDGE_INPUT = args.bridge_input.resolve()
        try:
            SENSORS = sensor_map(args.sensor_map)
            text = BRIDGE_INPUT.read_text(encoding="ascii")
            moduli = bridge_deck(text)
            if args.smart_bridge_pilot:
                BRIDGE_PILOT_SOURCES = pilot_sources(args.smart_bridge_pilot, text)
                BRIDGE_PILOT_DECK = text
        except (OSError, KeyError, TypeError, ValueError, zipfile.BadZipFile) as exc:
            parser.error(str(exc))
        BRIDGE_META = {"name": BRIDGE_INPUT.name, "materials": moduli,
                       "sensorNames": [sensor["name"] for sensor in SENSORS["mapping"]],
                       "mappingNote": str(SENSORS.get("assumption", ""))}
    with ThreadingHTTPServer(ADDRESS, Handler) as server:
        print("SmartBridge Connector ready. Keep this window open.", flush=True)
        if not ASSISTANT:
            print("Connection code: " + TOKEN, flush=True)
        server.serve_forever()

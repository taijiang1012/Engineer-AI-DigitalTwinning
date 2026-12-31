"""Run an engineer-supplied Abaqus input deck with a SmartBridge parameter export."""

import argparse
import json
import math
from pathlib import Path
import re
import shutil
import subprocess
import tempfile


FIELDS = {
    "length": (0.05, 500, 1),
    "width": (0.01, 50, 1),
    "height": (0.05, 60, 1),
    "offsetX": (-10000, 10000, 0.001),
    "offsetZ": (-10000, 10000, 0.001),
    "elasticModulus": (100, 300000, 1e6),
    "density": (500, 25000, 1),
    "poisson": (0, 0.49, 1),
}


def numeric(value, minimum, maximum):
    if type(value) not in (int, float) or not minimum <= value <= maximum:
        raise ValueError("Invalid numeric parameter")
    return value


def read_job(path):
    job = json.loads(path.read_text(encoding="utf-8"))
    if job["schema"] != "smartbridge-abaqus-job-v1":
        raise ValueError("Unsupported SmartBridge job format")
    bridge = job["bridgeId"]
    revision = job["revision"]
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,40}", bridge) or type(revision) is not int or revision < 0:
        raise ValueError("Invalid bridge ID or revision")
    components = job["components"]
    if not isinstance(components, list) or not 1 <= len(components) <= 1000:
        raise ValueError("Invalid component list")

    values = {}
    seen = set()
    for part in components:
        identifier = part["id"]
        if not isinstance(identifier, str) or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]{0,15}", identifier):
            raise ValueError("Invalid component ID")
        # Mapping files keep the original ID. Only INP parameter prefixes change.
        name = identifier.lower().replace("-", "_")
        if name in seen:
            raise ValueError("Invalid or duplicate component ID")
        seen.add(name)
        for field, (minimum, maximum, factor) in FIELDS.items():
            value = numeric(part["parameters"][field], minimum, maximum)
            values[f"{name}_{field.lower()}"] = value * factor
        for axis in (("x", "y", "z") if "y" in part else ("x", "z")):
            value = part[axis]
            if type(value) not in (int, float) or not math.isfinite(value):
                raise ValueError("Invalid component position")
            values[f"{name}_{axis}"] = value
        if "path" in part:
            path_points = part["path"]
            if part.get("kind") != "cable" or not isinstance(path_points, list) or not 2 <= len(path_points) <= 64:
                raise ValueError("Invalid cable path")
            for i, point in enumerate(path_points, 1):
                if not isinstance(point, list) or len(point) != 2:
                    raise ValueError("Invalid cable point")
                for axis, dimension, coefficient in zip("xy", ("length", "height"), point):
                    values[f"{name}_point{i}_{axis}"] = numeric(coefficient, -0.5, 0.5) * part["parameters"][dimension]
    return bridge, revision, values


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("job", type=Path)
    parser.add_argument("template", type=Path, help="Trusted, SI-unit Abaqus input deck")
    parser.add_argument("--abaqus", default="abaqus", help="Abaqus launcher name or full path")
    parser.add_argument("--mapping", type=Path, help="Explicit component-to-ODB set mapping for displacement extraction")
    args = parser.parse_args()

    try:
        bridge, revision, values = read_job(args.job)
        exported_job = json.loads(args.job.read_text(encoding="utf-8"))
        fingerprint = exported_job.get("modelFingerprint")
        if fingerprint is not None and (not isinstance(fingerprint, str) or not re.fullmatch(r"sb1-[0-9a-f]{16}", fingerprint)):
            raise ValueError("Invalid model fingerprint")
        extractor = Path(__file__).resolve().with_name("extract_smartbridge.py")
        if args.mapping:
            if not extractor.is_file():
                raise ValueError("Download extract_smartbridge.py beside this runner to use --mapping")
            from extract_smartbridge import read_inputs
            _, mapping = read_inputs(args.job, args.mapping)
        deck = args.template.read_text(encoding="utf-8-sig")
        marker = re.compile(r"^\*include\s*,\s*input\s*=\s*smartbridge_parameters\.inc\s*$", re.I | re.M)
        if len(marker.findall(deck)) != 1:
            raise ValueError("The template needs exactly one *INCLUDE, INPUT=smartbridge_parameters.inc line")
        other_includes = re.search(r"^\*include\b", marker.sub("", deck), flags=re.I | re.M)
        if other_includes:
            raise ValueError("Inline template dependencies before running")
        references = re.findall(r"<([a-z][a-z0-9_]*)>", deck, flags=re.I)
        if not any(reference in values for reference in references):
            raise ValueError("The template must reference at least one exported parameter")
        runner = shutil.which(args.abaqus)
        if not runner:
            raise ValueError("Abaqus launcher not found. Set --abaqus to the installed launcher path.")
        folder = Path(tempfile.mkdtemp(prefix=f"{bridge}-v{revision}-", dir=Path.cwd()))
        (folder / "bridge.inp").write_text(deck, encoding="utf-8")
        parameters = "".join(f"{key} = {float(value)!r}\n" for key, value in values.items())
        (folder / "smartbridge_parameters.inc").write_text("*PARAMETER\n" + parameters, encoding="ascii")
        (folder / "smartbridge-job.json").write_text(json.dumps(exported_job, ensure_ascii=False, allow_nan=False), encoding="utf-8")
        if args.mapping:
            (folder / "smartbridge-mapping.json").write_text(json.dumps(mapping, ensure_ascii=False, allow_nan=False), encoding="utf-8")
    except (OSError, KeyError, TypeError, ValueError, OverflowError) as exc:
        parser.exit(2, f"Cannot prepare SmartBridge job: {exc}\n")

    report = {
        "schema": "smartbridge-abaqus-result-v1",
        "bridgeId": bridge,
        "revision": revision,
        "status": "failed",
        "message": "",
        "odb": None,
    }
    if fingerprint is not None:
        report["modelFingerprint"] = fingerprint
    try:
        with (folder / "abaqus.log").open("wb") as log:
            run = subprocess.run(
                [runner, "job=bridge", "input=bridge.inp", "interactive"],
                cwd=folder, stdout=log, stderr=subprocess.STDOUT, check=False,
            )
        sta = folder / "bridge.sta"
        done = sta.is_file() and "THE ANALYSIS HAS COMPLETED SUCCESSFULLY" in sta.read_text(
            encoding="ascii", errors="replace"
        ).upper()
        odb = folder / "bridge.odb"
        if run.returncode == 0 and done and odb.is_file() and odb.stat().st_size > 0:
            report.update(status="completed", message="Solver completion verified in bridge.sta.", odb=odb.name)
            if args.mapping:
                extracted_path = folder / "smartbridge-analysis.json"
                with (folder / "extraction.log").open("wb") as log:
                    extracted = subprocess.run(
                        [runner, "python", str(extractor), str(folder / "smartbridge-job.json"), str(odb),
                         str(folder / "smartbridge-mapping.json"), "--output", str(extracted_path)],
                        cwd=folder, stdout=log, stderr=subprocess.STDOUT, check=False,
                    )
                if extracted.returncode == 0 and extracted_path.is_file():
                    try:
                        detailed = json.loads(extracted_path.read_text(encoding="utf-8"))
                        if (detailed.get("schema") != report["schema"] or detailed.get("bridgeId") != bridge
                                or detailed.get("revision") != revision or detailed.get("status") != "completed"
                                or detailed.get("modelFingerprint") != fingerprint or not isinstance(detailed.get("analysis"), dict)):
                            raise ValueError("Extraction report does not match this job")
                        report = detailed
                    except (OSError, TypeError, ValueError) as exc:
                        report["message"] += " Result extraction report invalid: " + str(exc) + ". Check extraction.log."
                else:
                    report["message"] += " Displacement extraction failed; no component metrics imported. Check extraction.log."
        else:
            report["message"] = f"Solver completion could not be verified (exit {run.returncode}). Check abaqus.log and bridge.sta."
    except (OSError, KeyboardInterrupt) as exc:
        report["message"] = f"Run interrupted or unavailable: {exc}"
    result_path = folder / "smartbridge-result.json"
    result_path.write_text(json.dumps(report, indent=2, ensure_ascii=False, allow_nan=False), encoding="utf-8")
    print(result_path)
    return 0 if report["status"] == "completed" else 1


if __name__ == "__main__":
    raise SystemExit(main())

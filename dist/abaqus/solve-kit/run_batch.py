#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""SmartBridge batch Abaqus solver (stdlib only, Python 3.8+ / Abaqus Python 3.10, Windows/macOS/Linux).

Reuses the existing solve-kit run_solve.py without modifying or copying it.
Usage on CAEN / Windows:
    abaqus python run_batch.py
Or with explicit options:
    python run_batch.py --root . --abaqus /path/to/abaqus --cpus 4 --modes 60
"""
import argparse
import datetime
import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
import zipfile


def utc_now_iso():
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while True:
            chunk = f.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


class BatchLogger(object):
    def __init__(self, log_path):
        self.log_path = log_path
        self._fh = open(log_path, "a", encoding="utf-8", errors="replace")

    def log(self, msg):
        line = "[%s] %s" % (datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"), msg)
        try:
            print(line, flush=True)
        except Exception:
            try:
                sys.stdout.write(line + "\n")
                sys.stdout.flush()
            except Exception:
                pass
        self._fh.write(line + "\n")
        self._fh.flush()

    def close(self):
        try:
            self._fh.close()
        except Exception:
            pass


def _is_temp_zip_path(root):
    norm = os.path.abspath(root).replace("\\", "/").lower()
    markers = ["/appdata/local/temp/temp", "/temp1_", "/temp2_", ".zip/"]
    return any(m in norm for m in markers)


def _read_json(path):
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def _write_json_atomic(path, obj):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def _find_latest_results_zip(sample_dir, expected_sha):
    """Return (zip_path, manifest_dict) for the newest valid results-*.zip matching expected_sha."""
    if not os.path.isdir(sample_dir):
        return None, None
    cands = []
    for name in os.listdir(sample_dir):
        if name.startswith("results-") and name.endswith(".zip"):
            full = os.path.join(sample_dir, name)
            if os.path.isfile(full):
                cands.append((os.path.getmtime(full), full))
    cands.sort(key=lambda x: -x[0])
    for _, zp in cands:
        try:
            with zipfile.ZipFile(zp, "r") as zf:
                if "manifest.json" not in zf.namelist():
                    continue
                man = json.loads(zf.read("manifest.json").decode("utf-8"))
                if not isinstance(man, dict):
                    continue
                got_sha = man.get("model_sha256") or man.get("actual_model_sha256") or ""
                if expected_sha and got_sha and got_sha != expected_sha:
                    continue
                return zp, man
        except Exception:
            continue
    return None, None


def _sample_ok_from_manifest(man):
    if not isinstance(man, dict):
        return False, "manifest missing"
    # Check modal step status in run_solve.py result manifest
    steps = man.get("steps")
    if isinstance(steps, list):
        modal = None
        for st in steps:
            if isinstance(st, dict) and str(st.get("step") or st.get("name") or "").lower().startswith("modal"):
                modal = st
                break
        if modal is not None:
            status = str(modal.get("status") or "").upper()
            if status in ("", "FAIL", "ERROR", "SKIPPED"):
                return False, "modal step status: %s" % (status or "unknown")
            return True, None
    if man.get("ok") is True:
        return True, None
    overall = str(man.get("overall", "")).upper()
    if overall in ("PASS", "OK"):
        return True, None
    if overall in ("FAIL", "ERROR"):
        return False, man.get("error") or ("overall status: %s" % overall)
    # Fallback: if manifest has model_sha256 and no explicit fail
    return bool(man.get("model_sha256")), (None if man.get("model_sha256") else "missing model_sha256")


def _detect_abaqus_python():
    exe = (sys.executable or "").lower()
    if "abaqus" in exe or "simulia" in exe or "abq" in os.path.basename(exe):
        return True
    return bool(os.environ.get("ABAQUS_PYTHON") or os.environ.get("ABAQUS_BAT_PATH"))


def _build_run_solve_cmd(run_solve_path, sample_dir, args, abaqus_python):
    cmd = [sys.executable, run_solve_path, "--root", sample_dir]
    if args.abaqus:
        cmd.extend(["--abaqus", args.abaqus])
    if abaqus_python:
        cmd.append("--abaqus-python")
    if args.cpus is not None:
        cmd.extend(["--cpus", str(args.cpus)])
    if args.modes is not None:
        cmd.extend(["--modes", str(args.modes)])
    return cmd


def main():
    ap = argparse.ArgumentParser(description="SmartBridge sequential batch runner (reuses run_solve.py)")
    ap.add_argument("--root", default=os.path.dirname(os.path.abspath(__file__)),
                    help="Batch package root containing batch_manifest.json, run_solve.py, and samples/")
    ap.add_argument("--abaqus", default=None, help="Override Abaqus command/path (useful for testing)")
    ap.add_argument("--abaqus-python", action="store_true",
                    help="Pass --abaqus-python to run_solve.py")
    ap.add_argument("--cpus", type=int, default=None, help="Override CPUs per sample")
    ap.add_argument("--modes", type=int, default=None, help="Override number of Lanczos modes")
    args = ap.parse_args()

    root = os.path.abspath(args.root)
    if _is_temp_zip_path(root):
        print("[ERROR] Please Extract All first. Do not run directly from a ZIP temp folder.")
        return 3

    manifest_path = os.path.join(root, "batch_manifest.json")
    if not os.path.isfile(manifest_path):
        print("[ERROR] batch_manifest.json not found in %s" % root)
        return 5

    run_solve_path = os.path.join(root, "run_solve.py")
    if not os.path.isfile(run_solve_path):
        print("[ERROR] run_solve.py not found in %s (must be in batch package root)" % root)
        return 5

    log_path = os.path.join(root, "batch.log")
    log = BatchLogger(log_path)
    abaqus_python = bool(args.abaqus_python) or _detect_abaqus_python()
    if args.abaqus and not args.abaqus_python:
        # When user explicitly passes --abaqus with standalone Python, keep standalone unless requested
        abaqus_python = False

    try:
        batch = _read_json(manifest_path)
        batch_id = batch.get("batch_id") or "batch"
        samples = batch.get("samples") or []
        if not isinstance(samples, list) or not samples:
            log.log("[ERROR] No samples listed in batch_manifest.json.")
            return 5

        log.log("=" * 60)
        log.log("SmartBridge Batch Runner — %s" % batch_id)
        log.log("Task: %s | Run: %s | Samples: %d" % (
            batch.get("task") or "-", batch.get("run") or "-", len(samples)))
        log.log("Root: %s" % root)
        log.log("=" * 60)

        results_records = []
        done_count = 0
        skipped_count = 0
        fail_count = 0

        for idx, item in enumerate(samples, 1):
            sample_id = str(item.get("sample_id") or ("S%03d" % idx))
            expected_sha = str(item.get("model_sha256") or "")
            sample_dir = os.path.join(root, "samples", sample_id)
            status_path = os.path.join(sample_dir, "batch_status.json")

            if not os.path.isdir(sample_dir):
                log.log("[%d/%d] %s: FAIL — sample directory missing" % (idx, len(samples), sample_id))
                results_records.append({
                    "sample_id": sample_id,
                    "param_path": item.get("param_path"),
                    "side": item.get("side"),
                    "model_sha256": expected_sha,
                    "status": "failed",
                    "resumed": False,
                    "reason": "sample directory missing",
                    "results_zip": None,
                    "manifest": None,
                })
                fail_count += 1
                continue

            # Resume check: skip if already completed with matching model_sha256
            if os.path.isfile(status_path):
                try:
                    prev = _read_json(status_path)
                except Exception:
                    prev = None
                if isinstance(prev, dict) and prev.get("status") == "ok" and (
                    not expected_sha or prev.get("model_sha256") == expected_sha
                ):
                    zname = prev.get("results_zip_name") or ""
                    zpath = os.path.join(sample_dir, zname) if zname else ""
                    if zpath and os.path.isfile(zpath):
                        zp, man = _find_latest_results_zip(sample_dir, expected_sha)
                        if zp and man:
                            log.log("[%d/%d] %s: SKIP (already completed, resuming)" % (idx, len(samples), sample_id))
                            results_records.append({
                                "sample_id": sample_id,
                                "param_path": item.get("param_path"),
                                "side": item.get("side"),
                                "model_sha256": man.get("model_sha256") or expected_sha,
                                "status": "ok",
                                "resumed": True,
                                "reason": None,
                                "results_zip": zpath,
                                "results_zip_name": os.path.basename(zpath),
                                "manifest": man,
                            })
                            skipped_count += 1
                            done_count += 1
                            continue

            # Run run_solve.py for this sample in its own isolated directory
            cmd = _build_run_solve_cmd(run_solve_path, sample_dir, args, abaqus_python)
            log.log("[%d/%d] %s: RUNNING — %s" % (idx, len(samples), sample_id, " ".join(cmd)))
            rc = -1
            started = time.time() - 2
            err_msg = None
            try:
                proc = subprocess.run(cmd, cwd=sample_dir)
                rc = proc.returncode
            except Exception as exc:
                err_msg = str(exc)

            zp, man = _find_latest_results_zip(sample_dir, expected_sha)
            if zp and man:
                ok_step, step_reason = _sample_ok_from_manifest(man)
                # A failed self-weight or check step makes run_solve.py exit non-zero, but the
                # modal results that the sensitivity needs are still valid.
                has_steps = isinstance(man.get("steps"), list)
                status = "ok" if (ok_step and (rc == 0 or (has_steps and os.path.getmtime(zp) >= started))) else "failed"
                reason = None if status == "ok" else (step_reason or err_msg or ("run_solve.py exited with %d" % rc))
                got_sha = man.get("model_sha256") or man.get("actual_model_sha256") or expected_sha
                _write_json_atomic(status_path, {
                    "sample_id": sample_id,
                    "status": status,
                    "returncode": rc,
                    "model_sha256": got_sha,
                    "results_zip_name": os.path.basename(zp),
                    "reason": reason,
                    "updated": utc_now_iso(),
                })
                results_records.append({
                    "sample_id": sample_id,
                    "param_path": item.get("param_path"),
                    "side": item.get("side"),
                    "model_sha256": got_sha,
                    "status": status,
                    "resumed": False,
                    "reason": reason,
                    "results_zip": zp,
                    "results_zip_name": os.path.basename(zp),
                    "manifest": man,
                })
                if status == "ok":
                    log.log("[%d/%d] %s: OK (%s)" % (idx, len(samples), sample_id, os.path.basename(zp)))
                    done_count += 1
                else:
                    log.log("[%d/%d] %s: FAIL — %s" % (idx, len(samples), sample_id, reason))
                    fail_count += 1
            else:
                reason = err_msg or ("run_solve.py exited with %d and produced no results zip" % rc)
                _write_json_atomic(status_path, {
                    "sample_id": sample_id,
                    "status": "failed",
                    "returncode": rc,
                    "model_sha256": expected_sha,
                    "results_zip_name": None,
                    "reason": reason,
                    "updated": utc_now_iso(),
                })
                results_records.append({
                    "sample_id": sample_id,
                    "param_path": item.get("param_path"),
                    "side": item.get("side"),
                    "model_sha256": expected_sha,
                    "status": "failed",
                    "resumed": False,
                    "reason": reason,
                    "results_zip": None,
                    "results_zip_name": None,
                    "manifest": None,
                })
                log.log("[%d/%d] %s: FAIL — %s" % (idx, len(samples), sample_id, reason))
                fail_count += 1

        # Package combined batch results zip
        stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
        out_zip_name = "batch-results-%s-%s.zip" % (batch_id, stamp)
        out_zip_path = os.path.join(root, out_zip_name)

        zip_entries = []
        with zipfile.ZipFile(out_zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            for rec in results_records:
                sid = rec["sample_id"]
                zpath = rec.get("results_zip")
                arc_zip = None
                arc_man = None
                if zpath and os.path.isfile(zpath):
                    arc_zip = "samples/%s/results.zip" % sid
                    zf.write(zpath, arc_zip)
                if rec.get("manifest") is not None:
                    arc_man = "samples/%s/manifest.json" % sid
                    zf.writestr(arc_man, json.dumps(rec["manifest"], ensure_ascii=False, indent=2).encode("utf-8"))
                zip_entries.append({
                    "sample_id": sid,
                    "param_path": rec.get("param_path"),
                    "side": rec.get("side"),
                    "model_sha256": rec.get("model_sha256"),
                    "status": rec.get("status"),
                    "resumed": bool(rec.get("resumed")),
                    "reason": rec.get("reason"),
                    "results_zip": arc_zip,
                    "manifest_file": arc_man,
                })

            batch_res_manifest = {
                "schema": "smartbridge-batch-results-v1",
                "task": batch.get("task"),
                "run": batch.get("run"),
                "batch_id": batch_id,
                "base_model_sha256": batch.get("base_model_sha256"),
                "generated_at": utc_now_iso(),
                "total": len(samples),
                "ok_count": done_count,
                "skipped_resume_count": skipped_count,
                "failed_count": fail_count,
                "samples": zip_entries,
            }
            zf.writestr(
                "batch_results_manifest.json",
                json.dumps(batch_res_manifest, ensure_ascii=False, indent=2).encode("utf-8"),
            )
            log.log("=" * 60)
            log.log("Finished: %d/%d OK (%d resumed), %d failed." % (
                done_count, len(samples), skipped_count, fail_count))
            log.log("Output: %s" % out_zip_name)
            log.log("=" * 60)
            log._fh.flush()
            if os.path.isfile(log_path):
                zf.write(log_path, "batch.log")

        return 0 if fail_count == 0 else 1
    finally:
        log.close()


if __name__ == "__main__":
    sys.exit(main())

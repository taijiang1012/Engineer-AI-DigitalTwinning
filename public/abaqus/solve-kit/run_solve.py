#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""SmartBridge generic Abaqus one-click runner for Windows CAEN (and Mac/Linux self-test).

Pure Python 3.8+ standard library. No numpy required.
Reads task/run/model metadata from manifest.json in the package root and runs:
  1. Modal analysis (Lanczos) via tools/abaqus_job.py solve, with automatic
     fallback to direct `abaqus job=...` + `export_odb.py`. Parses .dat tables.
  2. Self-weight static gravity check (*Static + *Dload GRAV).
  3. Plugin model_check.py all (--no-selfweight since step 2 runs it).
  4. Packages results (excluding *.odb, *.pkl, and scratch files) plus a
     verified manifest.json (with inp sha256) into results-YYYYMMDD-HHMMSS.zip.
"""
import argparse
import csv
import datetime
import glob
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import time
import zipfile

for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

EXCLUDE_EXTS = {
    ".odb", ".sim", ".stt", ".prt", ".mdl", ".com", ".res",
    ".abq", ".pac", ".sel", ".lck", ".023", ".cid", ".env",
    ".pkl",
}

# Unit system table matching plugin tools/model_check.py UNITS:
# canonical name -> (E factor to Pa, density factor to kg/m3, g in model units)
UNITS_TABLE = {
    "in-lbf-s (psi)": (6894.757, 1.06873e7, 386.089),
    "m-kg-s (Pa)": (1.0, 1.0, 9.80665),
    "mm-t-s (MPa)": (1e6, 1e12, 9806.65),
    "m-t-s (kPa)": (1e3, 1e3, 9.80665),
}

UNIT_ALIASES = {
    "in-lbf-s (psi)": "in-lbf-s (psi)",
    "in-lbf-s": "in-lbf-s (psi)",
    "in-lbf-s(psi)": "in-lbf-s (psi)",
    "m-kg-s (pa)": "m-kg-s (Pa)",
    "m-kg-s": "m-kg-s (Pa)",
    "m-kg-s(pa)": "m-kg-s (Pa)",
    "m-n-s": "m-kg-s (Pa)",
    "mm-t-s (mpa)": "mm-t-s (MPa)",
    "mm-t-s": "mm-t-s (MPa)",
    "mm-t-s(mpa)": "mm-t-s (MPa)",
    "m-t-s (kpa)": "m-t-s (kPa)",
    "m-t-s": "m-t-s (kPa)",
    "m-t-s(kpa)": "m-t-s (kPa)",
    "m-kn-s": "m-t-s (kPa)",
}

# Common structural material ranges in SI: (name, (E_min_GPa, E_max_GPa), (rho_min_kgm3, rho_max_kgm3))
COMMON_MATERIAL_RANGES = [
    ("steel", (190.0, 215.0), (7600.0, 8100.0)),
    ("cable steel", (120.0, 215.0), (7000.0, 8100.0)),
    ("concrete", (14.0, 50.0), (2200.0, 2600.0)),
    ("lightweight concrete", (14.0, 35.0), (1400.0, 2200.0)),
    ("aluminium", (65.0, 75.0), (2600.0, 2850.0)),
    ("timber", (5.0, 20.0), (300.0, 900.0)),
    ("masonry", (2.0, 20.0), (1600.0, 2400.0)),
]

GRAVITY_BY_UNITS = {k: v[2] for k, v in UNIT_ALIASES.items() for v in [UNITS_TABLE[v]]}


def normalize_unit_system(units_raw):
    """Return canonical unit system name from UNITS_TABLE, or None if unknown."""
    if isinstance(units_raw, dict):
        s = str(units_raw.get("system") or units_raw.get("name") or "").strip()
    elif units_raw is None:
        return None
    else:
        s = str(units_raw).strip()
    if not s:
        return None
    key = re.sub(r"\s+", " ", s.lower().replace("_", "-"))
    return UNIT_ALIASES.get(key)


def validate_units_and_gravity(units_raw, gravity_raw):
    """Strictly validate units and gravity from manifest. Raises ValueError on failure."""
    canonical = normalize_unit_system(units_raw)
    if canonical is None:
        if not units_raw:
            raise ValueError(
                "manifest.json 缺少 units 字段（未知单位制），拒绝使用默认重力加速度 386.089。"
                " / manifest.json is missing 'units'; refusing to default gravity to 386.089."
            )
        raise ValueError(
            "manifest.json 中的 units=%r 为未知单位制；支持: %s。"
            " / Unknown unit system %r in manifest.json; supported: %s."
            % (units_raw, ", ".join(UNITS_TABLE.keys()), units_raw, ", ".join(UNITS_TABLE.keys()))
        )

    expected_g = UNITS_TABLE[canonical][2]
    if gravity_raw is None or isinstance(gravity_raw, bool) or not isinstance(gravity_raw, (int, float)):
        raise ValueError(
            "manifest.json 缺少有效的 gravity 数值（单位制 %s 期望 g=%g），拒绝猜测。"
            " / manifest.json is missing a valid numeric 'gravity' (expected %g for %s)."
            % (canonical, expected_g, expected_g, canonical)
        )
    gravity = float(gravity_raw)
    if gravity <= 0:
        raise ValueError(
            "manifest.json 中的 gravity=%r 必须为正数。"
            " / manifest.json 'gravity'=%r must be positive." % (gravity_raw, gravity_raw)
        )
    rel_err = abs(gravity - expected_g) / expected_g
    if rel_err > 0.02:
        raise ValueError(
            "manifest.json 中 gravity=%g 与单位制 %s 不符（期望约 %g，偏差 %.1f%%）。"
            " / manifest.json gravity=%g does not match unit system %s (expected ~%g, diff %.1f%%)."
            % (gravity, canonical, expected_g, rel_err * 100.0, gravity, canonical, expected_g, rel_err * 100.0)
        )
    return canonical, gravity


def parse_inp_materials(inp_path):
    """Parse *MATERIAL / *ELASTIC / *DENSITY blocks from an Abaqus .inp file."""
    materials = {}
    if not inp_path or not os.path.isfile(inp_path):
        return materials
    cur_mat = None
    cur_kw = None
    with open(inp_path, encoding="utf-8", errors="replace") as f:
        for raw_line in f:
            line = raw_line.strip()
            if not line or line.startswith("**"):
                continue
            if line.startswith("*"):
                parts = [p.strip() for p in line[1:].split(",")]
                kw = parts[0].upper()
                cur_kw = kw
                if kw == "MATERIAL":
                    name = None
                    for p in parts[1:]:
                        m = re.match(r"name\s*=\s*\"?([^,\"]+)\"?", p, re.I)
                        if m:
                            name = m.group(1).strip()
                            break
                    cur_mat = name or ("MAT_%d" % (len(materials) + 1))
                    materials.setdefault(cur_mat, {"E": None, "density": None})
                elif kw not in ("ELASTIC", "DENSITY"):
                    cur_kw = None
                continue
            if cur_mat and cur_kw in ("ELASTIC", "DENSITY"):
                vals = [v.strip() for v in line.split(",") if v.strip()]
                if not vals:
                    continue
                try:
                    num = float(vals[0].replace("D", "E").replace("d", "e"))
                except ValueError:
                    continue
                if cur_kw == "ELASTIC" and materials[cur_mat]["E"] is None:
                    materials[cur_mat]["E"] = num
                elif cur_kw == "DENSITY" and materials[cur_mat]["density"] is None:
                    materials[cur_mat]["density"] = num
                cur_kw = None
    return materials


def check_material_plausibility(inp_path, canonical_units, log):
    """Convert .inp E and density to SI and check against common structural material ranges."""
    f_e, f_rho, _ = UNITS_TABLE[canonical_units]
    mats = parse_inp_materials(inp_path)
    rows = []
    any_plausible = False
    for name, props in sorted(mats.items()):
        e_val = props.get("E")
        rho_val = props.get("density")
        e_gpa = (e_val * f_e / 1e9) if isinstance(e_val, (int, float)) else None
        rho_kgm3 = (rho_val * f_rho) if isinstance(rho_val, (int, float)) else None
        matched = []
        for mat_cls, (e_lo, e_hi), (r_lo, r_hi) in COMMON_MATERIAL_RANGES:
            e_ok = e_gpa is not None and e_lo <= e_gpa <= e_hi
            r_ok = rho_kgm3 is not None and r_lo <= rho_kgm3 <= r_hi
            if e_ok and r_ok:
                matched.append(mat_cls)
        if matched:
            any_plausible = True
        rows.append({
            "material": name,
            "E_raw": e_val,
            "density_raw": rho_val,
            "E_GPa": round(e_gpa, 3) if e_gpa is not None else None,
            "density_kgm3": round(rho_kgm3, 1) if rho_kgm3 is not None else None,
            "matched_classes": matched,
            "plausible": bool(matched),
        })

    if not rows:
        res = {
            "status": "warn",
            "unit_system": canonical_units,
            "materials": [],
            "message": "未能从 .inp 读取到材料参数，无法校验单位制合理性。",
        }
        log.log("[警告] 材料合理性自检 WARN: %s" % res["message"])
        return res

    if any_plausible:
        res = {
            "status": "pass",
            "unit_system": canonical_units,
            "materials": rows,
            "message": "材料换算至 SI 后落在常见工程材料范围内（%d/%d 个材料匹配）。" % (
                sum(1 for r in rows if r["plausible"]), len(rows)
            ),
        }
        log.log("材料合理性自检 PASS: %s" % res["message"])
    else:
        summary = "; ".join(
            "%s(E=%s GPa, rho=%s kg/m³)" % (
                r["material"],
                r["E_GPa"] if r["E_GPa"] is not None else "?",
                r["density_kgm3"] if r["density_kgm3"] is not None else "?",
            )
            for r in rows[:4]
        )
        res = {
            "status": "warn",
            "unit_system": canonical_units,
            "materials": rows,
            "message": "没有任何材料落在常见钢/混凝土等范围（按 %s 换算：%s），可能存在单位制不一致。" % (
                canonical_units, summary
            ),
        }
        log.log("[警告] 材料合理性自检 WARN: %s" % res["message"])
    return res

ABAQUS_CANDIDATES = [
    "abaqus",
    "abq2026",
    "abq2025",
    "abq2024",
    "abq2023",
    "abq2022",
    "abq2021",
    "abq2020",
    "abq2019",
]


class Logger:
    def __init__(self, log_path):
        self.log_path = log_path
        self._fh = open(log_path, "w", encoding="utf-8", newline="\n")

    def log(self, msg=""):
        ts = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        text = str(msg)
        for line in text.splitlines() or [""]:
            formatted = "[%s] %s" % (ts, line)
            print(line, flush=True)
            self._fh.write(formatted + "\n")
        self._fh.flush()

    def close(self):
        try:
            self._fh.close()
        except Exception:
            pass


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def safe_job_name(raw, fallback="bridge"):
    cleaned = re.sub(r"[^A-Za-z0-9_-]+", "_", str(raw or "")).strip("_-")
    if not cleaned:
        return fallback
    return cleaned[:48]


def load_manifest(root, log):
    path = os.path.join(root, "manifest.json")
    if not os.path.isfile(path):
        raise ValueError(
            "未找到 manifest.json，无法确定单位制与重力加速度（拒绝默认 386.089）。"
            " / manifest.json not found; cannot determine units and gravity (refusing to default to 386.089)."
        )
    try:
        with open(path, encoding="utf-8") as f:
            raw = json.load(f)
    except Exception as ex:
        raise ValueError("读取 manifest.json 失败: %s / Failed to read manifest.json: %s" % (ex, ex))
    if not isinstance(raw, dict):
        raise ValueError("manifest.json 内容不是 JSON 对象 / manifest.json must be a JSON object")

    model_file = os.path.basename(str(raw.get("model") or "initial.inp"))
    if not model_file.lower().endswith(".inp"):
        model_file = "initial.inp"

    units_str, gravity = validate_units_and_gravity(raw.get("units"), raw.get("gravity"))

    up = str(raw.get("up") or "Z").upper()
    if up not in ("X", "Y", "Z"):
        up = "Z"

    modes = raw.get("modes")
    if not isinstance(modes, int) or isinstance(modes, bool) or modes <= 0:
        modes = 60

    cpus = raw.get("cpus")
    if not isinstance(cpus, int) or isinstance(cpus, bool) or cpus <= 0:
        cpus = 4

    job_name = safe_job_name(raw.get("job_name") or raw.get("task") or os.path.splitext(model_file)[0])
    return {
        "raw": raw,
        "task": str(raw.get("task") or ""),
        "run": str(raw.get("run") or ""),
        "model": model_file,
        "model_version": str(raw.get("model_version") or os.path.splitext(model_file)[0]),
        "package_model_sha256": str(raw.get("model_sha256") or ""),
        "job_name": job_name,
        "units": units_str,
        "gravity": float(gravity),
        "up": up,
        "modes": modes,
        "cpus": cpus,
        "generated_at": str(raw.get("generated_at") or ""),
        "plugin_version": str(raw.get("plugin_version") or ""),
        "plugin_commit": str(raw.get("plugin_commit") or ""),
        "site_build": str(raw.get("site_build") or ""),
    }


def abaqus_cmdline(abq, args):
    if os.name == "nt" and abq.lower().endswith((".bat", ".cmd")):
        return ["cmd", "/c", abq] + args
    return [abq] + args


def find_abaqus(override=None):
    if override:
        if os.path.isfile(override):
            return os.path.abspath(override)
        w = shutil.which(override)
        if w:
            return w
        return None

    for name in ABAQUS_CANDIDATES:
        p = shutil.which(name)
        if p:
            return p

    if os.name == "nt":
        patterns = [
            r"C:\SIMULIA\Commands\*.bat",
            r"C:\SIMULIA\EstProducts\*\win_b64\code\bin\abaqus.bat",
            r"D:\SIMULIA\Commands\*.bat",
        ]
        found = []
        for pat in patterns:
            found.extend(glob.glob(pat))
        if found:
            def sort_key(path):
                b = os.path.basename(path).lower()
                if b == "abaqus.bat":
                    return (0, b)
                m = re.search(r"(20\d{2})", b)
                return (1, -int(m.group(1)) if m else 0, b)
            found.sort(key=sort_key)
            return found[0]
    return None


def py_cmd(abq=None, abaqus_python=False):
    if abaqus_python and abq:
        return abaqus_cmdline(abq, ["python"])
    return [sys.executable]


def is_temp_zip_path(root):
    norm = os.path.abspath(root).replace("\\", "/").lower()
    if ".zip/" in norm or norm.endswith(".zip"):
        return True
    if "/appdata/local/temp/" in norm:
        return True
    return False


def check_temp_zip_path(root, log):
    if is_temp_zip_path(root):
        log.log("")
        log.log("[错误] 检测到当前目录位于压缩包临时解压目录中: %s" % root)
        log.log("[操作] 请先右键求解包 zip -> 全部解压缩 到 C:\\temp\\，再运行解压后的 RUN-SOLVE.bat。")
        log.log("[ERROR] Running directly from a ZIP temporary folder is not supported: %s" % root)
        log.log("[ACTION] Extract All to C:\\temp\\ first, then run RUN-SOLVE.bat inside the extracted folder.")
        log.log("")
        return False
    return True


def check_path_warnings(root, log):
    warnings = []
    if any(ord(ch) > 127 for ch in root):
        warnings.append("当前文件夹路径包含中文或非 ASCII 字符，Abaqus 可能会报错。建议放到纯英文路径如 C:\\temp\\smartbridge-solve\\")
    if " " in root:
        warnings.append("当前文件夹路径包含空格，部分 Abaqus 命令可能受影响。建议放到无空格路径如 C:\\temp\\smartbridge-solve\\")
    low = root.lower()
    if root.startswith("\\\\") or "onedrive" in low or "dropbox" in low:
        warnings.append("当前文件夹可能位于网络盘或云盘，求解速度慢且易失败。建议解压到本地硬盘 C:\\temp\\smartbridge-solve\\")
    for w in warnings:
        log.log("[警告] " + w)
    return warnings


def check_python_env(log, abaqus_python=False):
    ver = sys.version.split()[0]
    mode_desc = "Abaqus built-in Python" if abaqus_python else "standalone Python"
    log.log("Python (%s): %s (%s)" % (mode_desc, ver, sys.executable))
    if sys.version_info < (3, 8):
        log.log("[错误] Python 版本过低（需要 >= 3.8），当前为 %s" % ver)
        log.log("[ERROR] Python >= 3.8 is required, got %s" % ver)
        return False
    try:
        import numpy as np  # noqa: F401
        log.log("可选依赖 numpy: 已安装 (%s)" % np.__version__)
    except Exception:
        log.log("可选依赖 numpy: 未安装（不影响本包运行，所有核心脚本仅使用 Python 标准库）")
    return True


def run_cmd(cmd, cwd, log, timeout=None, env=None):
    log.log("执行命令: " + " ".join(str(x) for x in cmd))
    log.log("工作目录: " + cwd)
    t0 = time.time()
    try:
        proc = subprocess.run(
            cmd,
            cwd=cwd,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            stdin=subprocess.DEVNULL,
        )
        out = proc.stdout or ""
        for line in out.splitlines():
            log.log("  | " + line)
        elapsed = time.time() - t0
        log.log("命令结束: exit=%d, 耗时=%.1fs" % (proc.returncode, elapsed))
        return proc.returncode, out, elapsed
    except subprocess.TimeoutExpired:
        elapsed = time.time() - t0
        log.log("[错误] 命令超时（%.1fs）" % elapsed)
        return 124, "TIMEOUT", elapsed
    except Exception as ex:
        elapsed = time.time() - t0
        log.log("[错误] 命令启动失败: %s" % ex)
        return 1, str(ex), elapsed


def init_run_context(root, abq, cfg, log, abaqus_python=False):
    fem_dir = os.path.join(root, ".fem")
    ledger_dir = os.path.join(root, "ledger")
    os.makedirs(fem_dir, exist_ok=True)
    os.makedirs(ledger_dir, exist_ok=True)

    env_path = os.path.join(fem_dir, "env.json")
    env_data = {
        "abaqus_cmd": abq,
        "language": "zh",
        "python": sys.executable,
        "abaqus_python": bool(abaqus_python),
    }
    with open(env_path, "w", encoding="utf-8") as f:
        json.dump(env_data, f, ensure_ascii=False, indent=2)

    ev_path = os.path.join(ledger_dir, "evidence.json")
    if not os.path.isfile(ev_path):
        ev_data = {
            "project": {
                "name": cfg.get("task") or cfg.get("job_name") or "smartbridge-solve",
                "axes": "XYZ",
                "language": "zh",
            },
            "components": [],
            "parameters": [],
        }
        with open(ev_path, "w", encoding="utf-8") as f:
            json.dump(ev_data, f, ensure_ascii=False, indent=2)

    log.log("已初始化运行环境: .fem/env.json (abaqus_cmd=%s)" % abq)


def check_sta_completed(folder, job_name):
    sta = os.path.join(folder, job_name + ".sta")
    if not os.path.isfile(sta):
        return False
    with open(sta, encoding="utf-8", errors="replace") as f:
        return "COMPLETED SUCCESSFULLY" in f.read().upper()


def parse_dat_modal(dat_path, out_dir, log):
    if not os.path.isfile(dat_path):
        log.log("[警告] 未找到 %s，跳过 .dat 模态表解析" % dat_path)
        return None

    with open(dat_path, encoding="utf-8", errors="replace") as f:
        text = f.read()

    def parse_table(header_re):
        rows = {}
        m = re.search(header_re, text, re.I)
        if not m:
            return rows
        tail = text[m.end():].splitlines()
        started = False
        for line in tail:
            s = line.strip()
            if not s:
                if started:
                    break
                continue
            if re.match(r"^[A-Z*]", s) and not re.match(r"^TOTAL\b", s, re.I):
                if started:
                    break
                continue
            if re.match(r"^TOTAL\b", s, re.I):
                break
            parts = s.split()
            if parts and re.match(r"^\d+$", parts[0]):
                try:
                    mode = int(parts[0])
                    vals = [float(x.replace("D", "E").replace("d", "e")) for x in parts[1:7]]
                    rows[mode] = vals
                    started = True
                except ValueError:
                    if started:
                        break
        return rows

    eig = parse_table(r"E\s+I\s+G\s+E\s+N\s+V\s+A\s+L\s+U\s+E\s+O\s+U\s+T\s+P\s+U\s+T")
    pf = parse_table(r"P\s+A\s+R\s+T\s+I\s+C\s+I\s+P\s+A\s+T\s+I\s+O\s+N\s+F\s+A\s+C\s+T\s+O\s+R\s+S")
    em = parse_table(r"E\s+F\s+F\s+E\s+C\s+T\s+I\s+V\s+E\s+M\s+A\s+S\s+S")

    if not eig:
        eig = parse_table(r"EIGENVALUE OUTPUT")
    if not pf:
        pf = parse_table(r"PARTICIPATION FACTORS")
    if not em:
        em = parse_table(r"EFFECTIVE MASS")

    modes = sorted(set(eig.keys()) | set(pf.keys()) | set(em.keys()))
    if not modes:
        log.log("[警告] .dat 中未解析到模态频率/参与系数表")
        return None

    csv_path = os.path.join(out_dir, "modal_participation.csv")
    headers = [
        "mode_number", "eigenvalue", "freq_rad_s", "freq_hz", "gen_mass",
        "pf_x", "pf_y", "pf_z", "pf_rx", "pf_ry", "pf_rz",
        "em_x", "em_y", "em_z", "em_rx", "em_ry", "em_rz",
    ]
    with open(csv_path, "w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(headers)
        for m in modes:
            e = eig.get(m, [])
            p = pf.get(m, [])
            mm = em.get(m, [])
            row = [
                m,
                e[0] if len(e) > 0 else "",
                e[1] if len(e) > 1 else "",
                e[2] if len(e) > 2 else "",
                e[3] if len(e) > 3 else "",
            ]
            row.extend(p[i] if i < len(p) else "" for i in range(6))
            row.extend(mm[i] if i < len(mm) else "" for i in range(6))
            w.writerow(row)

    summary = {
        "n_modes_parsed": len(modes),
        "has_eigenvalues": bool(eig),
        "has_participation_factors": bool(pf),
        "has_effective_mass": bool(em),
        "first_5_hz": [
            {"mode": m, "freq_hz": eig[m][2]}
            for m in modes[:5]
            if m in eig and len(eig[m]) >= 3
        ],
    }
    if em:
        summary["effective_mass_sum"] = {
            "X": sum(v[0] for v in em.values() if len(v) > 0),
            "Y": sum(v[1] for v in em.values() if len(v) > 1),
            "Z": sum(v[2] for v in em.values() if len(v) > 2),
        }
    with open(os.path.join(out_dir, "modal_summary.json"), "w", encoding="utf-8") as f:
        json.dump(summary, f, ensure_ascii=False, indent=2)

    log.log("已解析 .dat 模态表: %d 阶模态 -> modal_participation.csv, modal_summary.json" % len(modes))
    return summary


def estimate_model_weight(inp_path, tools_dir, gravity, units, log):
    try:
        if tools_dir not in sys.path:
            sys.path.insert(0, tools_dir)
        import model_review
        mdl = model_review.Model(inp_path)
        elem_mass = sum(v for v in mdl.emass.values() if isinstance(v, (int, float)))
        pt_mass = sum(v for v in mdl.pm_node.values() if isinstance(v, (int, float)))
        total_mass = elem_mass + pt_mass
        total_weight = total_mass * gravity
        info = {
            "nodes": len(mdl.nodes),
            "elements": len(mdl.etype),
            "elem_mass": elem_mass,
            "point_mass": pt_mass,
            "total_mass": total_mass,
            "units": units,
            "gravity": gravity,
            "total_weight": total_weight,
            # Legacy fields kept only for backward compatibility when imperial
            "undefined_refs": len(mdl.undefined),
        }
        if units == "in-lbf-s (psi)":
            info["g_in_lbf_s"] = gravity
            info["total_weight_lbf"] = total_weight
        log.log(
            "模型质量估算 (%s): 结构单元质量=%.4f, 集中质量=%.4f, 总质量=%.4f, 总重=%.2f"
            % (units, elem_mass, pt_mass, total_mass, total_weight)
        )
        return info
    except Exception as ex:
        log.log("[警告] 无法用 model_review.py 估算总重: %s" % ex)
        return None


def step_modal(root, inp, abq, cfg, cpus, n_modes, log, sub_env, abaqus_python=False):
    log.log("")
    log.log("=" * 60)
    log.log("步骤 A: 模态求解 (Lanczos %d 阶, 模型=%s)" % (n_modes, cfg["model"]))
    log.log("=" * 60)
    out_dir = os.path.join(root, "results", "modal")
    os.makedirs(out_dir, exist_ok=True)
    tools_dir = os.path.join(root, "tools")
    abaqus_job = os.path.join(tools_dir, "abaqus_job.py")
    export_odb = os.path.join(tools_dir, "export_odb.py")
    job_name = cfg["job_name"]
    version_tag = "%s %s" % (cfg.get("task") or job_name, cfg.get("model_version") or "")

    used_method = "abaqus_job.py"
    code = 1
    if os.path.isfile(abaqus_job):
        code, _, _ = run_cmd(
            py_cmd(abq, abaqus_python) + [
                abaqus_job, "solve", inp,
                "--dir", out_dir,
                "--name", job_name,
                "--cpus", str(cpus),
                "--export", str(n_modes),
                "--version", version_tag.strip(),
                "--energy",
            ],
            cwd=root,
            log=log,
            timeout=1800,
            env=sub_env,
        )
    else:
        log.log("[警告] 未找到 tools/abaqus_job.py，将直接调用 Abaqus 求解")

    freq_csv = os.path.join(out_dir, "modal_frequencies.csv")
    ok = (code == 0 and os.path.isfile(freq_csv))

    if not ok:
        log.log("[警告] 插件 abaqus_job.py 未能完整完成 (exit=%d)，回退为直接调用 Abaqus 求解..." % code)
        used_method = "direct_fallback"
        local_inp = os.path.join(out_dir, job_name + ".inp")
        if os.path.abspath(inp) != os.path.abspath(local_inp):
            shutil.copy2(inp, local_inp)
        lck = os.path.join(out_dir, job_name + ".lck")
        if os.path.isfile(lck):
            try:
                os.remove(lck)
            except OSError:
                pass
        c1, _, _ = run_cmd(
            abaqus_cmdline(abq, [
                "job=" + job_name,
                "input=" + job_name + ".inp",
                "cpus=%d" % cpus,
                "interactive",
                "ask_delete=OFF",
            ]),
            cwd=out_dir,
            log=log,
            timeout=1800,
            env=sub_env,
        )
        sta_ok = check_sta_completed(out_dir, job_name)
        if (c1 == 0 or sta_ok) and os.path.isfile(export_odb):
            odb = os.path.join(out_dir, job_name + ".odb")
            if os.path.isfile(odb):
                run_cmd(
                    abaqus_cmdline(abq, [
                        "python", export_odb, odb, out_dir, str(n_modes), "--inp", local_inp,
                    ]),
                    cwd=out_dir,
                    log=log,
                    timeout=600,
                    env=sub_env,
                )
        ok = os.path.isfile(freq_csv) and check_sta_completed(out_dir, job_name)

    dat_summary = parse_dat_modal(os.path.join(out_dir, job_name + ".dat"), out_dir, log)
    status = "pass" if ok else "fail"
    return {
        "step": "modal",
        "status": status,
        "method": used_method,
        "frequencies_csv": os.path.isfile(freq_csv),
        "sta_completed": check_sta_completed(out_dir, job_name),
        "dat_summary": dat_summary,
    }


def step_selfweight(root, inp, abq, cfg, cpus, log, sub_env):
    log.log("")
    log.log("=" * 60)
    log.log("步骤 B: 自重静力检查 (*Static + *Dload GRAV, g=%.3f, up=%s)" % (cfg["gravity"], cfg["up"]))
    log.log("=" * 60)
    out_dir = os.path.join(root, "results", "selfweight")
    os.makedirs(out_dir, exist_ok=True)
    tools_dir = os.path.join(root, "tools")
    export_odb = os.path.join(tools_dir, "export_odb.py")

    if tools_dir not in sys.path:
        sys.path.insert(0, tools_dir)

    sw_inp = os.path.join(out_dir, "selfweight.inp")
    try:
        import model_check
        model_check.selfweight_input(inp, sw_inp, cfg["gravity"], up=cfg["up"])
        log.log("已生成自重静力输入文件: %s (g=%.3f, -%s)" % (sw_inp, cfg["gravity"], cfg["up"]))
    except Exception as ex:
        log.log("[错误] 生成自重输入文件失败: %s" % ex)
        return {"step": "selfweight", "status": "fail", "error": str(ex)}

    c1, _, _ = run_cmd(
        abaqus_cmdline(abq, [
            "job=selfweight",
            "input=selfweight.inp",
            "cpus=%d" % min(cpus, 4),
            "interactive",
            "ask_delete=OFF",
        ]),
        cwd=out_dir,
        log=log,
        timeout=1200,
        env=sub_env,
    )
    sta_ok = check_sta_completed(out_dir, "selfweight")
    odb = os.path.join(out_dir, "selfweight.odb")
    if (c1 == 0 or sta_ok) and os.path.isfile(odb) and os.path.isfile(export_odb):
        run_cmd(
            abaqus_cmdline(abq, [
                "python", export_odb, odb, out_dir, "1", "--inp", sw_inp,
            ]),
            cwd=out_dir,
            log=log,
            timeout=600,
            env=sub_env,
        )

    static_sum_path = os.path.join(out_dir, "static_summary.json")
    weight_info = estimate_model_weight(inp, tools_dir, cfg["gravity"], cfg["units"], log)
    check = {
        "units": cfg["units"],
        "gravity": cfg["gravity"],
        "sta_completed": sta_ok,
        "has_static_summary": os.path.isfile(static_sum_path),
        "weight_estimate": weight_info,
    }

    axis_idx = {"X": 0, "Y": 1, "Z": 2}.get(cfg["up"], 2)
    if os.path.isfile(static_sum_path):
        with open(static_sum_path, encoding="utf-8") as f:
            ss = json.load(f)
        check["static_summary"] = ss
        rf = ss.get("reaction_sum") or [0.0, 0.0, 0.0]
        rf_up = rf[axis_idx] if len(rf) > axis_idx else 0.0
        check["reaction_sum_z"] = rf_up
        if cfg["units"] == "in-lbf-s (psi)":
            check["reaction_sum_z_lbf"] = rf_up
        log.log("支座反力合计 (%s): RF1=%.2f, RF2=%.2f, RF3=%.2f" % (cfg["units"], rf[0], rf[1], rf[2] if len(rf) >= 3 else 0.0))
        if weight_info and weight_info.get("total_weight", 0) > 0:
            w = weight_info["total_weight"]
            check["total_weight"] = w
            ratio = rf_up / w
            check["rf_z_over_weight"] = ratio
            diff_pct = (ratio - 1.0) * 100.0
            check["diff_pct"] = diff_pct
            log.log("反力/估算总重比值: %.4f (差异 %+.2f%%)" % (ratio, diff_pct))

    with open(os.path.join(out_dir, "selfweight_check.json"), "w", encoding="utf-8") as f:
        json.dump(check, f, ensure_ascii=False, indent=2)

    ok = sta_ok and os.path.isfile(static_sum_path)
    return {
        "step": "selfweight",
        "status": "pass" if ok else "fail",
        "sta_completed": sta_ok,
        "has_static_summary": os.path.isfile(static_sum_path),
        "rf_z_over_weight": check.get("rf_z_over_weight"),
        "total_weight": check.get("total_weight"),
        "reaction_sum_z": check.get("reaction_sum_z"),
    }


def normalize_claims_for_audit(claims_path, root, log):
    if not os.path.isfile(claims_path):
        return claims_path
    try:
        with open(claims_path, encoding="utf-8") as f:
            raw = json.load(f)
    except Exception as ex:
        log.log("[警告] 读取 claims.json 失败: %s" % ex)
        return claims_path

    secs = raw.get("sections")
    mats = raw.get("materials")
    if (secs is None or isinstance(secs, list)) and (mats is None or isinstance(mats, list)):
        return claims_path

    norm = {"up": raw.get("vertical_axis", raw.get("up", "Z"))}
    if isinstance(mats, dict):
        norm["materials"] = [
            {"match": k, "E": v.get("E")}
            for k, v in mats.items()
            if isinstance(v, dict) and v.get("E") is not None
        ]
    elif isinstance(mats, list):
        norm["materials"] = mats

    if isinstance(raw.get("support_sets"), list):
        norm["supports"] = len(raw["support_sets"])
    elif raw.get("supports") is not None:
        norm["supports"] = raw["supports"]

    if isinstance(raw.get("extents"), dict):
        lengths = {}
        for ax, rng in raw["extents"].items():
            if isinstance(rng, (list, tuple)) and len(rng) == 2:
                lengths[ax.upper()] = float(rng[1]) - float(rng[0])
        if lengths:
            norm["lengths"] = lengths
    elif isinstance(raw.get("lengths"), dict):
        norm["lengths"] = raw["lengths"]

    norm["sections"] = []
    out = os.path.join(root, ".fem", "claims_audit.json")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        json.dump(norm, f, ensure_ascii=False, indent=2)
    log.log("已将 model/claims.json 转换为 audit_model 兼容格式: .fem/claims_audit.json")
    return out


def step_model_check(root, inp, abq, log, sub_env, abaqus_python=False):
    log.log("")
    log.log("=" * 60)
    log.log("步骤 C: 插件模型检查 (model_check.py all --no-selfweight)")
    log.log("=" * 60)
    tools_dir = os.path.join(root, "tools")
    mc = os.path.join(tools_dir, "model_check.py")
    modal_dir = os.path.join(root, "results", "modal")
    claims_path = os.path.join(root, "model", "claims.json")

    if not os.path.isfile(mc):
        log.log("[警告] 缺少 tools/model_check.py，跳过模型检查")
        return {"step": "model_check", "status": "skipped", "reason": "missing model_check.py"}

    if not os.path.isfile(os.path.join(modal_dir, "model_info.json")):
        log.log("[警告] 缺少 results/modal/model_info.json，跳过 model_check.py all")
        return {"step": "model_check", "status": "skipped", "reason": "missing model_info.json"}

    cmd = py_cmd(abq, abaqus_python) + [
        mc, "all", modal_dir,
        "--inp", inp,
        "--no-selfweight",
    ]
    if os.path.isfile(claims_path):
        claims = normalize_claims_for_audit(claims_path, root, log)
        cmd.extend(["--claims", claims])

    code, out, _ = run_cmd(cmd, cwd=root, log=log, timeout=300, env=sub_env)
    report_txt = os.path.join(root, "results", "model_check.txt")
    os.makedirs(os.path.dirname(report_txt), exist_ok=True)
    with open(report_txt, "w", encoding="utf-8") as f:
        f.write(out)

    mc_json = os.path.join(modal_dir, "model_check.json")
    mc_status = None
    if os.path.isfile(mc_json):
        try:
            with open(mc_json, encoding="utf-8") as f:
                mc_status = json.load(f).get("status")
        except Exception:
            pass
    return {
        "step": "model_check",
        "status": mc_status or ("pass" if code == 0 else "warn"),
        "exit_code": code,
        "report_exists": os.path.isfile(mc_json),
    }


def make_results_zip(root, log_path, result_manifest, log):
    log.log("")
    log.log("=" * 60)
    log.log("步骤 D: 打包结果 (不含 .odb / .pkl 等大文件)")
    log.log("=" * 60)
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    zip_name = "results-%s.zip" % stamp
    zip_path = os.path.join(root, zip_name)
    results_dir = os.path.join(root, "results")

    # Write manifest.json into results/ and also at zip root
    os.makedirs(results_dir, exist_ok=True)
    result_manifest_path = os.path.join(results_dir, "manifest.json")
    with open(result_manifest_path, "w", encoding="utf-8") as f:
        json.dump(result_manifest, f, ensure_ascii=False, indent=2)

    added = 0
    skipped_big = []
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.write(result_manifest_path, "manifest.json")
        added += 1
        if os.path.isdir(results_dir):
            for dirpath, _, filenames in os.walk(results_dir):
                for fn in sorted(filenames):
                    full = os.path.join(dirpath, fn)
                    ext = os.path.splitext(fn)[1].lower()
                    if ext in EXCLUDE_EXTS:
                        skipped_big.append(os.path.relpath(full, root))
                        continue
                    arcname = os.path.relpath(full, root).replace("\\", "/")
                    zf.write(full, arcname)
                    added += 1
        if os.path.isfile(log_path):
            log._fh.flush()
            zf.write(log_path, "run.log")
            added += 1

    size_kb = os.path.getsize(zip_path) / 1024.0
    log.log("已打包 %d 个文件到 %s (%.1f KB)" % (added, zip_name, size_kb))
    if skipped_big:
        log.log("已按要求跳过大文件（仍保留在本地 results/ 中）: %s" % ", ".join(skipped_big[:10]))
        if len(skipped_big) > 10:
            log.log("  ... 共跳过 %d 个大文件" % len(skipped_big))
    return zip_name, zip_path


def main():
    ap = argparse.ArgumentParser(description="SmartBridge generic Abaqus one-click runner")
    ap.add_argument("--root", default=os.path.dirname(os.path.abspath(__file__)),
                    help="Package root directory containing manifest.json, model/, and tools/")
    ap.add_argument("--abaqus", default=None, help="Override Abaqus command/path (for testing)")
    ap.add_argument("--abaqus-python", action="store_true",
                    help="Indicate that this script is running under `abaqus python`")
    ap.add_argument("--cpus", type=int, default=None, help="Override number of CPUs")
    ap.add_argument("--modes", type=int, default=None, help="Override number of Lanczos modes")
    args = ap.parse_args()

    root = os.path.abspath(args.root)
    log_path = os.path.join(root, "run.log")
    log = Logger(log_path)
    results = []
    abaqus_python = bool(args.abaqus_python)

    try:
        try:
            cfg = load_manifest(root, log)
        except ValueError as ex:
            log.log("")
            log.log("[错误] %s" % ex)
            log.log("")
            return 5
        cpus = args.cpus if args.cpus is not None else cfg["cpus"]
        n_modes = args.modes if args.modes is not None else cfg["modes"]
        inp = os.path.join(root, "model", cfg["model"])

        log.log("=" * 60)
        log.log("SmartBridge — Abaqus 通用一键求解脚本")
        log.log("任务: %s | 运行: %s | 模型: %s" % (cfg["task"] or "-", cfg["run"] or "-", cfg["model"]))
        log.log("运行目录: %s" % root)
        log.log("=" * 60)

        if not check_temp_zip_path(root, log):
            return 3

        try:
            os.chdir(root)
        except OSError:
            pass

        check_path_warnings(root, log)
        if not check_python_env(log, abaqus_python=abaqus_python):
            return 2

        if not os.path.isfile(inp):
            log.log("[错误] 未找到模型输入文件: %s" % inp)
            return 4

        actual_sha256 = sha256_file(inp)
        modified = bool(cfg["package_model_sha256"] and actual_sha256 != cfg["package_model_sha256"])
        log.log("模型 SHA-256: %s" % actual_sha256)
        if modified:
            log.log("[警告] 当前 inp 文件 SHA-256 与 manifest.json 记录不一致（打包后被修改）！")
            log.log("  manifest: %s" % cfg["package_model_sha256"])
            log.log("  actual  : %s" % actual_sha256)

        abq = find_abaqus(args.abaqus)
        if not abq:
            log.log("")
            log.log("[错误] 找不到 Abaqus 命令！")
            log.log("[ERROR] Abaqus command was not found!")
            log.log("已尝试: " + ", ".join(ABAQUS_CANDIDATES) + " 以及 C:\\SIMULIA\\Commands\\*.bat")
            return 1

        log.log("找到 Abaqus: %s" % abq)
        if abaqus_python:
            log.log("Python 子进程模式: Abaqus 内置 Python (%s)" % " ".join(py_cmd(abq, True)))
        else:
            log.log("Python 子进程模式: 独立 Python (%s)" % sys.executable)

        sub_env = os.environ.copy()
        sub_env["FEM_RUN_DIR"] = root
        sub_env["PYTHONIOENCODING"] = "utf-8"

        run_cmd(abaqus_cmdline(abq, ["information=version"]), cwd=root, log=log, timeout=30, env=sub_env)

        init_run_context(root, abq, cfg, log, abaqus_python=abaqus_python)

        mat_check = check_material_plausibility(inp, cfg["units"], log)

        modal_res = step_modal(root, inp, abq, cfg, cpus, n_modes, log, sub_env, abaqus_python=abaqus_python)
        sw_res = step_selfweight(root, inp, abq, cfg, cpus, log, sub_env)
        mc_res = step_model_check(root, inp, abq, log, sub_env, abaqus_python=abaqus_python)
        mat_step = {
            "step": "material_check",
            "status": mat_check["status"],
            "message": mat_check["message"],
            "unit_system": mat_check["unit_system"],
        }
        results = [modal_res, sw_res, mc_res, mat_step]

        # Attach material plausibility check to selfweight_check.json
        sw_json_path = os.path.join(root, "results", "selfweight", "selfweight_check.json")
        if os.path.isfile(sw_json_path):
            try:
                with open(sw_json_path, encoding="utf-8") as f:
                    sw_payload = json.load(f)
                sw_payload["material_check"] = mat_check
                with open(sw_json_path, "w", encoding="utf-8") as f:
                    json.dump(sw_payload, f, ensure_ascii=False, indent=2)
            except Exception:
                pass

        solved_at = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
        summary_path = os.path.join(root, "results", "run_summary.json")
        os.makedirs(os.path.dirname(summary_path), exist_ok=True)
        with open(summary_path, "w", encoding="utf-8") as f:
            json.dump(
                {
                    "timestamp": solved_at,
                    "task": cfg["task"],
                    "run": cfg["run"],
                    "model": cfg["model"],
                    "model_sha256": actual_sha256,
                    "abaqus_cmd": abq,
                    "abaqus_python": abaqus_python,
                    "python_cmd": py_cmd(abq, abaqus_python),
                    "cpus": cpus,
                    "modes": n_modes,
                    "steps": results,
                },
                f,
                ensure_ascii=False,
                indent=2,
            )

        n_modes_parsed = None
        dat_sum = modal_res.get("dat_summary") if isinstance(modal_res, dict) else None
        if isinstance(dat_sum, dict) and isinstance(dat_sum.get("n_modes_parsed"), int):
            n_modes_parsed = dat_sum["n_modes_parsed"]

        result_manifest = {
            "schema": "smartbridge-results-v1",
            "task": cfg["task"],
            "run": cfg["run"],
            "model": cfg["model"],
            "model_version": cfg["model_version"],
            "model_sha256": actual_sha256,
            "package_model_sha256": cfg["package_model_sha256"],
            "model_modified_after_pack": modified,
            "job_name": cfg["job_name"],
            "units": cfg["units"],
            "gravity": cfg["gravity"],
            "up": cfg["up"],
            "modes_requested": n_modes,
            "modes_parsed": n_modes_parsed,
            "rf_z_over_weight": sw_res.get("rf_z_over_weight") if isinstance(sw_res, dict) else None,
            "total_weight": sw_res.get("total_weight") if isinstance(sw_res, dict) else None,
            "reaction_sum_z": sw_res.get("reaction_sum_z") if isinstance(sw_res, dict) else None,
            "material_check_status": mat_check["status"],
            "cpus": cpus,
            "source": "CAEN manual",
            "generated_at": cfg["generated_at"],
            "solved_at": solved_at,
            "abaqus_cmd": abq,
            "abaqus_python": abaqus_python,
            "plugin_version": cfg["plugin_version"],
            "plugin_commit": cfg["plugin_commit"],
            "site_build": cfg["site_build"],
            "steps": [{"step": r.get("step"), "status": r.get("status")} for r in results],
        }

        zip_name, _ = make_results_zip(root, log_path, result_manifest, log)

        log.log("")
        log.log("=" * 60)
        log.log("运行汇总 / Summary")
        log.log("=" * 60)
        failed = []
        for r in results:
            st = r.get("status", "unknown").upper()
            log.log("  - %-12s : %s" % (r["step"], st))
            if r.get("status") == "fail":
                failed.append(r["step"])
        log.log("")
        if failed:
            log.log("[提示] 以下步骤失败: %s（其余结果仍已打包）" % ", ".join(failed))
        else:
            log.log("所有主要步骤已完成！/ All main steps completed!")
        log.log("请把 %s 上传回 SmartBridge 网站。/ Please upload %s back to SmartBridge." % (zip_name, zip_name))
        log.log("=" * 60)
        return 1 if failed else 0
    finally:
        log.close()


if __name__ == "__main__":
    sys.exit(main())

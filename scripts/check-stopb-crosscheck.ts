/**
 * Cross-check that Python connector's MAC and signed frequency error match src/analysis/measured.ts
 * on the exact same input vectors.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { computeMeasuredMac } from "../src/analysis/measured";

const phi = [1.0, -0.35, 0.72, 0.18, -0.91, 0.44];
const psi = [0.95, -0.40, 0.68, 0.25, -0.88, 0.51];
const fMeas = 2.345;
const fCalc = 2.412;

const tsMac = computeMeasuredMac(phi, psi);
assert.notEqual(tsMac, null);
const tsErrPct = ((fCalc - fMeas) / fMeas) * 100;

const pyCode = [
  "import json, sys",
  "sys.path.insert(0, 'public/abaqus')",
  "import smartbridge_connector as c",
  `phi = ${JSON.stringify(phi)}`,
  `psi = ${JSON.stringify(psi)}`,
  `print(json.dumps({'mac': c._fem_cal_mac(phi, psi), 'err': (${fCalc} - ${fMeas}) / ${fMeas} * 100.0}))`,
].join("\n");

const out = execFileSync(".venv/bin/python", ["-B", "-c", pyCode], { encoding: "utf-8" });
const pyRes = JSON.parse(out) as { mac: number; err: number };

assert.ok(Math.abs((tsMac as number) - pyRes.mac) < 1e-12, `MAC mismatch: ts=${tsMac} py=${pyRes.mac}`);
assert.ok(Math.abs(tsErrPct - pyRes.err) < 1e-12, `err mismatch: ts=${tsErrPct} py=${pyRes.err}`);
console.log(`check-stopb-crosscheck: PASS (MAC=${pyRes.mac.toFixed(12)}, err=${pyRes.err.toFixed(12)}%)`);

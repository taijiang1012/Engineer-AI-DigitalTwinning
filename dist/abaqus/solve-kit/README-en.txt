============================================================
SmartBridge Abaqus One-Click Solve Kit — README (English)
============================================================

Run this package on a computer with Abaqus installed (e.g., U-M CAEN Windows lab):
  1. Modal analysis (Lanczos frequencies, mode shapes, participation factors / effective mass)
  2. Self-weight static check (*Static + gravity *Dload GRAV, reaction vs. estimated weight)
  3. Plugin model check (model_check.py)
  4. Packages results (excluding *.odb, *.pkl, and scratch files) with manifest.json (inp sha256)

------------------------------------------------------------
1. Quick Start
------------------------------------------------------------
1. Extract All first! Right-click the solve package .zip -> Extract All to a short
   ASCII path on a local drive (no spaces, not OneDrive or a network share), e.g.:
       C:\temp\smartbridge-solve\

2. Verify the folder contains:
       RUN-SOLVE.bat
       run_solve.py
       manifest.json
       model\
       tools\

3. Double-click RUN-SOLVE.bat.
   It automatically calls:
       abaqus python run_solve.py --root . --abaqus abaqus --abaqus-python
   No standalone Python or numpy installation is required (Abaqus 2024/2025/2026).

4. When finished, upload the newest results-YYYYMMDD-HHMMSS.zip back in the
   SmartBridge website -> Results -> Solve card (Step 3).
   The site verifies task, run, and model inp sha256 from manifest.json.

------------------------------------------------------------
2. Command-Line Fallback (Abaqus Command)
------------------------------------------------------------
Open "Abaqus Command" from the Start menu and run:
    cd /d C:\temp\smartbridge-solve
    abaqus python run_solve.py --root . --abaqus abaqus --abaqus-python

If standalone Python 3.8+ is available:
    python run_solve.py --root .

------------------------------------------------------------
3. Troubleshooting
------------------------------------------------------------
- "Running directly from a ZIP temporary folder": extract the archive first.
- License error (FlexLM / checkout failed): verify campus network/VPN and retry.
- One step reports FAIL: later steps still run and results-*.zip + run.log are still created.

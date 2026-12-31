============================================================
SmartBridge Batch Sensitivity Solve Kit — README (English)
============================================================

Run all approved sensitivity perturbation samples sequentially on a computer
with Abaqus installed (e.g., U-M CAEN Windows lab):

  - Reuses run_solve.py (unmodified) in an isolated folder per sample.
  - Resumable: already-completed samples whose results match model_sha256 are skipped.
  - Fault-isolated: if one sample fails, remaining samples continue to run.
  - Outputs one combined batch-results-<batch_id>-YYYYMMDD-HHMMSS.zip containing
    each sample's manifest.json (with model SHA-256) and results.zip.

------------------------------------------------------------
1. Quick Start (CAEN / Windows)
------------------------------------------------------------
1. Extract All first! Right-click the batch package .zip -> Extract All to a short
   ASCII path on a local drive (no spaces, not OneDrive), e.g.:
       C:\temp\smartbridge-batch\

2. Open "Abaqus Command" from the Start menu and run:
       cd /d C:\temp\smartbridge-batch
       abaqus python run_batch.py

   (If standalone Python 3.8+ is available: python run_batch.py)

3. When finished, upload batch-results-<batch_id>-*.zip on the SmartBridge website
   in the Sensitivity & Identifiability panel. Partial results can be uploaded
   and missing samples uploaded later.

------------------------------------------------------------
2. Resuming an Interrupted Run
------------------------------------------------------------
If the run is interrupted (license issue, reboot, timeout), simply re-run:
    abaqus python run_batch.py
Samples already marked OK with a matching model_sha256 will be skipped.

"""A temporary solver-only entry point for a Windows lab computer."""
import ctypes
import os
from pathlib import Path
import re
import sys
import webbrowser

HERE = Path(__file__).resolve().parent
if __name__ == "__main__":
    sys.path.insert(0, str(HERE))
import smartbridge_connector as connector


class SolverHandler(connector.Handler):
    """Keep all AI sign-in, AI calls, and unrelated modeling tools unavailable."""
    def do_GET(self):
        if self.path in ("/assistant/info", "/assistant/version", "/calibration/context") or re.fullmatch(
                r"/jobs/[a-f0-9]{32}(?:/artifacts/(?:inp|cae))?", self.path):
            return super().do_GET()
        self.reply(404)

    def do_POST(self):
        if self.path in ("/assistant/pair", "/calibration/select", "/calibration/jobs"):
            return super().do_POST()
        self.reply(404)


def allow():
    message = ("Allow this browser to use the local Abaqus solver for modal calibration? "
               "It may read the selected model's parameters and measurements, submit trials and retrieve results. "
               "This replaces the previously paired solver browser.")
    return ctypes.windll.user32.MessageBoxW(None, message, "Pair local Abaqus solver", 0x40024) == 6


def main():
    if os.name != "nt" or sys.version_info < (3, 9):
        sys.exit("Use a Windows computer with Python 3.9 or newer.")
    connector.ASSISTANT = True
    connector.ASSISTANT_DIR = connector.ASSISTANT_DIR / "solver"
    connector.ASSISTANT_DIR.mkdir(parents=True, exist_ok=True)
    connector.confirm_pair = allow
    connector.agent_status = lambda _: "missing"
    connector.FEATURES = ["modal-loop", "solver-only"]
    connector.OUTPUT_DIR = HERE / "results"
    default = HERE / "baseline_scan.inp"
    if default.is_file() and not default.is_symlink():
        try:
            connector.load_calibration(default)
            connector.CAL_SELECTED = default
        except (ValueError, OSError, KeyError, IndexError, TypeError):
            print("Check the model and sensor mapping, then select your INP in the browser.")
    try:
        server = connector.ThreadingHTTPServer(connector.ADDRESS, SolverHandler)
    except OSError:
        sys.exit("Local port 8789 is unavailable. If a modeling assistant is running, use it from Modal calibration or close it first.")
    with server:
        print("Keep this window open until the last job finishes. Press Ctrl+C to exit.")
        print("Local results:", connector.OUTPUT_DIR)
        if not connector.find_abaqus():
            print("Abaqus was not found. Check that the Abaqus command is available on this machine.")
        url = connector.ORIGIN + "/#/calibration"
        print("Pair your local solver at", url, flush=True)
        webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()

"""Run the ENTIRE stack with one command:

    python scripts/run_all.py

Starts:
  1. Backend  - FastAPI + scheduler + initial sync   (port 8000)
  2. Frontend - Next.js React dashboard (dev mode)   (port 3000)

Both run as child processes; Ctrl+C stops everything.
"""
import os
import signal
import socket
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FRONTEND = ROOT / "frontend"


def port_busy(port):
    with socket.socket() as s:
        s.settimeout(0.5)
        return s.connect_ex(("127.0.0.1", port)) == 0


def kill_tree(proc):
    """Kill a process and all its children (Windows: taskkill /T)."""
    if proc.poll() is not None:
        return
    try:
        if os.name == "nt":
            subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"],
                           capture_output=True)
        else:
            proc.terminate()
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass


def main():
    if port_busy(8000):
        print("[run_all] WARNING: port 8000 already in use - backend may fail to start")
    if port_busy(3000):
        print("[run_all] WARNING: port 3000 already in use - frontend may fail to start")
        print("[run_all] close the other app or run: taskkill /PID <pid> /F")

    procs = []

    backend = subprocess.Popen(
        [sys.executable, str(ROOT / "scripts" / "run_service.py")],
        cwd=str(ROOT),
    )
    procs.append(backend)
    print("[run_all] backend starting -> http://127.0.0.1:8000")

    npm = "npm.cmd" if os.name == "nt" else "npm"
    frontend = subprocess.Popen(
        [npm, "run", "dev"],
        cwd=str(FRONTEND),
        shell=(os.name == "nt"),
    )
    procs.append(frontend)
    print("[run_all] frontend starting (next dev) -> http://localhost:3000")

    print("[run_all] dashboard: http://localhost:3000")
    print("[run_all] API docs:  http://127.0.0.1:8000/docs")
    print("[run_all] press Ctrl+C to stop everything")

    def shutdown(*_):
        for p in procs:
            kill_tree(p)
        sys.exit(0)

    signal.signal(signal.SIGINT, shutdown)
    if os.name != "nt":
        signal.signal(signal.SIGTERM, shutdown)

    while True:
        for p in procs:
            if p.poll() is not None:
                print(f"[run_all] a process exited (code {p.returncode}); shutting down")
                shutdown()
        time.sleep(2)


if __name__ == "__main__":
    main()

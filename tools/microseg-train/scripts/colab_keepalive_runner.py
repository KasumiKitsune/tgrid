#!/usr/bin/env python3
"""
Production-grade Anti-Reclamation Resumable Google Colab Orchestrator for TGrid-Seg 3.0.

Solves Google Colab's two hardest failure modes on long GPU jobs (data prep, SSL teacher
distillation, 5 MB student training):
  1. Idle-thread / idle-runtime reclamation: runs `run_colab_seg_v3.sh` detached inside
     `tmux` (with `nohup setsid` fallback) while sending an active Jupyter kernel execution
     heartbeat every `--heartbeat-sec` seconds (default 180 s) via `colab exec`.
  2. Transient CLI 401/404 drops & 12-hour hard wall: automatically recovers orphaned active
     cloud assignments via `colab_cli.common.state` `list_assignments()` BEFORE ever creating
     a new GPU runtime (zero duplicate compute-unit burn), atomically syncs completed shards
     (`shard_*.done`) & checkpoints (`last.pt`/`best.pt`) to Google Drive or Tailscale P2P,
     and optionally resumes on a fresh runtime if Colab reclaims at the 12-hour limit.

Works seamlessly from native Windows PowerShell (forwarding to WSL2 `colab`) or Linux/WSL2.
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import posixpath
import re
import shlex
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

SCRIPT_DIR = Path(__file__).resolve().parent
MICROSEG_DIR = SCRIPT_DIR.parent
REPO_ROOT = MICROSEG_DIR.parent.parent

DEFAULT_WSL_DISTRO = os.environ.get("TGRID_WSL_DISTRO", "Ubuntu")
DEFAULT_TAILSCALE_PEER = "100.73.80.11"
DEFAULT_REMOTE_ROOT = "/content/TGrid"
DEFAULT_WORK_ROOT = "/content/seg3_work"
DEFAULT_DRIVE_MOUNT = "/content/drive"
DEFAULT_DRIVE_SYNC = "/content/drive/MyDrive/TGrid_SegV3"
DEFAULT_HF_TOKEN_FILE = Path.home() / ".config" / "hf_token.env"
REMOTE_HF_TOKEN_FILE = "~/.config/hf_token.env"
REMOTE_HF_TOKEN_STAGING = "/content/.hf_token_upload.env"

PRESET_DEFAULTS: Dict[str, Dict[str, int]] = {
    "fast": {"epochs": 40, "samples_per_epoch": 20000},
    "full": {"epochs": 60, "samples_per_epoch": 32000},
}

# Strict exclusion list so we NEVER bundle large datasets/weights/venvs/secrets when uploading code
CODE_EXCLUDE_FILENAMES = {
    "hf_token.env",
    "tailscale.env",
    "token.json",
    ".env",
}
CODE_EXCLUDE_DIRS = {
    ".git",
    ".pytest_cache",
    "__pycache__",
    ".venv",
    ".venv-cuda",
    "venv",
    "artifacts",
    "data",
    "cache",
    "checkpoints",
    "tmp",
    "runs",
    "work_v3",
    "target",
    "node_modules",
    "samples",
}
CODE_EXCLUDE_SUFFIXES = (
    ".pt",
    ".pth",
    ".tgnn",
    ".bin",
    ".npy",
    ".npz",
    ".fp16",
    ".f16",
    ".f32",
    ".u8",
    ".i8",
    ".wav",
    ".flac",
    ".mp3",
    ".tar",
    ".gz",
    ".tgz",
    ".zip",
    ".zst",
    ".exe",
    ".pyc",
    ".env",
)


def resolve_hf_token(token_file: Optional[str] = None) -> Tuple[Optional[str], str]:
    """
    Resolve a Hugging Face token silently from `--hf-token-file` (default `~/.config/hf_token.env`)
    or environment (`HF_TOKEN` / `HUGGING_FACE_HUB_TOKEN`).
    Supports both `KEY=VALUE` (`HF_TOKEN=...` / `export HF_TOKEN=...`) and bare single-line token files.
    NEVER logs or prints the token value.
    """
    candidates: List[Path] = []
    if token_file:
        candidates.append(Path(token_file).expanduser())
    else:
        candidates.append(DEFAULT_HF_TOKEN_FILE)

    for cand in candidates:
        try:
            if not cand.is_file():
                continue
            raw_lines = cand.read_text(encoding="utf-8", errors="ignore").splitlines()
            for line in raw_lines:
                s = line.strip()
                if not s or s.startswith("#"):
                    continue
                if s.startswith("export "):
                    s = s[len("export ") :].strip()
                if "=" in s:
                    k, v = s.split("=", 1)
                    k = k.strip()
                    v = v.strip().strip('"').strip("'")
                    if k in ("HF_TOKEN", "HUGGING_FACE_HUB_TOKEN") and v:
                        return v, f"file:{cand}"
                else:
                    v = s.strip('"').strip("'")
                    if v:
                        return v, f"file:{cand}"
        except OSError:
            continue

    for env_k in ("HF_TOKEN", "HUGGING_FACE_HUB_TOKEN"):
        val = os.environ.get(env_k, "").strip()
        if val:
            return val, f"env:{env_k}"
    return None, "none"


def resolve_preset_schedule(args: argparse.Namespace) -> Tuple[int, int]:
    """Resolve effective `(epochs, samples_per_epoch)` from `--preset` with explicit CLI overrides."""
    defaults = PRESET_DEFAULTS[args.preset]
    epochs = int(args.epochs) if args.epochs is not None else defaults["epochs"]
    samples = int(args.samples_per_epoch) if args.samples_per_epoch is not None else defaults["samples_per_epoch"]
    return epochs, samples


def utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def log(msg: str) -> None:
    print(f"[{utc_now()}][colab-runner] {msg}", flush=True)


def win_to_wsl_path(path: Path | str) -> str:
    """
    Convert a Windows path (`C:\\Users\\...`) to a WSL2 POSIX path (`/mnt/c/Users/...`).
    Per `colab-cloud-runner`, `wsl colab download/upload` MUST receive forward-slash `/mnt/...` paths.
    """
    s = str(path)
    if s.startswith("/"):
        return s.replace("\\", "/")
    p = Path(s).resolve()
    drive = p.drive.rstrip(":").lower()
    if not drive:
        return s.replace("\\", "/")
    parts = [part for part in p.parts[1:] if part not in ("\\", "/")]
    return "/" + "/".join(["mnt", drive] + parts)


def _clean_wsl_output(text: str) -> str:
    """Strip common WSL NAT localhost proxy noise and Colab update banners for clean parsing."""
    lines = []
    for ln in text.splitlines():
        s = ln.replace("\x00", "").strip()
        if not s:
            continue
        if s.startswith("wsl:") or "WSL" in s and "localhost" in s:
            continue
        if s.startswith("[colab] A new version of Colab CLI") or s.startswith("[colab] Run 'colab update") or s.startswith("[colab] To silence this check"):
            continue
        lines.append(ln.replace("\x00", ""))
    return "\n".join(lines)


class WslColabClient:
    """Thin, defensive wrapper around `google-colab-cli` over WSL2 (Windows) or native Linux."""

    def __init__(self, wsl_distro: str = DEFAULT_WSL_DISTRO, verbose: bool = False):
        self.is_windows = os.name == "nt"
        self.wsl_distro = wsl_distro
        self.verbose = verbose
        self._colab_py: Optional[str] = None

    def run_bash(self, bash_cmd: str, timeout: float = 120.0) -> Tuple[int, str, str]:
        if self.is_windows:
            cmd = ["wsl", "-d", self.wsl_distro, "--", "bash", "-lc", bash_cmd]
        else:
            cmd = ["bash", "-lc", bash_cmd]
        if self.verbose:
            log(f"$ {bash_cmd[:240]}")
        try:
            proc = subprocess.run(
                cmd,
                capture_output=True,
                timeout=timeout,
            )
            out = proc.stdout.decode("utf-8", errors="replace")
            err = proc.stderr.decode("utf-8", errors="replace")
            return proc.returncode, _clean_wsl_output(out), _clean_wsl_output(err)
        except subprocess.TimeoutExpired as exc:
            out = (exc.stdout or b"").decode("utf-8", errors="replace") if isinstance(exc.stdout, bytes) else (exc.stdout or "")
            err = (exc.stderr or b"").decode("utf-8", errors="replace") if isinstance(exc.stderr, bytes) else (exc.stderr or "")
            return 124, _clean_wsl_output(out), f"TIMEOUT after {timeout}s: {_clean_wsl_output(err)}"
        except FileNotFoundError as exc:
            return 127, "", str(exc)

    def run_colab(self, args: Sequence[str], timeout: float = 120.0) -> Tuple[int, str, str]:
        quoted = " ".join(shlex.quote(str(a)) for a in args)
        return self.run_bash(f"colab {quoted}", timeout=timeout)

    def discover_colab_python(self) -> Optional[str]:
        if self._colab_py is not None:
            return self._colab_py
        rc, out, _ = self.run_bash("head -n 1 \"$(which colab)\" 2>/dev/null | sed 's/^#!//'", timeout=15.0)
        if rc == 0 and out.strip():
            self._colab_py = out.strip().splitlines()[-1].strip()
            return self._colab_py
        return None

    def check_usage(self) -> Dict[str, Any]:
        rc, out, err = self.run_colab(["usage"], timeout=30.0)
        text = f"{out}\n{err}"
        bal_m = re.search(r"Current balance:\s*([0-9.]+)\s*compute units", text, re.IGNORECASE)
        rate_m = re.search(r"Usage rate:\s*([0-9.]+)/hr", text, re.IGNORECASE)
        act_m = re.search(r"Active assignments:\s*(\d+)", text, re.IGNORECASE)
        return {
            "ok": rc == 0 and bal_m is not None,
            "rc": rc,
            "balance_cu": float(bal_m.group(1)) if bal_m else None,
            "usage_rate_hr": float(rate_m.group(1)) if rate_m else None,
            "active_assignments": int(act_m.group(1)) if act_m else None,
            "raw": out.strip(),
            "err": err.strip(),
        }

    def list_sessions(self) -> Tuple[int, str]:
        rc, out, err = self.run_colab(["sessions"], timeout=30.0)
        return rc, (out or err).strip()

    def recall_orphaned_session(self, session_name: str) -> Dict[str, Any]:
        """
        Recover an alive cloud GPU assignment back into `~/.config/colab-cli/sessions.json`
        using `colab_cli.common.state` `list_assignments()`, preventing duplicate GPU spin-up.
        """
        colab_py = self.discover_colab_python()
        if not colab_py:
            return {"recalled": False, "error": "Could not locate google-colab-cli python interpreter"}

        py_code = f"""
import json
from colab_cli.common import state
from colab_cli.state import SessionState

res = {{"recalled": False, "active_count": 0, "sessions": []}}
assignments = state.client.list_assignments() or []
res["active_count"] = len(assignments)
for a in assignments:
    res["sessions"].append({{
        "endpoint": getattr(a, "endpoint", ""),
        "accelerator": str(getattr(a, "accelerator", "")),
        "variant": str(getattr(a, "variant", "")),
    }})
if assignments:
    a = assignments[0]
    state.store.add(SessionState(
        name={session_name!r},
        endpoint=a.endpoint,
        accelerator=str(a.accelerator),
        variant=str(a.variant),
        machine_shape=str(a.machine_shape),
        url=a.runtime_proxy_info.url,
        token=a.runtime_proxy_info.token,
    ))
    res["recalled"] = True
print("RECALL_JSON:" + json.dumps(res))
"""
        b64 = base64.b64encode(py_code.encode("utf-8")).decode("ascii")
        rc, out, err = self.run_bash(
            f"{shlex.quote(colab_py)} -c \"import base64; exec(base64.b64decode('{b64}').decode())\"",
            timeout=30.0,
        )
        for line in out.splitlines():
            if line.startswith("RECALL_JSON:"):
                try:
                    parsed = json.loads(line[len("RECALL_JSON:") :])
                    parsed["rc"] = rc
                    return parsed
                except json.JSONDecodeError:
                    pass
        return {"recalled": False, "rc": rc, "stdout": out, "stderr": err}

    def ensure_session(
        self,
        session_name: str,
        gpu: str,
        high_mem: bool = False,
        allow_create: bool = True,
    ) -> Dict[str, Any]:
        # 1. Check existing local session table
        rc_s, sess_txt = self.list_sessions()
        if rc_s == 0 and re.search(rf"\b{re.escape(session_name)}\b", sess_txt):
            # Probe kernel responsiveness before trusting cached session entry
            p_rc, p_out, _ = self.exec_python(session_name, "print('PING_OK')", timeout=25.0)
            if p_rc == 0 and "PING_OK" in p_out:
                return {"action": "reused", "session": session_name}
            log(f"Cached session '{session_name}' did not respond to ping; attempting auto-recall ...")

        # 2. Always attempt auto-recall before creating a new billable GPU
        rec = self.recall_orphaned_session(session_name)
        if rec.get("recalled"):
            log(f"Auto-recalled live cloud assignment into session '{session_name}': {rec.get('sessions')}")
            return {"action": "recalled", "session": session_name, "details": rec}

        if not allow_create:
            return {"action": "none", "error": "No active session found and allow_create=False"}

        # 3. Create new GPU runtime
        cmd = ["new", "-s", session_name, "--gpu", gpu]
        if high_mem:
            cmd.append("--high-mem")
        log(f"Creating new Colab GPU session '{session_name}' (--gpu {gpu}, high_mem={high_mem}) ...")
        rc_n, out_n, err_n = self.run_colab(cmd, timeout=180.0)
        if rc_n != 0:
            raise RuntimeError(f"colab new failed (rc={rc_n}): {out_n}\n{err_n}")
        return {"action": "created", "session": session_name, "stdout": out_n}

    def mount_drive(self, session_name: str, mount_path: str = DEFAULT_DRIVE_MOUNT) -> bool:
        rc, out, err = self.run_colab(["drivemount", "-s", session_name, mount_path], timeout=120.0)
        if rc == 0:
            log(f"Mounted Google Drive at {mount_path}")
            return True
        if "already mounted" in f"{out}\n{err}".lower():
            log(f"Google Drive already mounted at {mount_path}")
            return True
        log(f"[warn] drivemount returned rc={rc}: {out} {err}")
        return False

    def exec_python(
        self,
        session_name: str,
        python_code: str,
        timeout: float = 60.0,
        env_vars: Optional[Dict[str, str]] = None,
    ) -> Tuple[int, str, str]:
        """Execute Python inside the remote Colab Jupyter kernel via `colab exec -f <script.py>`."""
        with tempfile.TemporaryDirectory(prefix="tgrid_colab_exec_") as td:
            script_path = Path(td) / "exec_payload.py"
            script_path.write_text(python_code, encoding="utf-8", newline="\n")
            wsl_script = win_to_wsl_path(script_path)
            cmd: List[str] = ["exec", "-s", session_name, "--timeout", str(int(timeout))]
            if env_vars:
                for k, v in env_vars.items():
                    cmd.extend(["--env", f"{k}={v}"])
            cmd.extend(["-f", wsl_script])
            return self.run_colab(cmd, timeout=timeout + 25.0)

    def upload_file(self, session_name: str, local_path: Path, remote_path: str) -> None:
        wsl_src = win_to_wsl_path(local_path)
        rc, out, err = self.run_colab(["upload", "-s", session_name, wsl_src, remote_path], timeout=180.0)
        if rc != 0:
            raise RuntimeError(f"colab upload failed ({wsl_src} -> {remote_path}, rc={rc}): {out}\n{err}")

    def download_file(self, session_name: str, remote_path: str, local_path: Path) -> bool:
        local_path.parent.mkdir(parents=True, exist_ok=True)
        wsl_dst = win_to_wsl_path(local_path)
        rc, out, err = self.run_colab(["download", "-s", session_name, remote_path, wsl_dst], timeout=300.0)
        if rc != 0:
            log(f"[warn] download failed ({remote_path} -> {wsl_dst}, rc={rc}): {out} {err}")
            return False
        return local_path.exists()

    def stop_session(self, session_name: str) -> Dict[str, Any]:
        rc, out, err = self.run_colab(["stop", "-s", session_name], timeout=60.0)
        usage = self.check_usage()
        return {
            "stop_rc": rc,
            "stop_out": out,
            "stop_err": err,
            "active_assignments": usage.get("active_assignments"),
            "balance_cu": usage.get("balance_cu"),
        }


def build_lightweight_source_tarball(out_tar: Path) -> Tuple[int, int]:
    """
    Package ONLY lightweight source files (`tools/microseg-train` scripts + `crates/tg-core`
    feature sources for `feat-dump-cli`), strictly excluding artifacts, data, venVs & weights.
    """
    include_roots = [
        MICROSEG_DIR,
        REPO_ROOT / "crates" / "tg-core" / "src" / "fft_pow2.rs",
        REPO_ROOT / "crates" / "tg-core" / "src" / "nn" / "features.rs",
        REPO_ROOT / "crates" / "tg-core" / "src" / "nn" / "features_v2.rs",
        REPO_ROOT / "crates" / "tg-core" / "src" / "nn" / "features_v3.rs",
        REPO_ROOT / "crates" / "tg-core" / "src" / "nn" / "tgnn_v3.rs",
    ]
    n_files = 0
    with tarfile.open(out_tar, "w:gz") as tf:
        for item in include_roots:
            if not item.exists():
                continue
            if item.is_file():
                rel = item.relative_to(REPO_ROOT).as_posix()
                tf.add(item, arcname=rel)
                n_files += 1
                continue
            for root, dirs, files in os.walk(item):
                dirs[:] = [d for d in dirs if d not in CODE_EXCLUDE_DIRS]
                for fn in files:
                    fp = Path(root) / fn
                    low_name = fp.name.lower()
                    if (
                        low_name in CODE_EXCLUDE_FILENAMES
                        or "hf_token" in low_name
                        or low_name.endswith(CODE_EXCLUDE_SUFFIXES)
                    ):
                        continue
                    rel = fp.relative_to(REPO_ROOT).as_posix()
                    tf.add(fp, arcname=rel)
                    n_files += 1
    size_bytes = out_tar.stat().st_size
    if size_bytes > 5 * 1024 * 1024:
        raise RuntimeError(f"Source tarball unexpectedly large ({size_bytes} B > 5 MB); aborting upload!")
    return n_files, size_bytes


def build_remote_launcher_python(
    remote_root: str,
    work_root: str,
    stage: str,
    preset: str,
    fast_transfer: bool,
    drive_sync_dir: str,
    tailscale_sync: str,
    smoke_synthetic: bool,
    extra_args: Sequence[str],
    pid_file: str,
    rc_file: str,
    log_file: str,
    tmux_name: str = "tgrid_seg_v3",
) -> str:
    """Generate Python code that launches `run_colab_seg_v3.sh` detached inside tmux/nohup."""
    sh_args = [
        "bash",
        posixpath.join(remote_root, "tools/microseg-train/run_colab_seg_v3.sh"),
        "--stage",
        stage,
        "--preset",
        preset,
        "--work-root",
        work_root,
    ]
    if fast_transfer:
        sh_args.append("--fast-transfer")
    if drive_sync_dir:
        sh_args.extend(["--drive-sync-dir", drive_sync_dir])
    if tailscale_sync:
        sh_args.extend(["--tailscale-sync", tailscale_sync])
    if smoke_synthetic:
        sh_args.append("--smoke-synthetic")
    sh_args.extend(extra_args)
    cmd_str = " ".join(shlex.quote(a) for a in sh_args)
    hf_transfer_val = "1" if fast_transfer else "0"

    wrapper_sh = (
        "#!/usr/bin/env bash\n"
        "set -uo pipefail\n"
        "export MPLBACKEND=Agg\n"
        f"export HF_HUB_ENABLE_HF_TRANSFER={hf_transfer_val}\n"
        "export HF_HUB_DOWNLOAD_TIMEOUT=120\n"
        "export HF_HUB_ETAG_TIMEOUT=60\n"
        "export PYTHONUNBUFFERED=1\n"
        f"rm -f {shlex.quote(rc_file)}\n"
        f"echo $$ > {shlex.quote(pid_file)}\n"
        f"{cmd_str} >> {shlex.quote(log_file)} 2>&1\n"
        "RC=$?\n"
        f"echo $RC > {shlex.quote(rc_file)}\n"
        "exit $RC\n"
    )

    return f"""
import os, shutil, subprocess, time
from pathlib import Path

os.environ["MPLBACKEND"] = "Agg"
Path({work_root!r}).mkdir(parents=True, exist_ok=True)
launcher = Path({work_root!r}) / "tgrid_detached_launch.sh"
launcher.write_text({wrapper_sh!r}, encoding="utf-8")
os.chmod(launcher, 0o755)
Path({log_file!r}).parent.mkdir(parents=True, exist_ok=True)
Path({rc_file!r}).unlink(missing_ok=True)

# Avoid double-launching if an existing job PID is already alive
pid_path = Path({pid_file!r})
if pid_path.exists():
    try:
        old_pid = int(pid_path.read_text().strip())
        os.kill(old_pid, 0)
        print(f"LAUNCH_STATUS:ALREADY_RUNNING pid={{old_pid}}")
        raise SystemExit(0)
    except Exception:
        pass

if shutil.which("tmux"):
    subprocess.run(["tmux", "kill-session", "-t", {tmux_name!r}], stderr=subprocess.DEVNULL)
    subprocess.run(["tmux", "new-session", "-d", "-s", {tmux_name!r}, "bash", str(launcher)], check=True)
    mode = "tmux"
else:
    with open({log_file!r}, "ab") as lf:
        subprocess.Popen(
            ["nohup", "bash", str(launcher)],
            stdin=subprocess.DEVNULL,
            stdout=lf,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
    mode = "nohup"

time.sleep(1.5)
pid = pid_path.read_text().strip() if pid_path.exists() else "unknown"
print(f"LAUNCH_STATUS:STARTED mode={{mode}} pid={{pid}}")
"""


def build_heartbeat_python(
    work_root: str,
    drive_sync_dir: str,
    pid_file: str,
    rc_file: str,
    log_file: str,
    tail_lines: int = 20,
) -> str:
    """
    Active Jupyter kernel heartbeat payload:
      - Executes lightweight foreground Python work (defeats Colab idle reclamation)
      - Checks PID liveness & job exit status (`rc_file`)
      - Collects GPU util/VRAM/temp (`nvidia-smi`), disk free, `.done` shard count, ckpt mtimes
      - Performs incremental atomic sync of newly completed `.done` shards & `last.pt`/`best.pt`
      - Returns a single structured `HEARTBEAT_JSON:...` line
    """
    return f"""
import glob, json, os, shutil, subprocess, time
from pathlib import Path

t0 = time.time()
# Touch lightweight compute in kernel to register foreground execution activity
_keepalive_sum = sum(i * i for i in range(5000))

work_root = Path({work_root!r})
data_dir = work_root / "shards"
out_dir = work_root / "artifacts"
pid_path = Path({pid_file!r})
rc_path = Path({rc_file!r})
log_path = Path({log_file!r})
drive_dir = Path({drive_sync_dir!r}) if {drive_sync_dir!r} else None

pid = None
pid_alive = False
if pid_path.exists():
    try:
        pid = int(pid_path.read_text().strip())
        os.kill(pid, 0)
        pid_alive = True
    except Exception:
        pid_alive = False

exit_code = None
if rc_path.exists():
    try:
        exit_code = int(rc_path.read_text().strip())
    except Exception:
        exit_code = -1

gpu_info = ""
try:
    gpu_info = subprocess.check_output(
        ["nvidia-smi", "--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu", "--format=csv,noheader"],
        text=True,
        timeout=10,
    ).strip()
except Exception as e:
    gpu_info = f"n/a ({{e}})"

du = shutil.disk_usage(str(work_root if work_root.exists() else Path("/")))
disk_free_gb = round(du.free / (1024**3), 2)

done_files = sorted(glob.glob(str(data_dir / "**" / "shard_*.done"), recursive=True))
ckpts = {{}}
for name in ("last.pt", "best.pt", "tgrid-seg-3.0.tgnn", "train_log_seg_v3.json"):
    p = out_dir / name
    if p.exists():
        st = p.stat()
        ckpts[name] = {{"bytes": st.st_size, "mtime": int(st.st_mtime)}}

synced_items = 0
if drive_dir is not None and drive_dir.parent.exists():
    try:
        (drive_dir / "artifacts").mkdir(parents=True, exist_ok=True)
        for name in ("last.pt", "best.pt", "tgrid-seg-3.0.tgnn", "nn_parity_seg_v3_golden.bin", "train_log_seg_v3.json"):
            src = out_dir / name
            dst = drive_dir / "artifacts" / name
            if src.exists() and (not dst.exists() or src.stat().st_mtime > dst.stat().st_mtime + 2):
                tmp = drive_dir / "artifacts" / f".{{name}}.tmp"
                shutil.copy2(src, tmp)
                os.replace(tmp, dst)
                synced_items += 1
        # Atomically mirror completed shards (only after shard_XXX.done sentinel exists)
        for df in done_files:
            df_p = Path(df)
            shard_src = df_p.parent
            rel = shard_src.relative_to(data_dir)
            shard_dst = drive_dir / "shards" / rel
            done_dst = shard_dst / df_p.name
            if not done_dst.exists():
                shard_dst.mkdir(parents=True, exist_ok=True)
                for fp in shard_src.iterdir():
                    if fp.is_file() and fp.name != df_p.name:
                        tmp = shard_dst / f".{{fp.name}}.tmp"
                        shutil.copy2(fp, tmp)
                        os.replace(tmp, shard_dst / fp.name)
                tmp_done = shard_dst / f".{{df_p.name}}.tmp"
                shutil.copy2(df_p, tmp_done)
                os.replace(tmp_done, done_dst)
                synced_items += 1
        man_src = data_dir / "manifest.json"
        if man_src.exists():
            (drive_dir / "shards").mkdir(parents=True, exist_ok=True)
            man_dst = drive_dir / "shards" / "manifest.json"
            if not man_dst.exists() or man_src.stat().st_mtime > man_dst.stat().st_mtime + 2:
                tmp_m = drive_dir / "shards" / ".manifest.json.tmp"
                shutil.copy2(man_src, tmp_m)
                os.replace(tmp_m, man_dst)
                synced_items += 1
    except Exception:
        pass

tail = []
if log_path.exists():
    try:
        raw_lines = log_path.read_text(encoding="utf-8", errors="replace").splitlines()
        tail = raw_lines[-{int(tail_lines)}:]
    except Exception:
        pass

payload = {{
    "ts": int(time.time()),
    "keepalive_ms": round((time.time() - t0) * 1000.0, 1),
    "pid": pid,
    "pid_alive": pid_alive,
    "exit_code": exit_code,
    "gpu": gpu_info,
    "disk_free_gb": disk_free_gb,
    "done_shards": len(done_files),
    "latest_shard": Path(done_files[-1]).parent.name if done_files else None,
    "ckpts": ckpts,
    "drive_synced": synced_items,
    "log_tail": tail,
}}
print("HEARTBEAT_JSON:" + json.dumps(payload, ensure_ascii=False))
"""


def upload_hf_token_secure(
    client: WslColabClient,
    session_name: str,
    token: str,
) -> bool:
    """
    Securely stage `~/.config/hf_token.env` (chmod 0600) on Colab via file upload (NEVER via CLI
    args or printed logs), exporting both `HF_TOKEN` and `HUGGING_FACE_HUB_TOKEN`.
    """
    escaped = token.replace("'", "'\"'\"'")
    content = (
        f"export HF_TOKEN='{escaped}'\n"
        f"export HUGGING_FACE_HUB_TOKEN='{escaped}'\n"
    )
    with tempfile.TemporaryDirectory(prefix="tgrid_hf_tok_") as td:
        local_tmp = Path(td) / "hf_token.env"
        local_tmp.write_text(content, encoding="utf-8", newline="\n")
        try:
            os.chmod(local_tmp, 0o600)
        except OSError:
            pass
        client.upload_file(session_name, local_tmp, REMOTE_HF_TOKEN_STAGING)

    install_py = f"""
import os, shutil
from pathlib import Path
src = Path({REMOTE_HF_TOKEN_STAGING!r})
cfg_dir = Path.home() / ".config"
cfg_dir.mkdir(parents=True, exist_ok=True)
try:
    os.chmod(cfg_dir, 0o700)
except OSError:
    pass
dst = cfg_dir / "hf_token.env"
shutil.move(str(src), str(dst))
os.chmod(dst, 0o600)
print(f"HF_TOKEN_INSTALLED:true bytes={{dst.stat().st_size}}")
"""
    rc, out, err = client.exec_python(session_name, install_py, timeout=30.0)
    if rc == 0 and "HF_TOKEN_INSTALLED:true" in out:
        log(f"Installed remote ~/.config/hf_token.env (chmod 600, len={len(token)}, secret masked).")
        return True
    log(f"[warn] Failed to install remote hf_token.env (rc={rc}): {err[:160]}")
    return False


def run_check_env(client: WslColabClient, args: argparse.Namespace) -> int:
    log("=== Colab Anti-Reclamation Runner: Environment & Dry-Run Preflight ===")
    eff_epochs, eff_samples = resolve_preset_schedule(args)
    hf_tok, hf_src = resolve_hf_token(args.hf_token_file)
    checks: Dict[str, Any] = {
        "os": os.name,
        "wsl_distro": client.wsl_distro if client.is_windows else "native-linux",
        "session_name": args.session,
        "gpu": args.gpu,
        "stage": args.stage,
        "preset": args.preset,
        "resolved_epochs": eff_epochs,
        "resolved_samples_per_epoch": eff_samples,
        "hf_hub_enable_hf_transfer": 1 if args.fast_transfer else 0,
        "heartbeat_sec": args.heartbeat_sec,
        "drive_sync_dir": args.drive_sync_dir,
        "download_dir_local": str(Path(args.download_dir).resolve()),
        "download_dir_wsl": win_to_wsl_path(Path(args.download_dir).resolve()),
        "stop_on_finish": bool(args.stop_on_finish),
        "auto_restart_on_reclaim": bool(args.auto_restart_on_reclaim),
        "hf_token_present": bool(hf_tok),
        "hf_token_source": hf_src,
        "hf_token_len": len(hf_tok) if hf_tok else 0,
    }

    # 1. Check WSL colab binary & interpreter
    rc_which, which_out, which_err = client.run_bash("which colab", timeout=15.0)
    checks["colab_bin"] = which_out.strip() if rc_which == 0 else f"MISSING ({which_err})"
    colab_py = client.discover_colab_python()
    checks["colab_python"] = colab_py or "MISSING"

    # 2. Check jupyter_kernel_client KernelClient compat (per colab-cloud-runner skill!)
    if colab_py:
        rc_jkc, out_jkc, err_jkc = client.run_bash(
            f"{shlex.quote(colab_py)} -c \"import jupyter_kernel_client as j; print(hasattr(j, 'KernelClient'))\"",
            timeout=15.0,
        )
        checks["jupyter_kernel_client_ok"] = (rc_jkc == 0 and "True" in out_jkc)
        if not checks["jupyter_kernel_client_ok"]:
            checks["jupyter_kernel_client_detail"] = (out_jkc or err_jkc).strip()

    # 3. Check auth token, Tailscale env file presence (NEVER read/print secrets!), and compute balance
    rc_cfg, out_cfg, _ = client.run_bash(
        "test -f ~/.config/colab-cli/token.json && echo TOKEN_OK; "
        "test -f ~/.config/colab-cli/tailscale.env && echo TS_ENV_OK; true",
        timeout=15.0,
    )
    checks["colab_token_present"] = "TOKEN_OK" in out_cfg
    checks["tailscale_env_present"] = "TS_ENV_OK" in out_cfg
    checks["colab_usage"] = client.check_usage()
    _, sess_out = client.list_sessions()
    checks["colab_sessions"] = sess_out

    # 4. Syntax-check run_colab_seg_v3.sh inside WSL bash -n
    sh_path = MICROSEG_DIR / "run_colab_seg_v3.sh"
    sh_wsl = win_to_wsl_path(sh_path)
    rc_sh, _, err_sh = client.run_bash(f"bash -n {shlex.quote(sh_wsl)}", timeout=15.0)
    checks["run_colab_seg_v3_syntax_ok"] = (rc_sh == 0)
    if rc_sh != 0:
        checks["run_colab_seg_v3_syntax_err"] = err_sh

    # 5. Dry-run source tarball pack into temp dir (confirm <= 5 MB and zero weight/secret leakage)
    with tempfile.TemporaryDirectory(prefix="tgrid_colab_dryrun_") as td:
        tar_p = Path(td) / "tgrid_src.tar.gz"
        n_files, n_bytes = build_lightweight_source_tarball(tar_p)
        with tarfile.open(tar_p, "r:gz") as tf:
            members = tf.getnames()
        leaked_secrets = [m for m in members if "hf_token" in m.lower() or m.lower().endswith(".env")]
        checks["code_bundle_files"] = n_files
        checks["code_bundle_kib"] = round(n_bytes / 1024.0, 2)
        checks["hf_token_excluded_from_bundle"] = (len(leaked_secrets) == 0)

    # 6. Check local CUDA venv if present
    venv_cuda_py = MICROSEG_DIR / ".venv-cuda" / "Scripts" / "python.exe"
    if not venv_cuda_py.exists():
        venv_cuda_py = MICROSEG_DIR / ".venv-cuda" / "bin" / "python"
    checks["local_cuda_venv_present"] = venv_cuda_py.exists()

    print(json.dumps(checks, indent=2, ensure_ascii=False))

    ok = (
        rc_which == 0
        and checks["run_colab_seg_v3_syntax_ok"]
        and checks["hf_token_excluded_from_bundle"]
        and checks["colab_usage"].get("ok", False)
    )
    if ok:
        log("PREFLIGHT PASSED (0 billable GPUs started).")
        return 0
    log("PREFLIGHT FOUND ISSUES (see JSON above).")
    return 1


def bootstrap_tailscale_on_colab(client: WslColabClient, session_name: str) -> bool:
    """Read authkey inside WSL (`~/.config/colab-cli/tailscale.env`) and join Tailscale on Colab."""
    rc, out, _ = client.run_bash(
        "bash -c 'source ~/.config/colab-cli/tailscale.env 2>/dev/null && printf \"%s\" \"${TAILSCALE_AUTH_KEY:-}\"'",
        timeout=15.0,
    )
    authkey = out.strip()
    if rc != 0 or not authkey:
        log("[warn] TAILSCALE_AUTH_KEY not found in ~/.config/colab-cli/tailscale.env; skipping Tailscale.")
        return False
    ts_py = """
import os, subprocess, time
key = os.environ.get("TS_KEY", "")
if not key:
    print("TS_NO_KEY")
    raise SystemExit(1)
subprocess.run("command -v tailscaled >/dev/null 2>&1 || curl -fsSL https://tailscale.com/install.sh | sh", shell=True, check=True)
subprocess.Popen(
    ["tailscaled", "--tun=userspace-networking", "--socks5-server=localhost:1055", "--outbound-http-proxy-listen=localhost:1055"],
    stdout=open("/tmp/tailscaled.log", "ab"),
    stderr=subprocess.STDOUT,
    start_new_session=True,
)
time.sleep(2.5)
subprocess.run(["tailscale", "up", f"--authkey={key}", "--hostname=colab-tgrid-seg3", "--accept-routes", "--ssh"], check=True)
ip = subprocess.check_output(["tailscale", "ip", "-4"], text=True).strip()
print(f"TS_UP_IP:{ip}")
"""
    rc_ts, out_ts, err_ts = client.exec_python(session_name, ts_py, timeout=90.0, env_vars={"TS_KEY": authkey})
    if rc_ts == 0 and "TS_UP_IP:" in out_ts:
        log(f"Tailscale connected on Colab: {[l for l in out_ts.splitlines() if 'TS_UP_IP:' in l][-1]}")
        return True
    log(f"[warn] Tailscale setup failed (rc={rc_ts}): {err_ts}")
    return False


def run_cloud_pipeline(client: WslColabClient, args: argparse.Namespace) -> int:
    work_root = args.work_root
    remote_root = DEFAULT_REMOTE_ROOT
    pid_file = posixpath.join(work_root, "tgrid_job.pid")
    rc_file = posixpath.join(work_root, "tgrid_job.rc")
    log_file = posixpath.join(work_root, "tgrid_job.log")

    eff_epochs, eff_samples = resolve_preset_schedule(args)
    hf_tok, hf_src = resolve_hf_token(args.hf_token_file)
    log(
        f"Resolved preset={args.preset}: epochs={eff_epochs}, samples_per_epoch={eff_samples}, "
        f"fast_transfer={bool(args.fast_transfer)}, hf_token_present={bool(hf_tok)} ({hf_src})"
    )

    extra_sh_args: List[str] = [
        "--epochs", str(eff_epochs),
        "--qat-epochs", str(args.qat_epochs),
        "--stage-b-epochs", str(args.stage_b_epochs),
        "--stage-c-epochs", str(args.stage_c_epochs),
        "--samples-per-epoch", str(eff_samples),
    ]
    if args.batch_size > 0:
        extra_sh_args.extend(["--batch-size", str(args.batch_size)])
    if args.grad_accum > 0:
        extra_sh_args.extend(["--grad-accum", str(args.grad_accum)])

    restarts = 0
    final_rc = 1

    try:
        while True:
            # 1. Reuse, auto-recall, or spin up session
            sess_res = client.ensure_session(
                session_name=args.session,
                gpu=args.gpu,
                high_mem=args.high_mem,
                allow_create=True,
            )
            log(f"Session ready: {sess_res}")

            # 2. Optional interactive Drive mount, forward HF_TOKEN securely (chmod 600), & optional Tailscale
            if args.mount_drive and args.drive_sync_dir.startswith("/content/drive"):
                client.mount_drive(args.session, DEFAULT_DRIVE_MOUNT)
            if hf_tok:
                upload_hf_token_secure(client, args.session, hf_tok)
            if args.enable_tailscale:
                bootstrap_tailscale_on_colab(client, args.session)

            # 3. Upload lightweight source bundle (<5 MB) and unpack
            with tempfile.TemporaryDirectory(prefix="tgrid_colab_src_") as td:
                tar_p = Path(td) / "tgrid_src.tar.gz"
                n_files, n_bytes = build_lightweight_source_tarball(tar_p)
                log(f"Uploading lightweight source bundle ({n_files} files, {n_bytes/1024:.1f} KiB) ...")
                client.upload_file(args.session, tar_p, "/content/tgrid_src.tar.gz")

            unpack_py = f"""
import os, tarfile
from pathlib import Path
dst = Path({remote_root!r})
dst.mkdir(parents=True, exist_ok=True)
with tarfile.open("/content/tgrid_src.tar.gz", "r:gz") as tf:
    tf.extractall(dst)
sh = dst / "tools/microseg-train/run_colab_seg_v3.sh"
if sh.exists():
    os.chmod(sh, 0o755)
print("UNPACK_OK")
"""
            rc_u, out_u, err_u = client.exec_python(args.session, unpack_py, timeout=60.0)
            if rc_u != 0 or "UNPACK_OK" not in out_u:
                raise RuntimeError(f"Remote unpack failed (rc={rc_u}): {out_u}\n{err_u}")

            # 4. Launch detached training job inside tmux/nohup
            launch_py = build_remote_launcher_python(
                remote_root=remote_root,
                work_root=work_root,
                stage=args.stage,
                preset=args.preset,
                fast_transfer=args.fast_transfer,
                drive_sync_dir=args.drive_sync_dir,
                tailscale_sync=args.tailscale_sync,
                smoke_synthetic=args.smoke_synthetic,
                extra_args=extra_sh_args,
                pid_file=pid_file,
                rc_file=rc_file,
                log_file=log_file,
            )
            rc_l, out_l, err_l = client.exec_python(args.session, launch_py, timeout=60.0)
            if rc_l != 0 or "LAUNCH_STATUS:" not in out_l:
                raise RuntimeError(f"Detached job launch failed (rc={rc_l}): {out_l}\n{err_l}")
            log([ln for ln in out_l.splitlines() if "LAUNCH_STATUS:" in ln][-1])

            # 5. Active Jupyter Kernel Heartbeat Loop (defeats idle reclamation!)
            hb_py = build_heartbeat_python(
                work_root=work_root,
                drive_sync_dir=args.drive_sync_dir,
                pid_file=pid_file,
                rc_file=rc_file,
                log_file=log_file,
                tail_lines=args.tail_lines,
            )
            consecutive_failures = 0
            reclaimed_need_restart = False

            while True:
                time.sleep(args.heartbeat_sec)
                rc_h, out_h, err_h = client.exec_python(args.session, hb_py, timeout=60.0)
                hb_data: Optional[Dict[str, Any]] = None
                for ln in out_h.splitlines():
                    if ln.startswith("HEARTBEAT_JSON:"):
                        try:
                            hb_data = json.loads(ln[len("HEARTBEAT_JSON:") :])
                        except json.JSONDecodeError:
                            hb_data = None

                if rc_h != 0 or hb_data is None:
                    consecutive_failures += 1
                    log(
                        f"[warn] Heartbeat failed ({consecutive_failures}/{args.max_heartbeat_failures}, rc={rc_h}): "
                        f"{(err_h or out_h)[:240]}"
                    )
                    # Try immediate auto-recall of alive assignment
                    rec = client.recall_orphaned_session(args.session)
                    if rec.get("recalled"):
                        log("Session auto-recalled after heartbeat drop; retrying immediately.")
                        continue
                    if consecutive_failures >= args.max_heartbeat_failures:
                        if args.auto_restart_on_reclaim and restarts < args.max_restarts:
                            restarts += 1
                            reclaimed_need_restart = True
                            log(
                                f"[recover] Cloud runtime appears reclaimed (e.g. 12h limit). "
                                f"Starting resume attempt {restarts}/{args.max_restarts} ..."
                            )
                            break
                        raise RuntimeError("Colab runtime unreachable after max heartbeat retries.")
                    continue

                consecutive_failures = 0
                log(
                    f"HB ok ({hb_data['keepalive_ms']}ms) | alive={hb_data['pid_alive']} "
                    f"rc={hb_data['exit_code']} | GPU=[{hb_data['gpu']}] | "
                    f"disk_free={hb_data['disk_free_gb']}GB | shards_done={hb_data['done_shards']} "
                    f"({hb_data['latest_shard']}) | drive_synced={hb_data['drive_synced']}"
                )
                for tl in hb_data.get("log_tail", [])[-6:]:
                    print(f"    | {tl}", flush=True)

                if hb_data["exit_code"] is not None:
                    final_rc = int(hb_data["exit_code"])
                    log(f"Remote job finished with exit_code={final_rc}")
                    break
                if not hb_data["pid_alive"]:
                    log("[warn] Remote PID is no longer alive and no rc file found; treating as crash/reclaim.")
                    final_rc = 1
                    if args.auto_restart_on_reclaim and restarts < args.max_restarts:
                        restarts += 1
                        reclaimed_need_restart = True
                    break

            if reclaimed_need_restart:
                continue
            break

        # 6. Download compact final artifacts via WSL forward-slash `/mnt/...` paths
        if final_rc == 0 and args.download_artifacts:
            dl_root = Path(args.download_dir).resolve()
            remote_art = posixpath.join(work_root, "artifacts")
            dl_files = [
                "tgrid-seg-3.0.tgnn",
                "nn_parity_seg_v3_golden.bin",
                "train_log_seg_v3.json",
            ]
            if args.download_blind_bundle:
                dl_files.append("blind_eval_bundle_v3.tar.gz")
            if args.download_pt:
                dl_files.append("best.pt")
            for fname in dl_files:
                ok = client.download_file(
                    args.session,
                    posixpath.join(remote_art, fname),
                    dl_root / fname,
                )
                if ok:
                    log(f"Downloaded {fname} -> {dl_root / fname}")

        return final_rc
    finally:
        if args.stop_on_finish and (final_rc == 0 or args.stop_on_error):
            log(f"Tearing down Colab session '{args.session}' (--stop-on-finish) ...")
            teardown = client.stop_session(args.session)
            log(
                f"Teardown complete: stop_rc={teardown['stop_rc']} | "
                f"Active assignments={teardown['active_assignments']} | "
                f"Remaining CU={teardown['balance_cu']}"
            )
        elif args.stop_on_finish and final_rc != 0:
            log(
                f"Keeping Colab session '{args.session}' alive after error (final_rc={final_rc}) "
                f"for hot-fix & reuse (pass --stop-on-error or run --action stop to release)."
            )


def build_arg_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(
        description="Anti-reclamation resumable Google Colab orchestrator for TGrid-Seg 3.0"
    )
    ap.add_argument(
        "--action",
        choices=("run", "check-env", "status", "recall", "stop"),
        default="run",
        help="Action to perform (use check-env / --dry-run to validate locally with 0 GPU billing)",
    )
    ap.add_argument("--dry-run", action="store_true", help="Alias for --action check-env (0 GPU billing)")
    ap.add_argument("--check-env", action="store_true", help="Alias for --action check-env (0 GPU billing)")
    ap.add_argument("--wsl-distro", type=str, default=DEFAULT_WSL_DISTRO)
    ap.add_argument("--session", "-s", type=str, default="tgrid-seg3")
    ap.add_argument("--gpu", type=str, default="L4", choices=("T4", "L4", "A100", "H100", "G4"))
    ap.add_argument("--high-mem", action="store_true", help="Request high-RAM shape (A100/T4)")
    ap.add_argument(
        "--stage",
        type=str,
        default="all",
        choices=("all", "env", "build-blind", "train-teacher", "extract-shards", "train", "export", "verify"),
    )
    ap.add_argument(
        "--preset",
        type=str,
        default="full",
        choices=("fast", "full"),
        help="Training/corpus preset: fast (1 SSL teacher, 40 ep, 20k wins/ep) or full (dual SSL, 60 ep, 32k wins/ep)",
    )
    ap.add_argument(
        "--hf-token-file",
        type=str,
        default=str(DEFAULT_HF_TOKEN_FILE),
        help="Path to local HF token file (default: ~/.config/hf_token.env; never printed or bundled in tarball)",
    )
    ap.add_argument(
        "--fast-transfer",
        action="store_true",
        help="Opt-in HF_HUB_ENABLE_HF_TRANSFER=1 on Colab (default: 0 to avoid burst-429 on shared IPs)",
    )
    ap.add_argument("--work-root", type=str, default=DEFAULT_WORK_ROOT)
    ap.add_argument("--drive-sync-dir", type=str, default=DEFAULT_DRIVE_SYNC)
    ap.add_argument("--mount-drive", action="store_true", help="Run interactive `colab drivemount` (requires TTY; disabled by default for headless agent runs)")
    ap.add_argument("--tailscale-sync", type=str, default="", help=f"Optional rsync target over Tailscale (e.g. sager@{DEFAULT_TAILSCALE_PEER}:/mnt/c/...)")
    ap.add_argument("--enable-tailscale", action="store_true", help="Bootstrap userspace Tailscale on Colab")
    ap.add_argument("--heartbeat-sec", type=int, default=180, help="Active Jupyter kernel heartbeat interval in seconds (default: 180)")
    ap.add_argument("--max-heartbeat-failures", type=int, default=5)
    ap.add_argument("--tail-lines", type=int, default=20)
    ap.add_argument("--auto-restart-on-reclaim", action=argparse.BooleanOptionalAction, default=True)
    ap.add_argument("--max-restarts", type=int, default=3)
    ap.add_argument("--stop-on-finish", action=argparse.BooleanOptionalAction, default=True)
    ap.add_argument("--stop-on-error", action="store_true", default=False, help="Also release GPU session on non-zero exit/exception (default: keep alive for hot-fix reuse)")
    ap.add_argument("--download-artifacts", action=argparse.BooleanOptionalAction, default=True)
    ap.add_argument("--download-blind-bundle", action=argparse.BooleanOptionalAction, default=True, help="Also pull blind_eval_bundle_v3.tar.gz when present")
    ap.add_argument("--download-pt", action="store_true", help="Also pull best.pt checkpoint back locally")
    ap.add_argument("--download-dir", type=str, default=str(MICROSEG_DIR / "artifacts" / "seg3_colab"))
    ap.add_argument("--smoke-synthetic", action="store_true")
    ap.add_argument("--epochs", type=int, default=None, help="Override Stage 1 epochs (default: 40 fast / 60 full)")
    ap.add_argument("--qat-epochs", type=int, default=10)
    ap.add_argument("--stage-b-epochs", type=int, default=4)
    ap.add_argument("--stage-c-epochs", type=int, default=4)
    ap.add_argument("--batch-size", type=int, default=0)
    ap.add_argument("--grad-accum", type=int, default=0)
    ap.add_argument("--samples-per-epoch", type=int, default=None, help="Override windows/ep (default: 20000 fast / 32000 full)")
    ap.add_argument("--verbose", action="store_true")
    return ap


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = build_arg_parser().parse_args(argv)
    client = WslColabClient(wsl_distro=args.wsl_distro, verbose=args.verbose)

    if args.dry_run or args.check_env or args.action == "check-env":
        return run_check_env(client, args)
    if args.action == "status":
        print(json.dumps({"usage": client.check_usage(), "sessions": client.list_sessions()[1]}, indent=2))
        return 0
    if args.action == "recall":
        print(json.dumps(client.recall_orphaned_session(args.session), indent=2))
        return 0
    if args.action == "stop":
        print(json.dumps(client.stop_session(args.session), indent=2))
        return 0
    return run_cloud_pipeline(client, args)


if __name__ == "__main__":
    raise SystemExit(main())

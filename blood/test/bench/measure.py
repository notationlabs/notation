#!/usr/bin/env python3
"""Repeatable benchmark runner for the native Blood deploy engine.

Measures plan, first deploy (deploy1), deploy without changes (noop), and
destroy for 50, 200, and 800 resources on local SQLite and a fake cloud.
Reports CPU time (user + sys via wait4), peak RSS, State read/write counts,
and (when --alloc is passed) process-wide heap allocations via `blood profile --alloc`.
"""

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../.."))
DEFAULT_BIN = os.path.join(ROOT, "blood/.out/bench")
PHASES = ("deploy1", "plan", "noop", "destroy")


def run_with_rusage(cmd):
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    stdout, stderr = proc.communicate()
    # Use a helper that calls os.wait4 directly since Popen.communicate calls waitpid.
    raise RuntimeError("unreachable")


def spawn_rusage(cmd):
    """Run cmd and capture stdout, stderr, returncode, and child rusage via os.wait4."""
    r_out, w_out = os.pipe()
    r_err, w_err = os.pipe()
    pid = os.fork()
    if pid == 0:
        os.dup2(w_out, 1)
        os.dup2(w_err, 2)
        os.close(r_out)
        os.close(w_out)
        os.close(r_err)
        os.close(w_err)
        os.execvp(cmd[0], cmd)
    os.close(w_out)
    os.close(w_err)

    def read_all(fd):
        chunks = []
        while True:
            data = os.read(fd, 65536)
            if not data:
                break
            chunks.append(data)
        os.close(fd)
        return b"".join(chunks).decode("utf-8", errors="replace")

    out_text = read_all(r_out)
    err_text = read_all(r_err)
    _, status, ru = os.wait4(pid, 0)
    code = os.waitstatus_to_exitcode(status)
    # On macOS ru_maxrss is in bytes; on Linux it is in KiB.
    peak_mb = ru.ru_maxrss / (1024 * 1024) if sys.platform == "darwin" else ru.ru_maxrss / 1024
    return {
        "code": code,
        "stdout": out_text,
        "stderr": err_text,
        "user_ms": ru.ru_utime * 1000.0,
        "sys_ms": ru.ru_stime * 1000.0,
        "cpu_ms": (ru.ru_utime + ru.ru_stime) * 1000.0,
        "peak_rss_mb": peak_mb,
    }


def measure_alloc(bin_path, args):
    """Run blood profile --bin ... --alloc --json to get whole-process allocations."""
    cmd = ["blood", "profile", "--bin", bin_path, "--alloc", "--no-checksum", "--runs", "1", "--warmup", "0", "--json", "--", *args]
    res = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True)
    if res.returncode != 0:
        return None
    try:
        data = json.loads(res.stdout)
    except json.JSONDecodeError:
        return None
    return data


def extract_alloc(data):
    if not isinstance(data, dict):
        return None, None, None, None
    summary = data.get("summary") or {}
    alloc = data.get("alloc") or {}
    insns = summary.get("insns")
    allocs = alloc.get("heap_allocs") or summary.get("heap_allocs")
    heap_bytes = alloc.get("heap_bytes") or summary.get("heap_bytes")
    copies = alloc.get("buffer_copies") or summary.get("buffer_copies")
    return insns, allocs, heap_bytes, copies


def measure_size(bin_path, n, concurrency, with_alloc):
    tmpdir = tempfile.mkdtemp(prefix=f"notation-bench-{n}-")
    try:
        db = os.path.join(tmpdir, "workflows.db")
        rows = []
        for phase in PHASES:
            args = ["--phase", phase, "--n", str(n), "--concurrency", str(concurrency), "--db", db]
            snap = os.path.join(tmpdir, f"snap-{phase}.db")
            if with_alloc and os.path.exists(db):
                shutil.copy2(db, snap)
            res = spawn_rusage([bin_path, *args])
            if res["code"] != 0:
                print(f"ERROR n={n} phase={phase} code={res['code']}\n{res['stderr']}", file=sys.stderr)
                sys.exit(1)
            counts = json.loads(res["stdout"].strip())
            row = {
                "n": n,
                "phase": phase,
                "cpu_ms": round(res["cpu_ms"], 1),
                "user_ms": round(res["user_ms"], 1),
                "sys_ms": round(res["sys_ms"], 1),
                "elapsed_ms": round(counts["elapsed_ms"], 1),
                "peak_rss_mb": round(res["peak_rss_mb"], 1),
                "state_records_calls": counts["state_records_calls"],
                "records_loaded": counts["records_loaded"],
                "state_writes": counts["state_writes"],
                "state_removes": counts["state_removes"],
                "state_renews": counts["state_renews"],
                "cloud_creates": counts["cloud_creates"],
                "cloud_reads": counts["cloud_reads"],
                "cloud_updates": counts["cloud_updates"],
                "cloud_deletes": counts["cloud_deletes"],
                "main_heap_allocs": counts["main_heap_allocs"],
                "main_heap_bytes": counts["main_heap_bytes"],
                "main_buffer_copies": counts["main_buffer_copies"],
            }
            if with_alloc:
                alloc_db = os.path.join(tmpdir, f"alloc-{phase}.db")
                extra = ["--fresh"] if phase == "deploy1" else (["--from-db", snap] if os.path.exists(snap) else [])
                alloc_data = measure_alloc(
                    bin_path,
                    ["--phase", phase, "--n", str(n), "--concurrency", str(concurrency), "--db", alloc_db, *extra],
                )
                insns, allocs, heap_bytes, copies = extract_alloc(alloc_data)
                if insns is not None:
                    row["insns_m"] = round(insns / 1_000_000.0, 1)
                if allocs is not None:
                    row["allocs"] = allocs
                if heap_bytes is not None:
                    row["alloc_mb"] = round(heap_bytes / (1024 * 1024), 1)
                if copies is not None:
                    row["buf_copies"] = copies
            rows.append(row)
        return rows
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)


def print_row(r):
    alloc_str = ""
    if "allocs" in r:
        alloc_str = f" {r.get('insns_m', 0):>8.1f} {r['allocs']:>10} {r['alloc_mb']:>8.1f} {r.get('buf_copies', 0):>9}"
    print(
        f"{r['n']:>4} {r['phase']:<8} {r['cpu_ms']:>9.1f} {r['user_ms']:>8.1f} {r['sys_ms']:>7.1f} "
        f"{r['peak_rss_mb']:>6.1f} {r['state_records_calls']:>9} {r['records_loaded']:>9} "
        f"{r['state_writes']:>6} {r['state_removes']:>5} {r['state_renews']:>6}{alloc_str}",
        flush=True,
    )


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--bin", default=DEFAULT_BIN)
    parser.add_argument("--sizes", default="50,200,800")
    parser.add_argument("--concurrency", type=int, default=10)
    parser.add_argument("--alloc", action="store_true")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    sizes = [int(s) for s in args.sizes.split(",") if s]
    if not args.json:
        header = (
            f"{'N':>4} {'phase':<8} {'cpu_ms':>9} {'user_ms':>8} {'sys_ms':>7} "
            f"{'rss_mb':>6} {'rec_calls':>9} {'rec_load':>9} {'writes':>6} {'rem':>5} {'renews':>6}"
        )
        if args.alloc:
            header += f" {'insns_M':>8} {'allocs':>10} {'alloc_mb':>8} {'buf_copy':>9}"
        print(header, flush=True)
        print("-" * len(header), flush=True)

    all_rows = []
    for n in sizes:
        rows = measure_size(args.bin, n, args.concurrency, args.alloc)
        all_rows.extend(rows)
        if not args.json:
            for r in rows:
                print_row(r)

    if args.json:
        print(json.dumps(all_rows, indent=2), flush=True)


if __name__ == "__main__":
    main()

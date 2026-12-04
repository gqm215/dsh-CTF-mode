#!/usr/bin/env python3
"""Persistent arg-exec broker for the cli-layer plugin.

Protocol: length-prefixed JSON frames on stdin/stdout.

  request  {"v":1,"id":"...","op":"exec","binary":"tshark","argv":["-v"],
            "cwd":"/mnt/d/x","env":{"PATH":"..."},"timeoutMs":120000}
  request  {"id":"...","op":"cancel"}
  response {"op":"ready","v":1}
           {"id":"...","op":"stdout"|"stderr","data":"<base64>"}
           {"id":"...","op":"exit","code":0,"timeout":false,"cancelled":false}
           {"id":"...","op":"error","message":"..."}

The broker never parses a shell string: it execs [binary, *argv].
"""

import asyncio
import base64
import json
import os
import signal
import struct
import sys

VERSION = 1
MAX_CONCURRENCY = int(os.environ.get("CLI_BROKER_CONCURRENCY", "8"))
_running = {}
_cancelled = set()
_sem = None


def write_frame(payload):
    data = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    sys.stdout.buffer.write(struct.pack(">I", len(data)) + data)
    sys.stdout.buffer.flush()


async def read_frame(reader):
    head = await reader.readexactly(4)
    size = struct.unpack(">I", head)[0]
    if size > 64 * 1024 * 1024:
        raise ValueError("frame too large")
    body = await reader.readexactly(size)
    return json.loads(body)


def kill_group(proc):
    try:
        os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        pass


async def pump(reader, request_id, op):
    while True:
        chunk = await reader.read(65536)
        if not chunk:
            return
        write_frame({"id": request_id, "op": op, "data": base64.b64encode(chunk).decode("ascii")})


async def run_exec(request):
    request_id = request.get("id")
    if request_id in _cancelled:
        _cancelled.discard(request_id)
        write_frame({"id": request_id, "op": "exit", "code": None, "timeout": False, "cancelled": True})
        return

    binary = request.get("binary")
    argv = [str(value) for value in (request.get("argv") or [])]
    cwd = request.get("cwd") or None
    env = dict(os.environ)
    for key, value in (request.get("env") or {}).items():
        env[str(key)] = str(value)
    timeout_ms = request.get("timeoutMs") or 0

    async with _sem:
        task = asyncio.current_task()
        _running[request_id] = task
        proc = None
        pumps = []
        timed_out = False
        cancelled = False
        code = None
        error = None
        try:
            if request_id in _cancelled:
                _cancelled.discard(request_id)
                cancelled = True
                return
            proc = await asyncio.create_subprocess_exec(
                str(binary),
                *argv,
                cwd=cwd,
                env=env,
                stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                start_new_session=True,
            )
            pumps = [
                asyncio.create_task(pump(proc.stdout, request_id, "stdout")),
                asyncio.create_task(pump(proc.stderr, request_id, "stderr")),
            ]
            if timeout_ms:
                try:
                    code = await asyncio.wait_for(proc.wait(), timeout_ms / 1000.0)
                except asyncio.TimeoutError:
                    timed_out = True
                    kill_group(proc)
                    code = await proc.wait()
            else:
                code = await proc.wait()
        except asyncio.CancelledError:
            cancelled = True
            if proc is not None:
                kill_group(proc)
                try:
                    code = await proc.wait()
                except Exception:  # noqa: BLE001
                    code = None
        except Exception as exc:  # noqa: BLE001
            error = exc
        finally:
            if pumps:
                await asyncio.gather(*pumps, return_exceptions=True)
            _running.pop(request_id, None)
            _cancelled.discard(request_id)
            if error is not None:
                write_frame({"id": request_id, "op": "error", "message": str(error)})
            else:
                write_frame(
                    {
                        "id": request_id,
                        "op": "exit",
                        "code": code if isinstance(code, int) else None,
                        "timeout": timed_out,
                        "cancelled": cancelled,
                    }
                )


async def cancel(request_id):
    task = _running.get(request_id)
    if task is not None:
        task.cancel()
    else:
        _cancelled.add(request_id)


async def main():
    global _sem
    _sem = asyncio.Semaphore(MAX_CONCURRENCY)
    loop = asyncio.get_running_loop()
    reader = asyncio.StreamReader()
    protocol = asyncio.StreamReaderProtocol(reader)
    await loop.connect_read_pipe(lambda: protocol, sys.stdin.buffer)
    write_frame({"op": "ready", "v": VERSION})
    while True:
        try:
            request = await read_frame(reader)
        except (asyncio.IncompleteReadError, ConnectionError, ValueError):
            break
        op = request.get("op")
        if op == "exec":
            asyncio.create_task(run_exec(request))
        elif op == "cancel":
            await cancel(request.get("id"))
    for task in list(_running.values()):
        task.cancel()
    await asyncio.sleep(0.05)


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass

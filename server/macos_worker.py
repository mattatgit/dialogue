"""Transient launchd jobs and private, single-use worker leases (trusted macOS projects)."""
import array
import fcntl
import hashlib
import hmac
import json
import os
from pathlib import Path
import plistlib
import re
import secrets
import select
import signal
import socket
import subprocess
import sys
import time

PYTHON = sys.executable
HELPER = str(Path(__file__).resolve())
DOMAIN = "gui/" + str(os.getuid())
ID = re.compile(r"dialogue-worker-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.scope\Z")


def label(job):
    namespace = hashlib.sha256(os.fsencode(job.parent)).hexdigest()[:16]
    return "studio.idealogue.dialogue." + namespace + "." + job.name[len("dialogue-worker-"):-6]


def launch(*args, pass_fds=()):
    return subprocess.run(["/bin/launchctl", *args], capture_output=True,
                          text=True, timeout=5, pass_fds=pass_fds)


def registered(job):
    result = launch("print", DOMAIN + "/" + label(job))
    if result.returncode:
        if "Could not find service" in result.stderr:
            return False
        raise RuntimeError("Cannot inspect launchd registration: " + result.stderr.strip())
    match = re.search(r"^\s*path = (.+)$", result.stdout, re.MULTILINE)
    if not match or match[1] != str(job / "job.plist"):
        raise RuntimeError("Foreign launchd registration; refusing removal: " + label(job))
    return True


def retire(job):
    if registered(job):
        result = launch("bootout", DOMAIN + "/" + label(job))
        if result.returncode and registered(job):
            raise RuntimeError("Could not unload " + label(job))
    # PGID is observation only. A stale number can delay admission, never signal.
    owner = job / "owner"
    group = int(owner.read_text()) if owner.exists() else None
    deadline = time.monotonic() + 4
    while True:
        groups = subprocess.check_output(["/bin/ps", "-axo", "pgid="]).split() if group else []
        if (not group or str(group).encode() not in groups) and not registered(job):
            break
        if time.monotonic() >= deadline:
            raise RuntimeError("Could not verify release of " + label(job))
        time.sleep(.025)
    for name in ("lease", "nonce", "owner", "owner.tmp", "payload", "job.plist"):
        (job / name).unlink(missing_ok=True)
    job.rmdir()


def locked(job, action):
    if not ID.fullmatch(job.name):
        raise ValueError("Invalid worker identity")
    try:
        fd = os.open(job, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    except FileNotFoundError:
        return
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        # A bridge or an earlier reconciler may have retired this directory.
        if not job.exists() or not os.path.samestat(os.fstat(fd), job.stat()):
            return
        if os.fstat(fd).st_uid != os.getuid() or os.fstat(fd).st_mode & 0o077:
            raise RuntimeError("Untrusted worker directory")
        return action(job, fd)
    finally:
        os.close(fd)


def receive_exact(conn, count):
    data = bytearray()
    while len(data) < count:
        chunk = conn.recv(min(count - len(data), 65536))
        if not chunk:
            raise EOFError("Incomplete worker request")
        data.extend(chunk)
    return data


def accept_job(server, token, width):
    deadline = time.monotonic() + 4
    while time.monotonic() < deadline:
        server.settimeout(max(.01, deadline - time.monotonic()))
        conn, _ = server.accept()
        fds = array.array("i")
        try:
            conn.settimeout(.5)
            msg, anc, flags, _ = conn.recvmsg(32, socket.CMSG_SPACE(8 * fds.itemsize))
            for level, kind, data in anc:
                if (level, kind) == (socket.SOL_SOCKET, socket.SCM_RIGHTS):
                    fds.frombytes(data)
            if flags & socket.MSG_CTRUNC or not hmac.compare_digest(msg, token) or len(fds) != width:
                conn.close()
                continue
            length = int.from_bytes(receive_exact(conn, 4), "big")
            if length > 8 * 1024 * 1024:
                raise ValueError("Worker request is too large")
            spec = json.loads(receive_exact(conn, length))
            pid = os.fork()
            if pid == 0:
                try:
                    copies = [fcntl.fcntl(fd, fcntl.F_DUPFD, 32) for fd in fds]
                    for index, fd in enumerate(copies):
                        os.dup2(fd, index, inheritable=True)
                    os.closerange(width, max(copies) + 1)
                    os.chdir(spec["cwd"])
                    os.execvpe(spec["bin"], [spec["bin"], *spec["args"]], spec["env"])
                except BaseException as error:
                    os.write(2, (str(error) + "\n").encode())
                    os._exit(126)
            conn.settimeout(None)
            return conn, pid
        except (OSError, EOFError, ValueError):
            conn.close()
        finally:
            for fd in fds:
                os.close(fd)
    raise TimeoutError("Worker lease was not claimed")


def own(job, width):
    os.chdir(job)  # Relative Unix socket name fits Darwin's sockaddr_un.
    if os.getpgrp() != os.getpid():
        raise RuntimeError("launchd owner did not receive its own process group")
    (job / "owner.tmp").write_text(str(os.getpgrp()))
    (job / "owner.tmp").replace(job / "owner")
    token = (job / "nonce").read_bytes()
    (job / "nonce").unlink()
    with socket.socket(socket.AF_UNIX) as server:
        server.bind("lease")
        server.listen(2)
        lease, pid = accept_job(server, token, width)
    with lease:
        (job / "payload").write_text(str(pid))
        lease.sendall(b"+")
        while not select.select([lease], [], [], .035)[0]:
            finished, status = os.waitpid(pid, os.WNOHANG)
            if finished:
                lease.sendall(str(os.waitstatus_to_exitcode(status)).encode() + b"\n")
                return
        # Lease EOF: returning exits the launchd job and reclaims its group.


def bridge(job, fd, width):
    # Node owns the other end of this descriptor. No payload receives the lease.
    request = socket.socket(fileno=width)
    with request.makefile("rb") as reader:
        spec = reader.readline(8 * 1024 * 1024 + 1)
    if not spec.endswith(b"\n") or len(spec) > 8 * 1024 * 1024:
        return 125
    token = secrets.token_bytes(32)
    (job / "nonce").write_bytes(token)
    plist = job / "job.plist"
    plist.write_bytes(plistlib.dumps(dict(Label=label(job), ProgramArguments=[
        PYTHON, "-I", "-B", HELPER, "owner", str(job.parent), job.name, str(width)],
        RunAtLoad=True, KeepAlive=False, AbandonProcessGroup=False, ExitTimeOut=1)))
    # Preserve the directory lock during bootstrap even if the bridge dies.
    result = launch("bootstrap", DOMAIN, str(plist), pass_fds=(fd,))
    if result.returncode:
        raise RuntimeError("Could not bootstrap worker: " + result.stderr.strip())
    os.chdir(job)
    with socket.socket(socket.AF_UNIX) as conn:
        deadline = time.monotonic() + 4
        while True:
            if select.select([request], [], [], 0)[0]:
                return 143
            try:
                conn.connect("lease")
                break
            except (ConnectionRefusedError, FileNotFoundError):
                if time.monotonic() >= deadline:
                    raise TimeoutError("Worker owner did not start")
                time.sleep(.01)
        rights = array.array("i", range(width))
        conn.sendmsg([token], [(socket.SOL_SOCKET, socket.SCM_RIGHTS, rights)])
        conn.sendall(len(spec).to_bytes(4, "big") + spec)
        if conn.recv(1) != b"+":
            raise RuntimeError("Worker owner refused admission")
        for index in range(width):
            os.close(index)
        if request in select.select([conn, request], [], [])[0]:
            return 143
        with conn.makefile("rb") as stream:
            status = stream.readline(16)
        return int(status) if status else 125


def main():
    os.umask(0o077)
    role, root, *args = sys.argv[1:]
    root = Path(root)
    if role == "recover":
        if not args and launch("print", DOMAIN).returncode:
            raise RuntimeError("Dialogue requires a logged-in user's GUI launchd domain")
        jobs = [root / args[0]] if args else [p for p in root.iterdir() if p.name.startswith("dialogue-worker-")]
        for job in jobs:
            locked(job, lambda path, _: retire(path))
        return 0
    ident, count = args
    width = int(count)
    if not ID.fullmatch(ident) or width not in (3, 4, 5):
        raise ValueError("Invalid worker spec")
    job = root / ident
    if role == "owner":
        own(job, width)
    elif role == "bridge":
        def run(path, lock):
            try:
                return bridge(path, lock, width)
            finally:
                retire(path)
        code = locked(job, run)
        if code is None:
            return 125
        if code < 0:
            if -code not in (signal.SIGKILL, signal.SIGSTOP):
                signal.signal(-code, signal.SIG_DFL)
            os.kill(os.getpid(), -code)
        return code
    else:
        raise ValueError("Unknown helper role")
    return 0


if __name__ == "__main__":
    sys.exit(main())

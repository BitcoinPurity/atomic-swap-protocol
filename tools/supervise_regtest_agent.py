"""Foreground supervision of a user-controlled local regtest recovery agent."""
import argparse
import fcntl
import json
import math
import os
import signal
import stat
import subprocess
import sys
import threading
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--agent', required=True)
    parser.add_argument('--agent-arg', action='append', default=[])
    parser.add_argument('--config', required=True)
    parser.add_argument('--restart-delay', type=float, default=1)
    parser.add_argument('--max-restarts', type=int, default=10)
    args = parser.parse_args()
    stop = threading.Event()
    child = None
    lock = None
    handlers = {}

    def emit(event, **fields):
        print(json.dumps({'event':event, **fields}), flush=True)

    try:
        agent, config = Path(args.agent), Path(args.config)
        if not agent.is_absolute() or not config.is_absolute():
            raise RuntimeError('agent and config paths must be absolute')
        if not agent.is_file() or not os.access(agent, os.X_OK):
            raise RuntimeError('agent executable unavailable')
        if (not math.isfinite(args.restart_delay) or not .05 <= args.restart_delay <= 60
                or not 0 <= args.max_restarts <= 100):
            raise RuntimeError('invalid restart limits')
        with config.open('rb') as source:
            raw = source.read(64 * 1024 + 1)
        if len(raw) > 64 * 1024:
            raise RuntimeError('agent config too large')
        try:
            data = json.loads(raw)
        except (ValueError, UnicodeError):
            raise RuntimeError('invalid agent config') from None
        if not isinstance(data, dict) or not isinstance(data.get('journal_path'), str):
            raise RuntimeError('journal path required')
        journal = Path(data['journal_path'])
        if not journal.is_absolute() or not journal.is_file():
            raise RuntimeError('existing absolute journal path required')
        journal = journal.resolve(strict=True)
        lock_path = journal.with_name(journal.name + '.supervisor.lock')
        flags = os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW | os.O_CLOEXEC
        lock = os.fdopen(os.open(lock_path, flags, 0o600), 'rb+')
        info = os.fstat(lock.fileno())
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid()
                or stat.S_IMODE(info.st_mode) & 0o077):
            raise RuntimeError('supervisor lock must be a private owned regular file')
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError('journal already supervised') from None
        for signum in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
            handlers[signum] = signal.signal(signum, lambda *_: stop.set())
        restarts = 0
        while not stop.is_set():
            with config.open('rb') as source:
                if source.read(64 * 1024 + 1) != raw:
                    raise RuntimeError('agent config changed; restart requires local review')
            child = subprocess.Popen([str(agent), *args.agent_arg, '--config', str(config)])
            emit('agent_started', pid=child.pid, restarts=restarts)
            while child.poll() is None and not stop.wait(.1):
                pass
            if stop.is_set():
                if child.poll() is None:
                    child.terminate()
                    try:
                        child.wait(timeout=10)
                    except subprocess.TimeoutExpired:
                        child.kill()
                        child.wait()
                emit('stopped', pid=child.pid)
                return 0
            code = child.wait()
            emit('agent_exited', pid=child.pid, exit_code=code, restarts=restarts)
            if code == 0:
                return 0
            if restarts >= args.max_restarts:
                emit('restart_budget_exhausted', restarts=restarts)
                return 1
            restarts += 1
            emit('restarting', restarts=restarts, delay_seconds=args.restart_delay)
            if stop.wait(args.restart_delay):
                emit('stopped')
                return 0
        return 0
    except (OSError, RuntimeError) as error:
        if isinstance(error, RuntimeError):
            message = str(error)
        else:
            message = 'supervisor file or process unavailable'
        print('supervisor failed: ' + message, file=sys.stderr)
        return 1
    finally:
        if child is not None and child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=10)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
        if lock is not None:
            lock.close()
        for signum, handler in handlers.items():
            signal.signal(signum, handler)


if __name__ == '__main__':
    raise SystemExit(main())

"""local_bitbake: detached, sandboxed Yocto builds with digest-mode failure summaries. Stdlib only.

This is the one niu-local tool that is NOT read-only: bitbake writes tmp/, sstate and downloads and runs recipe code.
The write surface is stated and enforced by a bubblewrap sandbox (read-only / and project; writable build_dir, the
project's write_dirs and the host's extra_write_dirs only; secrets and host IPC masked); argv is built only from validated values and never goes through a shell with caller input.

Job state lives in files under <state>/bitbake/<project-key>/<job-id>/; the job's lifecycle and progress are also mirrored
into the events DB as a synthetic local run for niu-dash (session id = job id; only validated names and counters, see
_dash). The detached runner holds flock()s for the whole build, so locks cannot go stale and jobs survive an MCP server
restart.
"""
import collections
import fcntl
import glob as globmod
import hashlib
import ipaddress
import json
import os
import re
import secrets
import select
import shlex
import shutil
import signal
import socket
import stat
import subprocess
import sys
import time
from pathlib import Path

import niu_events as ne
import niu_ollama as no
import niu_runs as nr

WS = no.WS
SHARED = no.SHARED

RE_TARGET = re.compile(r"(virtual/)?[a-z0-9][a-z0-9+._-]{0,99}")
RE_TASK = re.compile(r"[a-z][a-z0-9_]{0,40}")
RE_MACHINE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}")
RE_JOB = re.compile(r"bb-[0-9]{8}-[0-9]{6}-[0-9a-f]{6}")
RE_RUNNING_NAME = re.compile(r"[a-z0-9][a-z0-9+._-]{0,99}:do_[a-z0-9_]{1,60}")
RE_RECIPE = re.compile(r"[A-Za-z0-9][A-Za-z0-9+._-]{0,99}")
RE_DOTASK = re.compile(r"do_[a-z0-9_]{1,60}")
RE_LOGPATH = re.compile(r".*/temp/log\.do_[a-z0-9_]{1,60}(\.[0-9]+)?")
INIT_NAMES = ("oe-init-build-env", "init-build-env")
PASSTHROUGH_FIXED = {"http_proxy", "https_proxy", "no_proxy", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY", "all_proxy",
                     "SSH_AUTH_SOCK"}
ACTIVE = ("starting", "running")

# Constant: caller values are only positional parameters, never parsed by the shell.
SCRIPT = '''cd -- "$1" || exit 97
if [ -n "$3" ]; then . "$2" "$3" >/dev/null || exit 98; else . "$2" >/dev/null || exit 98; fi
shift 3
exec bitbake "$@"
'''

DEFAULT_HOST = {
    "sandbox": "bwrap",
    "extra_write_dirs": [],
    "hide_paths": ["~/.claude", "~/.config/gh", "~/.config/glab-cli", "~/.docker", "~/.aws", "~/.kube", "~/.gnupg",
                   "~/.local/share/keyrings", "~/.password-store", "~/.Xauthority", "~/.ICEauthority"],
    "private_domains": ["internal", "lan", "local", "corp", "intranet", "home.arpa", "ts.net"],
    "public_hosts": ["github.com", "gitlab.com", "git.yoctoproject.org", "downloads.yoctoproject.org", "git.openembedded.org",
                     "sourceware.org", "ftp.gnu.org", "kernel.org", "git.kernel.org", "cdn.kernel.org", "sourceforge.net",
                     "pypi.org", "files.pythonhosted.org", "crates.io", "static.crates.io", "proxy.golang.org"],
    "env_passthrough": ["http_proxy", "https_proxy", "no_proxy", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "SSH_AUTH_SOCK"],
    "nice": 19, "ionice_class": 2, "ionice_level": 7,
    "max_hours_cap": 48, "single_build_per_machine": True, "min_free_gb": 50,
    "keep_jobs": 20, "console_cap_mb": 64, "cancel_grace_s": [60, 30, 10],
    "dash_events": True, "heartbeat_s": 300,
}
IDENTITY_REFRESH_S = 6 * 3600  # re-send the run's identity so a build longer than the dashboard window keeps its name
GTLDS = {"com", "net", "org", "io", "dev", "app", "cloud", "info", "biz", "edu", "gov", "mil", "int", "xyz", "tech", "online",
         "site", "store", "co"}
EXAMPLE = ('{"version": 1, "init_script": "layers/poky/oe-init-build-env", "build_dir": "build", "machine": "qemux86-64", '
           '"targets": ["core-image-minimal"], "tasks": ["build", "fetch"]}')


class BitbakeError(Exception):
    pass


# ---------- small helpers ----------

def state_root():
    return no.db_path().parent / "bitbake"


def _mkdirs(p):
    p = Path(p)
    if not p.is_dir():
        p.mkdir(parents=True, exist_ok=True, mode=0o700)
    return p


def _write_json(path, obj):
    """Atomic: temp file (0600, O_NOFOLLOW) + os.replace."""
    path = Path(path)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW | getattr(os, "O_CLOEXEC", 0), 0o600)
    try:
        os.write(fd, json.dumps(obj, indent=1).encode())
    finally:
        os.close(fd)
    os.replace(tmp, path)


def _read_bytes(path, limit=1 << 20):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | getattr(os, "O_CLOEXEC", 0))
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise OSError("not a regular file")
        return os.read(fd, limit)
    finally:
        os.close(fd)


def _read_json(path):
    try:
        v = json.loads(_read_bytes(path))
        return v if isinstance(v, dict) else {}
    except (OSError, ValueError):
        return {}


def _dur(s):
    s = int(max(0, s))
    h, m = s // 3600, (s % 3600) // 60
    return f"{h}h{m:02d}m" if h else (f"{m}m{s % 60:02d}s" if m else f"{s}s")


def _pid_start(pid):
    """Field 22 of /proc/<pid>/stat (start time in clock ticks); None when the process is gone."""
    try:
        raw = Path(f"/proc/{int(pid)}/stat").read_text()
        return int(raw[raw.rindex(")") + 2:].split()[19])
    except (OSError, ValueError, IndexError):
        return None


def _proc_wall_start(pid):
    st = _pid_start(pid)
    if st is None:
        return None
    try:
        btime = next(int(l.split()[1]) for l in Path("/proc/stat").read_text().splitlines() if l.startswith("btime"))
    except (OSError, StopIteration, ValueError, IndexError):
        return None
    return btime + st / os.sysconf("SC_CLK_TCK")


def _within(p, parent):
    p, parent = Path(p), Path(parent)
    return p == parent or parent in p.parents


# ---------- configuration ----------

def project_root(cwd):
    domain, project, d = no.locate(str(cwd))
    if not domain or domain == "(workspace)" or not project or not d:
        raise BitbakeError("run this from inside a project folder (not the workspace or a domain root)")
    root = Path(d)
    if not ((root / ".claude").is_dir() or (root / ".git").exists()):
        raise BitbakeError("this folder is not a project (needs .claude/ or .git); run claude-init first")
    return root.resolve()


def _num(v, name, lo, hi, integer=False):
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        raise BitbakeError(f"{name} must be a number")
    if not lo <= v <= hi:
        raise BitbakeError(f"{name} must be between {lo} and {hi}")
    return int(v) if integer else v


def _norm_task(t):
    t = str(t)
    t = t[3:] if t.startswith("do_") else t
    if not RE_TASK.fullmatch(t):
        raise BitbakeError(f"task {t[:40]!r} does not match ^[a-z][a-z0-9_]{{0,40}}$")
    return t


MAX_WRITE_DIRS = 8
VCS_NAMES = (".git", ".claude", ".repo", ".hg", ".svn")  # never writable from the sandbox, wherever they sit in the project


def _vcs_inside(d, depth=3, limit=20000):
    """First VCS / tool-config entry (VCS_NAMES) within `depth` levels below d (lstat only, symlinks not followed), else None.
    Deeper ones are build artifacts (bitbake's git checkouts under tmp/work) and are not looked for."""
    stack, n = [(str(d), 1)], 0
    while stack:
        p, dep = stack.pop()
        try:
            it = os.scandir(p)
        except OSError:
            continue
        with it:
            for e in it:
                n += 1
                if n > limit:
                    return None
                if e.name in VCS_NAMES:
                    return e.path
                try:
                    if dep < depth and e.is_dir(follow_symlinks=False):
                        stack.append((e.path, dep + 1))
                except OSError:
                    pass
    return None


def _project_write_dir(rr, value, name, must_exist):
    """A project-relative folder the sandbox binds writable (build_dir, write_dirs): resolved, inside the project and not
    its root, not in or above any .git/.claude/.repo, not guard-protected, holding no VCS / tool-config entry near its top."""
    if not isinstance(value, str) or not value or value.startswith("/") or "\x00" in value:
        raise BitbakeError(f"{name} must be a relative path inside the project")
    real = Path(os.path.realpath(rr / value))
    if real == rr or not _within(real, rr):
        raise BitbakeError(f"{name} must be a folder inside the project (not the project root): {value[:80]}")
    if any(part in VCS_NAMES for part in real.relative_to(rr).parts):
        raise BitbakeError(f"{name} must not be under .git, .claude or .repo: {value[:80]}")
    if not no.guard_allows(real, rr):
        raise BitbakeError(f"{name} is protected by the workspace guard: {value[:80]}")
    if real.exists() and not real.is_dir():
        raise BitbakeError(f"{name} is not a directory: {value[:80]}")
    if must_exist and not real.is_dir():
        raise BitbakeError(f"{name} is not an existing directory: {value[:80]}")
    if real.is_dir():
        hit = _vcs_inside(real)
        if hit:
            raise BitbakeError(f"{name} contains {Path(hit).relative_to(rr)}; a sandboxed build must not be able to "
                               f"write a repository or tool config: pick a folder without one: {value[:80]}")
    return real


def load_project_config(root):
    root = Path(root)
    rr = Path(os.path.realpath(root))
    path = root / ".claude" / "bitbake.json"
    if not path.exists() and not path.is_symlink():
        raise BitbakeError(f"not configured: create .claude/bitbake.json, for example {EXAMPLE}")
    if not _within(os.path.realpath(path), rr):
        raise BitbakeError("not configured: .claude/bitbake.json must be a file inside the project")
    try:
        raw = json.loads(path.read_bytes()[:65536])
    except (OSError, ValueError) as e:
        raise BitbakeError(f"invalid .claude/bitbake.json: {str(e)[:100]}")
    if not isinstance(raw, dict) or raw.get("version") != 1:
        raise BitbakeError("invalid .claude/bitbake.json: version must be 1")
    notes = []
    # init script
    init = raw.get("init_script")
    if not isinstance(init, str) or not init or "\x00" in init:
        raise BitbakeError("init_script is required (for example layers/poky/oe-init-build-env)")
    init_real = Path(os.path.realpath(rr / init))
    if not _within(init_real, rr) or init_real == rr:
        raise BitbakeError("init_script must be inside the project")
    if not init_real.is_file():
        raise BitbakeError("init_script is not a regular file")
    if init_real.name not in INIT_NAMES:
        raise BitbakeError("init_script basename must be oe-init-build-env or init-build-env")
    if not no.guard_allows(init_real, rr):
        raise BitbakeError("init_script is protected by the workspace guard")
    # build dir (may not exist yet: the runner creates it before the sandbox binds it writable)
    bd_real = _project_write_dir(rr, raw.get("build_dir", "build"), "build_dir", must_exist=False)
    rel = bd_real.relative_to(rr)
    wds = raw.get("write_dirs", [])
    if not isinstance(wds, list) or len(wds) > MAX_WRITE_DIRS:
        raise BitbakeError(f"write_dirs must be a list of at most {MAX_WRITE_DIRS} project-relative folders")
    write_dirs = []
    for w in wds:
        w = str(_project_write_dir(rr, w, "write_dirs entry", must_exist=True))
        if w not in write_dirs:
            write_dirs.append(w)
    try:
        ig = subprocess.run(["git", "-C", str(rr), "check-ignore", "-q", "--", str(rel)], capture_output=True, timeout=10)
        if ig.returncode == 1:
            notes.append("build_dir is not git-ignored")
    except (OSError, subprocess.TimeoutExpired):
        pass
    out = {"init_script": str(init_real), "init_takes_build_dir": bool(raw.get("init_takes_build_dir", True)),
           "build_dir": str(bd_real), "write_dirs": write_dirs, "machine": None, "distro": None}
    for k in ("machine", "distro"):
        v = raw.get(k)
        if v is not None:
            if not isinstance(v, str) or not RE_MACHINE.fullmatch(v):
                raise BitbakeError(f"{k} must match ^[A-Za-z0-9][A-Za-z0-9_-]{{0,63}}$")
            out[k] = v
    targets = raw.get("targets", [])
    if not isinstance(targets, list) or not all(isinstance(t, str) and RE_TARGET.fullmatch(t) for t in targets):
        raise BitbakeError("targets must be a list of recipe names (^(virtual/)?[a-z0-9][a-z0-9+._-]{0,99}$)")
    out["targets"] = targets
    out["allow_any_recipe"] = bool(raw.get("allow_any_recipe", False))
    tasks = raw.get("tasks", [])
    if not isinstance(tasks, list):
        raise BitbakeError("tasks must be a list")
    out["tasks"] = sorted({_norm_task(t) for t in tasks})
    out["allow_force"] = bool(raw.get("allow_force", False))
    out["max_hours"] = _num(raw.get("max_hours", 12), "max_hours", 0, 1e6)
    if out["max_hours"] <= 0:
        raise BitbakeError("max_hours must be greater than 0")
    cpus = os.cpu_count() or 1
    for k in ("bb_number_threads", "parallel_make"):
        v = raw.get(k, cpus)
        out[k] = max(1, min(int(_num(v, k, 1, 1e6)), cpus))
    out["network"] = bool(raw.get("network", True))
    out["notes"] = notes
    return out


def _test_mode():
    """Test hooks (NIU_BITBAKE_HOST_CONFIG, NIU_BITBAKE_HEARTBEAT_S) count only with an isolated events DB (NIU_EVENTS_DB)."""
    return bool(os.environ.get("NIU_EVENTS_DB"))


def host_config_path():
    if os.environ.get("NIU_BITBAKE_HOST_CONFIG") and _test_mode():
        return Path(os.environ["NIU_BITBAKE_HOST_CONFIG"])
    p = SHARED / "bitbake-host.json"
    return p if p.exists() else SHARED / "bitbake-host.template.json"


def _check_extra_dirs(dirs):
    state = state_root().parent
    home = Path(os.path.expanduser("~")).resolve()
    out = []
    for d in dirs:
        if not isinstance(d, str) or not d.startswith("/"):
            raise BitbakeError("extra_write_dirs entries must be absolute paths")
        p = Path(os.path.realpath(d))
        if not p.is_dir():
            raise BitbakeError(f"extra_write_dirs entry is not an existing directory: {d[:80]}")
        rel = p.relative_to(home).parts if _within(p, home) and p != home else ()
        if (p == Path("/") or _within(home, p) or _within(WS, p) or _within(p, WS) or _within(p, state) or _within(state, p)
                or (rel and (rel[0].startswith(".") or rel[0] == "bin"))):
            raise BitbakeError(f"extra_write_dirs entry not allowed (root, home or above, ~/.* or ~/bin, workspace or niu state): {d[:80]}")
        out.append(str(p))
    return out


def load_host_config():
    hc = json.loads(json.dumps(DEFAULT_HOST))
    p = host_config_path()
    if p.exists():
        try:
            raw = json.loads(p.read_text())
        except (OSError, ValueError) as e:
            raise BitbakeError(f"invalid host config {p.name}: {str(e)[:100]}")
        if not isinstance(raw, dict):
            raise BitbakeError(f"invalid host config {p.name}")
        hc.update({k: v for k, v in raw.items() if k in DEFAULT_HOST})
    if hc["sandbox"] not in ("bwrap", "none"):
        raise BitbakeError('host config: sandbox must be "bwrap" or "none"')
    for k in ("extra_write_dirs", "hide_paths", "private_domains", "public_hosts", "env_passthrough"):
        if not isinstance(hc[k], list) or not all(isinstance(x, str) for x in hc[k]):
            raise BitbakeError(f"host config: {k} must be a list of strings")
    hc["extra_write_dirs"] = _check_extra_dirs(hc["extra_write_dirs"])
    for k, lo, hi in (("nice", 0, 19), ("ionice_class", 1, 3), ("ionice_level", 0, 7), ("max_hours_cap", 0.001, 10000),
                      ("min_free_gb", 0, 1e6), ("keep_jobs", 1, 1000), ("console_cap_mb", 1, 4096)):
        hc[k] = _num(hc[k], k, lo, hi)
    g = hc["cancel_grace_s"]
    if not (isinstance(g, list) and len(g) == 3 and all(isinstance(x, (int, float)) and not isinstance(x, bool) and 0 <= x <= 3600 for x in g)):
        raise BitbakeError("host config: cancel_grace_s must be three numbers")
    hc["single_build_per_machine"] = bool(hc["single_build_per_machine"])
    # at most 600 s: always well under the dashboard's 1800 s stale rule
    hc["heartbeat_s"] = _num(hc["heartbeat_s"], "heartbeat_s", 120, 600, integer=True)
    hc["dash_events"] = bool(hc["dash_events"])
    hc["_source"] = p.name
    return hc


# ---------- the build command ----------

def check_request(pcfg, target, task, force, keep_going):
    """Validate a start request against the project config. Returns (target, task|None)."""
    if not isinstance(target, str) or not RE_TARGET.fullmatch(target):
        raise BitbakeError("target must match ^(virtual/)?[a-z0-9][a-z0-9+._-]{0,99}$")
    if target not in pcfg["targets"] and not pcfg["allow_any_recipe"]:
        raise BitbakeError(f"target {target} is not in the project's allowlist ({', '.join(pcfg['targets']) or 'empty'})")
    if task in ("", None):
        task = None
    else:
        task = _norm_task(task)
        if task not in pcfg["tasks"]:
            raise BitbakeError(f"task {task} is not in the project's task allowlist ({', '.join(pcfg['tasks']) or 'empty'})")
    if force:
        if not task:
            raise BitbakeError("force (-f) needs a task")
        if not pcfg["allow_force"]:
            raise BitbakeError("force (-f) is not enabled for this project (allow_force)")
    return target, task


def bitbake_args(target, task, force, keep_going):
    a = []
    if keep_going:
        a.append("-k")
    if task:
        a += ["-c", task]
        if force:
            a.append("-f")
    return a + [target]


def _env(pcfg, hcfg):
    home = os.environ.get("HOME") or os.path.expanduser("~")
    try:
        import getpass
        user = os.environ.get("USER") or getpass.getuser()
    except Exception:  # noqa: BLE001
        user = os.environ.get("USER") or "user"
    env = {"HOME": home, "USER": user, "LOGNAME": os.environ.get("LOGNAME") or user, "PATH": "/usr/local/bin:/usr/bin:/bin",
           "LANG": "C.UTF-8", "LC_ALL": "C.UTF-8", "TERM": "dumb", "SHELL": "/bin/bash",
           "PYTHONDONTWRITEBYTECODE": "1"}  # layers are read-only in the sandbox: no __pycache__ attempts
    passthrough = ["BB_NUMBER_THREADS", "PARALLEL_MAKE"]
    if pcfg.get("machine"):
        env["MACHINE"] = pcfg["machine"]
        passthrough.append("MACHINE")
    if pcfg.get("distro"):
        env["DISTRO"] = pcfg["distro"]
        passthrough.append("DISTRO")
    env["BB_NUMBER_THREADS"] = str(pcfg["bb_number_threads"])
    env["PARALLEL_MAKE"] = f"-j {pcfg['parallel_make']}"
    if not pcfg["network"]:
        env["BB_NO_NETWORK"] = "1"
        passthrough.append("BB_NO_NETWORK")
    env["BB_ENV_PASSTHROUGH_ADDITIONS"] = " ".join(passthrough)
    for k in hcfg.get("env_passthrough", []):
        if k in PASSTHROUGH_FIXED and k in os.environ:
            env[k] = os.environ[k]
    return env


SOCKET_ROOTS = ("/run", "/var/run")
SOCKET_SKIP = ("/run/media", "/var/run/media")  # removable media mounts: never walked
SOCKET_EXPLICIT = ("/run/docker.sock", "/var/run/docker.sock", "/run/containerd/containerd.sock", "/var/run/containerd/containerd.sock",
                   "/run/podman/podman.sock", "/var/run/podman/podman.sock", "/run/dbus/system_bus_socket",
                   "/var/run/dbus/system_bus_socket", "/run/snapd.socket", "/run/snapd-snap.socket")
# Name-resolution sockets left reachable: glibc's nss-resolve (systemd-resolved's varlink API) and nscd answer lookups
# only, and a host whose nsswitch.conf resolves through them (no reachable stub resolver) has no DNS without them.
RESOLVER_SOCKETS = ("/run/systemd/resolve/io.systemd.Resolve", "/run/nscd/socket")


def _is_sock(p):
    try:
        return stat.S_ISSOCK(os.lstat(p).st_mode)
    except OSError:
        return False


def _real_parent(p):
    """p with its parent directory resolved (the last component, a socket, is never a symlink here)."""
    return os.path.join(os.path.realpath(os.path.dirname(p)), os.path.basename(p))


def _writable(pcfg, hcfg):
    """The folders bound writable into the sandbox: build_dir, the project's write_dirs, the host's extra_write_dirs."""
    out = [pcfg["build_dir"]] if pcfg.get("build_dir") else []
    return out + list(pcfg.get("write_dirs", [])) + list(hcfg.get("extra_write_dirs", []))


def _mask_refused(p, root, writable):
    """A mask that would hide / , the project, a folder above it, or a writable folder (or one above it): never applied."""
    p = os.path.realpath(p)
    return p == "/" or _within(root, p) or any(_within(w, p) for w in writable)


def _runtime_dirs(keep=()):
    """This user's runtime dirs (session D-Bus, user docker/podman, keyrings): masked with a tmpfs. A symlinked
    XDG_RUNTIME_DIR is resolved; a dir that is /, $HOME or above it, or holds a folder in `keep`, is never masked."""
    home = os.path.realpath(os.path.expanduser("~"))
    out = []
    for d in (f"/run/user/{os.getuid()}", os.environ.get("XDG_RUNTIME_DIR") or ""):
        if not d.startswith("/") or "\x00" in d:
            continue
        d = os.path.realpath(d)
        if not os.path.isdir(d) or d == "/" or _within(home, d) or any(_within(k, d) for k in keep):
            continue
        if d not in out:
            out.append(d)
    return out


def host_sockets(skip=(), max_depth=6, limit=20000):
    """Unix sockets under /run and /var/run (bounded walk: lstat only, symlinks never followed, other mounts and /run/media
    not entered), plus well-known daemon sockets (docker, containerd, podman, system D-Bus). Paths under `skip` are left
    out. Sorted, de-duplicated."""
    found, seen, count = set(), set(), 0
    skip = [os.path.realpath(s) for s in skip]
    for top in SOCKET_ROOTS:
        if os.path.islink(top) or not os.path.isdir(top):
            continue  # /var/run -> /run: walked once, through the real path
        try:
            dev = os.lstat(top).st_dev
        except OSError:
            continue
        stack = [(top, 0)]
        while stack and count < limit:
            d, depth = stack.pop()
            if d in seen or d in SOCKET_SKIP or any(_within(d, s) for s in skip):
                continue
            seen.add(d)
            try:
                it = os.scandir(d)
            except OSError:
                continue
            with it:
                for e in it:
                    count += 1
                    if count >= limit:
                        break
                    try:
                        st = e.stat(follow_symlinks=False)
                    except OSError:
                        continue
                    if stat.S_ISSOCK(st.st_mode):
                        found.add(e.path)
                    elif stat.S_ISDIR(st.st_mode) and depth < max_depth and st.st_dev == dev:
                        stack.append((e.path, depth + 1))
    for p in SOCKET_EXPLICIT + RESOLVER_SOCKETS:  # resolver sockets too, so a truncated walk never leaves them open with network off
        if _is_sock(p):
            found.add(_real_parent(p))  # bwrap cannot mount on a path through a symlink (/var/run -> /run)
    return sorted(p for p in found if not any(_within(p, s) for s in skip))


def _ssh_agent_socket(pcfg, hcfg):
    """SSH_AUTH_SOCK as passed into the build (network on only): an absolute path to a socket, or None."""
    p = os.environ.get("SSH_AUTH_SOCK", "")
    if not pcfg.get("network", True) or "SSH_AUTH_SOCK" not in hcfg.get("env_passthrough", []):
        return None
    if not p.startswith("/") or "\x00" in p or not _is_sock(p):
        return None
    return _real_parent(p)


def sandbox_args(root, pcfg, hcfg, masks):
    """bubblewrap arguments (pure apart from existence checks and the /run socket walk). masks: [("dir"|"file", path) | path].
    The project is bound READ-ONLY; only build_dir, the project's write_dirs and the host's extra_write_dirs are writable,
    so a build cannot plant hooks, git config, .mcp.json, CLAUDE.md or anything else that runs later outside the sandbox.
    Order matters: the workspace tmpfs, then the read-only project, then the writable folders; masks come last."""
    root = str(root)
    writable = _writable(pcfg, hcfg)
    a = ["--die-with-parent", "--unshare-pid", "--unshare-ipc", "--new-session"]
    if not pcfg.get("network", True):
        a.append("--unshare-net")  # no network at all; also cuts abstract unix sockets (X11, some D-Bus)
    a += ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp",
          "--tmpfs", str(WS), "--ro-bind", root, root]
    for d in writable:
        if os.path.isdir(d):  # the runner creates build_dir first; a missing one fails the build visibly
            a += ["--bind", d, d]
    # host IPC: the user's runtime dirs (session D-Bus, rootless docker/podman) and every unix socket under /run
    # (docker.sock, containerd, system D-Bus, ...). /run itself stays (resolv.conf points into it).
    rdirs = _runtime_dirs(keep=[root, *writable])
    for d in rdirs:
        a += ["--tmpfs", d]
    ssh = _ssh_agent_socket(pcfg, hcfg)
    if ssh and any(_within(ssh, d) for d in rdirs):
        a += ["--ro-bind", ssh, ssh]  # the agent socket, for ssh fetches; nothing else from the runtime dir
    # resolver sockets stay reachable only with network on: with network off they would be a DNS exfiltration channel
    resolver = {_real_parent(r) for r in RESOLVER_SOCKETS} if pcfg.get("network", True) else set()
    for s in host_sockets(skip=rdirs):
        if s != ssh and s not in resolver:
            a += ["--ro-bind", "/dev/null", s]

    def mask(kind, p):
        if _mask_refused(p, root, writable):
            return
        if kind == "dir":
            a.extend(["--tmpfs", p])
        else:
            a.extend(["--ro-bind", "/dev/null", p])
    state = str(state_root().parent)
    if os.path.isdir(state):
        mask("dir", state)
    for h in hcfg.get("hide_paths", []):
        p = os.path.expanduser(h)
        if os.path.isdir(p):
            mask("dir", p)
        elif os.path.isfile(p):
            mask("file", p)
    for m in masks or []:
        if isinstance(m, (tuple, list)):
            mask(m[0], str(m[1]))
        elif os.path.isdir(m):
            mask("dir", str(m))
        elif os.path.exists(m):
            mask("file", str(m))
    a += ["--chdir", root]
    return a


def build_command(root, pcfg, hcfg, target, task, force, keep_going, masks=None):
    """Pure: (argv, env). `masks` (optional, from compute_masks) is expanded by the runner, not at start."""
    if pcfg["max_hours"] > hcfg["max_hours_cap"]:
        raise BitbakeError(f"max_hours {pcfg['max_hours']} is above the host cap {hcfg['max_hours_cap']}")
    target, task = check_request(pcfg, target, task, force, keep_going)
    env = _env(pcfg, hcfg)
    argv = ["ionice", "-c", str(hcfg["ionice_class"]), "-n", str(hcfg["ionice_level"]), "nice", "-n", str(hcfg["nice"])]
    if hcfg["sandbox"] == "bwrap":
        argv += ["bwrap", *sandbox_args(root, pcfg, hcfg, masks or []), "--clearenv"]
        for k, v in env.items():
            argv += ["--setenv", k, v]
        argv.append("--")
    build = pcfg["build_dir"] if pcfg["init_takes_build_dir"] else ""
    argv += ["/bin/bash", "--noprofile", "--norc", "-c", SCRIPT, "niu-bitbake", str(root), pcfg["init_script"], build,
             *bitbake_args(target, task, force, keep_going)]
    return argv, env


ENV_SKIP = (".example", ".sample", ".template", ".dist")


def compute_masks(root, pcfg, hcfg, limit=200_000):
    """Runner-time mask list [(kind, path)] and notes: endpoint key files, .env files, protected-paths entries."""
    root = Path(os.path.realpath(root))
    masks, notes = [], []
    try:
        for ep in no.load_config().get("endpoints", {}).values():
            kf = ep.get("api_key_file")
            if kf:
                p = os.path.expanduser(kf)
                if os.path.isfile(p):
                    masks.append(("file", p))
    except (OSError, ValueError):
        pass
    # build output, downloads and sstate are not walked (huge, and written by the build anyway)
    skip = {os.path.realpath(pcfg["build_dir"]), str(root / ".git"), *(os.path.realpath(w) for w in pcfg.get("write_dirs", []))}
    seen = 0
    for dp, dns, fns in os.walk(root, followlinks=False):
        dns[:] = [d for d in dns if os.path.join(dp, d) not in skip and not os.path.islink(os.path.join(dp, d))]
        for fn in fns:
            seen += 1
            if re.fullmatch(r"\.env(\..+)?", fn) and not fn.endswith(ENV_SKIP) and os.path.isfile(os.path.join(dp, fn)):
                masks.append(("file", os.path.join(dp, fn)))
        seen += len(dns)
        if seen > limit:
            notes.append(f"mask walk stopped after {limit} entries; files created later or deeper are not masked")
            break
    pp = root / ".claude" / "protected-paths"
    if pp.is_file():
        for line in pp.read_text(errors="replace").splitlines():
            line = line.split("#", 1)[0].strip()
            line = line[2:] if line.startswith("./") else line
            line = line.rstrip("/")
            if not line or line.startswith("/") or ".." in Path(line).parts:
                continue
            for m in globmod.glob(str(root / line), recursive=True):
                if os.path.islink(m):
                    # hide what the link shows, wherever it points: mask its resolved target (bwrap cannot mount
                    # through an absolute symlink, it resolves those against its own setup root)
                    t = os.path.realpath(m)
                    if os.path.isdir(t):
                        masks.append(("dir", t))
                    elif os.path.exists(t):
                        masks.append(("file", t))
                    else:
                        notes.append("a protected-paths symlink has no target and is not masked")
                    continue
                if not _within(os.path.realpath(m), root):
                    continue
                if os.path.isdir(m):
                    masks.append(("dir", m))
                elif os.path.isfile(m):
                    masks.append(("file", m))
    # de-duplicate, keep order; a masked directory covers its contents. Never mask /, the project or a folder above it,
    # or a writable folder or one above it (a protected-paths symlink may point anywhere): note it instead.
    out, seen_p = [], set()
    writable = _writable(pcfg, hcfg)
    for k, p in masks:
        if p in seen_p:
            continue
        seen_p.add(p)
        if _mask_refused(p, str(root), writable):
            notes.append("a protected path resolves to /, the project, a writable folder or a folder above one; it is not masked")
            continue
        out.append((k, p))
    return out, notes


_PROBE_TTL = 3600


def probe_bwrap(force=False):
    cache = state_root() / "bwrap-probe.json"
    c = _read_json(cache)
    if not force and c and time.time() - c.get("ts", 0) < _PROBE_TTL:
        return bool(c.get("ok")), c.get("err", "")
    exe = shutil.which("bwrap")
    ok, err = False, "bwrap is not installed (apt install bubblewrap)"
    if exe:
        try:
            r = subprocess.run([exe, "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--unshare-pid", "--die-with-parent", "true"],
                               capture_output=True, text=True, timeout=20)
            ok = r.returncode == 0
            err = "" if ok else f"bwrap probe failed ({(r.stderr or '').strip()[:120]}); unprivileged user namespaces may be disabled"
        except (OSError, subprocess.TimeoutExpired) as e:
            err = f"bwrap probe failed: {str(e)[:100]}"
    try:
        _mkdirs(state_root())
        _write_json(cache, {"ts": time.time(), "ok": ok, "err": err})
    except OSError:
        pass
    return ok, err


# ---------- job store ----------

def project_key(root):
    return hashlib.sha256(os.path.realpath(root).encode()).hexdigest()[:16]


def project_dir(root):
    return state_root() / project_key(root)


def new_job_id():
    return f"bb-{time.strftime('%Y%m%d-%H%M%S')}-{secrets.token_hex(3)}"


def _job_order(d, name):
    """Sort key: job.json "created"; for an unreadable job, the second encoded in the id. The random suffix only breaks
    exact ties, so two jobs started in the same second keep their real order."""
    c = _read_job(d / name).get("created")
    if isinstance(c, (int, float)) and not isinstance(c, bool):
        return (float(c), name)
    try:
        return (time.mktime(time.strptime(name[3:18], "%Y%m%d-%H%M%S")), name)
    except (ValueError, OverflowError):
        return (0.0, name)


def _jobs(root):
    """Job ids of this project, oldest first (by creation time, not by name)."""
    d = project_dir(root)
    try:
        names = [n for n in os.listdir(d) if RE_JOB.fullmatch(n) and (d / n).is_dir() and not (d / n).is_symlink()]
    except OSError:
        return []
    return sorted(names, key=lambda n: _job_order(d, n))


def _job_dir(root, job_id):
    if job_id is None:
        ids = _jobs(root)
        if not ids:
            raise BitbakeError("no bitbake job for this project yet")
        job_id = ids[-1]
    if not isinstance(job_id, str) or not RE_JOB.fullmatch(job_id):
        raise BitbakeError("job_id must look like bb-YYYYMMDD-HHMMSS-xxxxxx")
    d = project_dir(root) / job_id
    if not d.is_dir() or d.is_symlink():
        raise BitbakeError(f"unknown job {job_id} for this project")
    return d


def _read_job(d):
    return _read_json(Path(d) / "job.json")


def _update_job(d, **kw):
    j = _read_job(d)
    j.update(kw)
    _write_json(Path(d) / "job.json", j)
    return j


def _open_lock(path):
    fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | getattr(os, "O_CLOEXEC", 0), 0o600)
    return fd


def _try_lock(path):
    """fd holding LOCK_EX, or None if somebody else holds it."""
    fd = _open_lock(path)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return fd
    except OSError:
        os.close(fd)
        return None


def _cleanup_orphans(job, hcfg=None):
    """sandbox none: kill a bitbake server this job left behind in its build dir (identified by bitbake.lock)."""
    if job.get("sandbox") != "none" or not job.get("build_dir"):
        return
    bd = Path(job["build_dir"])
    try:
        pid = int(_read_bytes(bd / "bitbake.lock", 64).split()[0])
    except (OSError, ValueError, IndexError):
        return
    try:
        if not _within(os.readlink(f"/proc/{pid}/cwd"), bd):
            return
    except OSError:
        return
    started = _proc_wall_start(pid)
    if started is not None and job.get("started") and started < job["started"] - 5:
        return  # older than the job: not ours
    for sig, wait in ((signal.SIGTERM, 10), (signal.SIGKILL, 2)):
        try:
            os.kill(pid, sig)
        except OSError:
            return
        end = time.time() + wait
        while time.time() < end:
            if _pid_start(pid) is None:
                return
            time.sleep(0.2)


def reconcile(root):
    """Mark starting/running jobs without a live runner as lost (the project flock is the liveness proof)."""
    active = [i for i in _jobs(root) if _read_job(project_dir(root) / i).get("state") in ACTIVE]
    if not active:
        return
    fd = _try_lock(project_dir(root) / "lock")
    if fd is None:
        return  # a runner holds it: the active job is alive
    try:
        for i in active:
            d = project_dir(root) / i
            j = _read_job(d)
            if j.get("state") in ACTIVE:
                j = _update_job(d, state="lost", ended=time.time(), summary_state="none")
                _dash(None, i, root, "SessionEnd", summary="lost")
                _cleanup_orphans(j)
    finally:
        os.close(fd)


def _prune(root, keep):
    done = [i for i in _jobs(root) if _read_job(project_dir(root) / i).get("state") not in ACTIVE]
    for i in done[:max(0, len(done) - int(keep))]:
        shutil.rmtree(project_dir(root) / i, ignore_errors=True)


def _progress(d):
    return _read_json(Path(d) / "progress.json")


def facts_text(job, prog=None):
    prog = prog or {}
    bits = [f"{job.get('id')}: target {job.get('target')}" + (f" task {job.get('task')}" if job.get("task") else ""),
            f"state {job.get('state')}"]
    if job.get("exit") is not None:
        bits.append(f"exit {job['exit']}")
    dur = job.get("duration")
    if dur is None and job.get("started") and job.get("state") in ACTIVE:
        dur = time.time() - job["started"]
    if dur is not None:
        bits.append(_dur(dur))
    if prog.get("total"):
        bits.append(f"tasks {prog.get('done', 0)} of {prog['total']}")
    if prog.get("errors") is not None:
        bits.append(f"{prog.get('errors', 0)} errors, {prog.get('warnings', 0)} warnings")
    return ", ".join(bits)


# ---------- start / status / cancel / summary ----------

def _free_space_check(build_dir, min_gb):
    p = Path(build_dir)
    while not p.exists() and p != p.parent:
        p = p.parent
    free = shutil.disk_usage(p).free / (1 << 30)
    if free < min_gb:
        raise BitbakeError(f"low disk: {free:.0f} GiB free on the build dir's filesystem, host min_free_gb is {min_gb}")


def _probe_build_lock(build_dir):
    lk = Path(build_dir) / "bitbake.lock"
    try:
        fd = os.open(lk, os.O_RDWR | os.O_NOFOLLOW | getattr(os, "O_CLOEXEC", 0))
    except OSError:
        return
    try:
        try:
            fcntl.lockf(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise BitbakeError("build dir is locked by another bitbake (bitbake.lock); stop it first")
        fcntl.lockf(fd, fcntl.LOCK_UN)
    finally:
        os.close(fd)


def _busy_message(root):
    for i in reversed(_jobs(root)):
        if _read_job(project_dir(root) / i).get("state") in ACTIVE:
            return f"busy: job {i} is running"
    return "busy: another build is running on this machine"


def _runner_cmd(job_dir, lock_fd):
    return [sys.executable, str(SHARED / "bin" / "niu-bitbake"), "_run", f"--job-dir={job_dir}", f"--lock-fd={lock_fd}"]


def start(root, target, task=None, force=False, keep_going=False, focus=None):
    root = Path(root)
    pcfg, hcfg = load_project_config(root), load_host_config()
    target, task = check_request(pcfg, target, task, force, keep_going)
    argv, _env_ = build_command(root, pcfg, hcfg, target, task, force, keep_going)
    if hcfg["sandbox"] == "bwrap":
        ok, err = probe_bwrap()
        if not ok:
            raise BitbakeError(err)
    display = shlex.join(["bitbake", *bitbake_args(target, task, force, keep_going), str(pcfg["init_script"])])
    try:
        nr.guard_check(display, root)
    except nr.RunError as e:
        raise BitbakeError(str(e))
    _free_space_check(pcfg["build_dir"], hcfg["min_free_gb"])
    _probe_build_lock(pcfg["build_dir"])
    reconcile(root)
    pdir = _mkdirs(project_dir(root))
    (pdir / "project.txt").write_text(os.path.realpath(root) + "\n")
    fds = []
    try:
        pfd = _try_lock(pdir / "lock")
        if pfd is None:
            raise BitbakeError(_busy_message(root))
        fds.append(pfd)
        mfd = None
        if hcfg["single_build_per_machine"]:
            mfd = _try_lock(_mkdirs(state_root()) / "machine.lock")
            if mfd is None:
                raise BitbakeError(_busy_message(root))
            fds.append(mfd)
        _prune(root, hcfg["keep_jobs"] - 1)
        job_id = new_job_id()
        jd = pdir / job_id
        os.mkdir(jd, 0o700)
        job = {"id": job_id, "state": "starting", "project": os.path.realpath(root), "target": target, "task": task,
               "force": bool(force), "keep_going": bool(keep_going), "focus": (focus or "")[:300], "created": time.time(),
               "sandbox": hcfg["sandbox"], "build_dir": pcfg["build_dir"], "uid": os.getuid(), "summary_state": "none",
               "display": "bitbake " + shlex.join(bitbake_args(target, task, force, keep_going)), "notes": pcfg["notes"]}
        _write_json(jd / "job.json", job)
        # inside the caller's open local_bitbake_start call, so niu-dash parents the run to it; closed before Popen
        _dash(hcfg, job_id, root, "SessionStart", summary=_identity(target, task))
        env = dict(os.environ)
        env.pop("NIU_BITBAKE_MACHINE_FD", None)
        if mfd is not None:
            env["NIU_BITBAKE_MACHINE_FD"] = str(mfd)
        try:
            subprocess.Popen(_runner_cmd(jd, pfd), start_new_session=True, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL, close_fds=True, pass_fds=tuple(fds), env=env)
        except OSError as e:
            _update_job(jd, state="failed", ended=time.time(), notes=[f"runner could not start: {e}"])
            _dash(hcfg, job_id, root, "SessionEnd", summary="failed")
            raise BitbakeError(f"runner could not start: {e}")
        return {"job_id": job_id, "state": "starting", "sandbox": hcfg["sandbox"], "notes": pcfg["notes"]}
    finally:
        for fd in fds:
            os.close(fd)


def _job_view(d):
    j = _read_job(d)
    p = _progress(d)
    dur = j.get("duration")
    if dur is None and j.get("started"):
        dur = (j.get("ended") or time.time()) - j["started"]
    return {"job_id": j.get("id"), "state": j.get("state"), "target": j.get("target"), "task": j.get("task"),
            "sandbox": j.get("sandbox"), "exit": j.get("exit"), "duration_s": round(dur) if dur is not None else None,
            "progress": {k: p.get(k) for k in ("done", "total", "errors", "warnings", "running")} if p else None,
            "summary_state": j.get("summary_state"), "facts": facts_text(j, p), "cancelling": (Path(d) / "cancel.request").exists(),
            "notes": j.get("notes", [])}


def status(root, job_id=None):
    root = Path(root)
    out = {"configured": True, "project": root.name}
    try:
        pcfg = load_project_config(root)
    except BitbakeError as e:
        out.update({"configured": False, "error": str(e)})
        pcfg = None
    if pcfg:
        out.update({"targets": pcfg["targets"], "tasks": pcfg["tasks"], "allow_any_recipe": pcfg["allow_any_recipe"],
                    "allow_force": pcfg["allow_force"], "network": pcfg["network"], "max_hours": pcfg["max_hours"]})
    try:
        out["sandbox"] = load_host_config()["sandbox"]
    except BitbakeError as e:
        out["host_config_error"] = str(e)
    reconcile(root)
    try:
        out["job"] = _job_view(_job_dir(root, job_id))
    except BitbakeError as e:
        if job_id:
            raise
        out["job"] = None
        out["message"] = str(e)
    return out


def cancel(root, job_id):
    root = Path(root)
    if not job_id:
        raise BitbakeError("job_id is required")
    reconcile(root)
    d = _job_dir(root, job_id)
    j = _read_job(d)
    if j.get("state") != "running":
        raise BitbakeError(f"job {j.get('id')} is {j.get('state')}, not running" + ("; retry in a moment" if j.get("state") == "starting" else ""))
    pid = j.get("pid")
    if not isinstance(pid, int) or _pid_start(pid) != j.get("pid_start"):
        raise BitbakeError("runner process not found (pid mismatch); status will show lost")
    fd = os.open(d / "cancel.request", os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    os.close(fd)
    try:
        os.kill(pid, signal.SIGTERM)
    except OSError as e:
        raise BitbakeError(f"could not signal the runner: {e}")
    return {"job_id": j["id"], "state": "cancelling"}


def _ollama_timeout():
    try:
        return int(no.load_config().get("timeouts", {}).get("bitbake", 240))
    except (OSError, ValueError):
        return 240


def _agent_summary(root, job_id, focus=None, timeout=None):
    """Run `niu-agent bitbake` (digest mode) and return its result dict; raises BitbakeError."""
    timeout = timeout or (_ollama_timeout() + 30)
    cmd = [sys.executable, str(SHARED / "bin" / "niu-agent"), "bitbake", f"--job={job_id}", "--json", f"--cwd={root}"]
    if focus:
        cmd.append(f"--focus={focus[:300]}")
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        raise BitbakeError(f"summary timed out after {timeout}s")
    except OSError as e:
        raise BitbakeError(f"niu-agent could not start: {e}")
    try:
        res = json.loads(r.stdout)
    except ValueError:
        raise BitbakeError(f"niu-agent gave no result (exit {r.returncode}): {(r.stderr or '').strip()[-160:]}")
    if not isinstance(res, dict):
        raise BitbakeError("niu-agent gave an unexpected result")
    return res


def _store_summary(d, res):
    keep = {k: res.get(k) for k in ("ok", "answer", "notes", "endpoint", "label", "model", "mode", "seconds", "redactions", "commands")}
    keep["generated"] = time.time()
    _write_json(Path(d) / "summary.json", keep)
    _update_job(d, summary_state="ok" if res.get("ok") else "failed")
    return keep


def summary(root, job_id=None, refresh=False, focus=None):
    root = Path(root)
    reconcile(root)
    d = _job_dir(root, job_id)
    j = _read_job(d)
    prog = _progress(d)
    base = {"job_id": j.get("id"), "state": j.get("state"), "facts": facts_text(j, prog), "sandbox": j.get("sandbox")}
    if j.get("state") in ACTIVE:
        return {**base, "summary_state": "none", "message": "job is still running; use local_bitbake_status"}
    stored = _read_json(d / "summary.json")
    if j.get("state") == "succeeded" and not refresh:
        return {**base, "summary_state": "ok", "summary": None, "message": "build succeeded; no failure summary"}
    if stored.get("ok") and not refresh and not focus:
        return {**base, "summary_state": "ok", "summary": stored}
    if j.get("state") == "succeeded" and not stored:
        pass  # refresh on a success: digest of the console
    try:
        res = _agent_summary(root, j["id"], focus)
    except BitbakeError as e:
        _update_job(d, summary_state="failed")
        return {**base, "summary_state": "failed", "message": f"summary unavailable: {e}; retry with refresh=true"}
    keep = _store_summary(d, res)
    if not res.get("ok"):
        return {**base, "summary_state": "failed", "summary": keep,
                "message": "summary unavailable: " + "; ".join(str(n) for n in res.get("notes", []))[:300] + "; retry with refresh=true"}
    return {**base, "summary_state": "ok", "summary": keep}


# ---------- console parsing ----------

RE_LOGFILE = re.compile(r"^ERROR: Logfile of failure stored in: (/\S+)$")
RE_TASKFAIL = re.compile(r"^ERROR: (?:mc:[\w-]+:)?Task \((?:mc:[\w-]+:)?(/\S+\.bb(?:append)?):(do_[a-z0-9_]+)\) failed with exit code '(\d+)'")
RE_RUNTASK = re.compile(r"Running (?:setscene )?task (\d+) of (\d+) \((?:mc:[\w-]+:)?(/\S+?\.bb(?:append)?):(do_[a-z0-9_]+)\)")
RE_SUMMARY = re.compile(r"^(?:NOTE: )?Summary: (?:\d+ tasks? failed:|There were \d+ (?:ERROR|WARNING) messages?)")
RE_SUMTASK = re.compile(r"^\s+(?:mc:[\w-]+:)?(/\S+\.bb(?:append)?):(do_[a-z0-9_]+)\s*$")


def _recipe_of(bbpath):
    n = os.path.basename(bbpath)
    n = re.sub(r"\.bb(append)?$", "", n)
    n = re.sub(r"_[^_]*$", "", n)
    return n if RE_RECIPE.fullmatch(n) else "[unrecognised]"


def _task_of(t):
    return t if RE_DOTASK.fullmatch(t or "") else "[unrecognised]"


def _tail_lines(path, max_bytes):
    """(lines, truncated) of the last max_bytes of a file; read with O_NOFOLLOW."""
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            raise OSError("not a regular file")
        trunc = st.st_size > max_bytes
        if trunc:
            os.lseek(fd, st.st_size - max_bytes, os.SEEK_SET)
        chunks, left = [], max_bytes
        while left > 0:
            b = os.read(fd, min(1 << 20, left))
            if not b:
                break
            chunks.append(b)
            left -= len(b)
    finally:
        os.close(fd)
    text = b"".join(chunks).decode("utf-8", errors="replace")
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    if trunc and lines:
        lines = lines[1:]
    return [nr.strip_ansi(l) for l in lines], trunc


def _parse_lines(lines):
    failed, logfiles, pending = [], [], None
    prog = {"done": 0, "total": 0}
    errors = warnings = 0
    summary_block, parse_errors, providers, err_lines, warn_lines = [], [], [], [], []
    i = 0
    while i < len(lines):
        l = lines[i]
        m = RE_RUNTASK.search(l)
        if m:
            prog = {"done": int(m.group(1)), "total": int(m.group(2))}
        if l.startswith("ERROR:"):
            errors += 1
            err_lines.append(l)
            m = RE_LOGFILE.match(l)
            if m:
                logfiles.append(m.group(1))
                pending = m.group(1)
            m = RE_TASKFAIL.match(l)
            if m:
                failed.append({"recipe": _recipe_of(m.group(1)), "task": _task_of(m.group(2)), "exit": int(m.group(3)), "logfile": pending})
                pending = None
            if "ParseError" in l:
                parse_errors.append(l)
            if "Nothing PROVIDES" in l:
                providers.append(l)
        elif l.startswith("WARNING:"):
            warnings += 1
            warn_lines.append(l)
        if RE_SUMMARY.match(l):
            summary_block.append(l)
            j = i + 1
            while j < len(lines) and RE_SUMTASK.match(lines[j]) and len(summary_block) < 40:
                summary_block.append(lines[j])
                j += 1
            i = j - 1
        i += 1
    return {"failed": failed, "progress": prog, "errors": errors, "warnings": warnings, "logfiles": logfiles,
            "summary": summary_block, "parse_errors": parse_errors, "nothing_provides": providers,
            "error_lines": err_lines, "warning_lines": warn_lines}


def parse_console(path, max_bytes):
    try:
        lines, trunc = _tail_lines(path, max_bytes)
    except OSError:
        return {"failed": [], "progress": {"done": 0, "total": 0}, "errors": 0, "warnings": 0, "logfiles": [], "summary": [],
                "parse_errors": [], "nothing_provides": [], "error_lines": [], "warning_lines": [], "lines": [], "truncated": False}
    r = _parse_lines(lines)
    r["lines"], r["truncated"] = lines, trunc
    return r


# ---------- host redaction ----------

_NETS = [ipaddress.ip_network(n) for n in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10", "169.254.0.0/16",
                                           "fc00::/7", "fe80::/10")]
RE_SRC_PARAM = re.compile(r"(;(?:user|pswd|password|passwd)=)[^;\s'\"<>]+", re.I)
RE_URL = re.compile(r"(?P<s>[A-Za-z][A-Za-z0-9+.-]{1,20}://)(?P<u>(?:\[REDACTED[^\]\s]*\]|[^/\s@'\"<>\[\]]{0,128})@)?"
                    r"(?P<h>\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9._-]{1,253})")
RE_SCP = re.compile(r"(?<![\w.@-])(?P<u>[A-Za-z0-9._-]{1,64})@(?P<h>[A-Za-z0-9][A-Za-z0-9.-]{0,252}):(?!//)")
RE_EMAIL = re.compile(r"(?<![\w.@-])[A-Za-z0-9._%+-]{1,64}@(?P<d>(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})(?![\w-])")
RE_IP4 = re.compile(r"(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w]|\.\d)")
# {0,4} allows compressed "::" forms (fd00::1); ip6() validates every match with ipaddress, so loose is fine.
RE_IP6 = re.compile(r"(?<![\w:])(?:[0-9A-Fa-f]{0,4}:){2,7}[0-9A-Fa-f]{0,4}(?![\w:])")
RE_FQDN = re.compile(r"(?<![\w.@-])(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+(?P<t>[A-Za-z][A-Za-z0-9-]{0,62})(?![\w-])")


class _HostMasker:
    def __init__(self, hcfg, literals=()):
        self.public = [h.lower().strip(".") for h in hcfg.get("public_hosts", [])]
        self.private = [d.lower().strip(".") for d in hcfg.get("private_domains", [])]
        self.hosts, self.ips, self.n = {}, {}, 0
        self.literals = sorted({l for l in literals if isinstance(l, str) and len(l) >= 6}, key=len, reverse=True)
        try:
            hn = socket.gethostname().lower()
        except OSError:
            hn = ""
        self.selfnames = sorted({n for n in (hn, hn.split(".")[0]) if len(n) >= 3}, key=len, reverse=True)

    def is_public(self, h):
        h = h.lower().rstrip(".")
        return any(h == p or h.endswith("." + p) for p in self.public)

    def is_private_name(self, h):
        h = h.lower().rstrip(".")
        if h.rsplit(".", 1)[-1] in GTLDS:
            return True
        return any(f".{d}." in h or h.endswith("." + d) for d in self.private)

    @staticmethod
    def ip_of(s):
        try:
            return ipaddress.ip_address(s.strip("[]"))
        except ValueError:
            return None

    def ip_private(self, ip):
        return any(ip.version == n.version and ip in n for n in _NETS)

    def host(self, h):
        k = h.lower()
        if k not in self.hosts:
            self.hosts[k] = f"[host-{len(self.hosts) + 1}]"
        return self.hosts[k]

    def ip(self, s):
        if s not in self.ips:
            self.ips[s] = f"[ip-{len(self.ips) + 1}]"
        return self.ips[s]

    def run(self, text):
        n = [0]

        def bump(v):
            n[0] += 1
            return v
        for lit in self.literals:
            if lit in text:
                n[0] += text.count(lit)
                text = text.replace(lit, "[REDACTED:key]")
        text = RE_SRC_PARAM.sub(lambda m: bump(m.group(1) + "[REDACTED]"), text)

        def url(m):
            h = m.group("h")
            ip = self.ip_of(h) if h.startswith("[") or h[0].isdigit() else None
            ui = m.group("u") or ""
            if ui and not ui.startswith("[REDACTED") and ui[:-1] != "git":
                ui = "[user]@"
            keep_host = h.lower() == "localhost" or (ip and (ip.is_loopback or ip.is_unspecified)) or (not ip and self.is_public(h))
            if keep_host:
                new = m.group("s") + ui + h
                return bump(new) if ui != (m.group("u") or "") else new
            return bump(m.group("s") + ui + (self.ip(h) if ip else self.host(h)))
        text = RE_URL.sub(url, text)

        def scp(m):
            if self.is_public(m.group("h")):
                return m.group(0)
            u = m.group("u") if m.group("u") == "git" else "[user]"
            return bump(f"{u}@{self.host(m.group('h'))}:")
        text = RE_SCP.sub(scp, text)
        text = RE_EMAIL.sub(lambda m: m.group(0) if (self.is_public(m.group("d")) and m.group(0).startswith("git@")) else bump("[email]"), text)

        def ip4(m):
            ip = self.ip_of(m.group(0))
            return bump(self.ip(m.group(0))) if ip and self.ip_private(ip) else m.group(0)
        text = RE_IP4.sub(ip4, text)

        def ip6(m):
            ip = self.ip_of(m.group(0))
            return bump(self.ip(m.group(0))) if ip and self.ip_private(ip) else m.group(0)
        text = RE_IP6.sub(ip6, text)

        def fqdn(m):
            h = m.group(0)
            if self.is_public(h) or not self.is_private_name(h):
                return h
            return bump(self.host(h))
        text = RE_FQDN.sub(fqdn, text)
        for name in self.selfnames:
            text = re.sub(rf"(?<![\w-]){re.escape(name)}(?![\w-])", lambda m: bump(self.host(m.group(0))), text, flags=re.I)
        return text, n[0]


def redact_hosts(text, hcfg, extra_literals=()):
    """Mask private hostnames, internal IPs, emails, URL userinfo and SRC_URI credentials. Hosts not in public_hosts become
    stable pseudonyms ([host-1], [ip-1]) within one call. Returns (text, count)."""
    return _HostMasker(hcfg, extra_literals).run(text)


# ---------- the runner ----------

def _rlog(jd, msg):
    try:
        fd = os.open(Path(jd) / "runner.log", os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW, 0o600)
        try:
            os.write(fd, f"{time.strftime('%F %T')} {msg}\n".encode())
        finally:
            os.close(fd)
    except OSError:
        pass


class _Console:
    """Streams build output to console.log (capped), keeps a tail after the cap, tracks progress counters."""

    def __init__(self, jd, cap_bytes):
        self.fd = os.open(Path(jd) / "console.log", os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW, 0o600)
        self.cap, self.written, self.buf = cap_bytes, 0, b""
        self.head = b""  # the first bytes of the current attempt: bwrap's own setup errors land here
        self.tail = collections.deque(maxlen=5000)
        self.capped = False
        self.done = self.total = self.errors = self.warnings = 0
        self.running = collections.deque(maxlen=5)

    def feed(self, chunk):
        if len(self.head) < 8192:
            self.head += chunk[:8192 - len(self.head)]
        if not self.capped:
            room = self.cap - self.written
            os.write(self.fd, chunk[:room])
            self.written += min(len(chunk), room)
            if len(chunk) > room:
                self.capped = True
                os.write(self.fd, b"\n[niu-bitbake: console cap reached; the rest is kept as a tail only]\n")
        lines = (self.buf + chunk).replace(b"\r", b"\n").split(b"\n")
        self.buf = lines.pop()
        if len(self.buf) > 65536:
            lines.append(self.buf)
            self.buf = b""
        for raw in lines:
            if self.capped:
                self.tail.append(raw)
            l = raw.decode("utf-8", errors="replace")
            if l.startswith("ERROR:"):
                self.errors += 1
            elif l.startswith("WARNING:"):
                self.warnings += 1
            m = RE_RUNTASK.search(l)
            if m:
                self.done, self.total = int(m.group(1)), int(m.group(2))
                name = f"{_recipe_of(m.group(3))}:{m.group(4)}"
                self.running.append(name if RE_RUNNING_NAME.fullmatch(name) else "[unrecognised]")

    def snapshot(self):
        return {"done": self.done, "total": self.total, "errors": self.errors, "warnings": self.warnings,
                "running": list(self.running), "updated": time.time()}

    def close(self):
        if self.capped and self.tail:
            os.write(self.fd, b"\n[niu-bitbake: tail of output after the cap]\n" + b"\n".join(self.tail) + b"\n")
        os.close(self.fd)


RE_BWRAP_ERR = re.compile(rb"^bwrap: ([^\n]{1,300})", re.M)
RE_BWRAP_RACE = re.compile(r"^Can't (create file|mkdir|find source path|bind mount)\b.*? (/var)?/run/")


def bwrap_setup_error(head):
    """(message, retryable) for bwrap's own setup error in the first output bytes, else (None, False). Retryable: a mount on
    a /run path failed, typically a host socket that vanished between the socket walk and the sandbox setup."""
    m = RE_BWRAP_ERR.search(head or b"")
    if not m:
        return None, False
    msg = m.group(1).decode("utf-8", errors="replace")
    return msg, bool(RE_BWRAP_RACE.search(msg))


def _killpg(pgid, sig):
    try:
        os.killpg(pgid, sig)
    except OSError:
        pass


# ---------- niu-dash mirror (synthetic local run in the events DB) ----------

def _dash_on(hcfg):
    if os.environ.get("NIU_BITBAKE_DASH_EVENTS") == "0":
        return False
    if hcfg is None:
        hcfg = load_host_config()
    return bool(hcfg.get("dash_events", True))


def _dash(hcfg, job_id, root, event, tool=None, summary=""):
    """Best-effort events row for niu-dash (session id = job id). None when dash_events is off, else whether it was
    written. Never raises. Callers pass only validated names, counters and fixed-enum outcomes."""
    try:
        if not _dash_on(hcfg):
            return None
        return ne.record_event(event, job_id, str(root), tool=tool, summary=summary)
    except Exception:  # noqa: BLE001 - never fail a build over a dashboard row
        return False


def _heartbeat_s(hcfg):
    """hcfg["heartbeat_s"]; NIU_BITBAKE_HEARTBEAT_S (tests, with NIU_EVENTS_DB set) is honoured only below the 120 s floor."""
    if not _test_mode():
        return hcfg.get("heartbeat_s", DEFAULT_HOST["heartbeat_s"])
    try:
        v = float(os.environ.get("NIU_BITBAKE_HEARTBEAT_S", ""))
        if 1 <= v < 120:
            return v
    except ValueError:
        pass
    return hcfg.get("heartbeat_s", DEFAULT_HOST["heartbeat_s"])


def _identity(target, task):
    """SessionStart / identity-refresh summary from check_request-validated target and task."""
    return {"local": "bitbake", "task": target + (f":{task}" if task else ""),
            "title": "bitbake " + target + (f" -c {task}" if task else "")}


def _progress_line(snap):
    """Pure: `tasks D of T[, E errors, W warnings][ · recipe:do_task]` or `starting`, at most 120 chars.
    Built from integers and at most one RE_RUNNING_NAME-validated name; never any console text."""
    snap = snap if isinstance(snap, dict) else {}

    def n(k):
        v = snap.get(k)
        return v if isinstance(v, int) and not isinstance(v, bool) and v >= 0 else 0
    if not n("total"):
        return "starting"
    line = f"tasks {n('done')} of {n('total')}"
    if n("errors") or n("warnings"):
        line += f", {n('errors')} errors, {n('warnings')} warnings"
    running = snap.get("running")
    name = running[-1] if isinstance(running, list) and running else None
    if isinstance(name, str) and RE_RUNNING_NAME.fullmatch(name) and len(line) + 3 + len(name) <= 120:
        line += f" · {name}"
    return line[:120]


def _final_facts(job, con):
    return (f"{job['display']}: {job['state']} after {_dur(job.get('duration') or 0)}; tasks {con.done} of {con.total}, "
            f"{con.errors} errors, {con.warnings} warnings.")


def run_job(job_dir, lock_fd):
    """The detached runner: holds the flock(s) inherited from `start` until it exits. Returns the process exit code.
    `lock_fd` is the project lock; the machine lock fd (if any) is inherited and named in NIU_BITBAKE_MACHINE_FD."""
    jd = Path(job_dir)
    try:
        lock_fd = int(lock_fd)
        st = os.lstat(jd)
        job = _read_job(jd)
        if (stat.S_ISLNK(st.st_mode) or st.st_uid != os.getuid() or job.get("state") != "starting" or job.get("uid") != os.getuid()
                or job.get("id") != jd.name or not RE_JOB.fullmatch(jd.name)):
            return 2
        os.fstat(lock_fd)
    except (OSError, ValueError):
        return 2
    flags = {"cancel": False}
    signal.signal(signal.SIGTERM, lambda *_: flags.__setitem__("cancel", True))
    signal.signal(signal.SIGHUP, signal.SIG_IGN)
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    root = Path(job["project"])
    t0 = time.time()
    job = _update_job(jd, state="running", pid=os.getpid(), pid_start=_pid_start(os.getpid()), started=t0)
    con = hcfg = None
    state, rc, reason = "failed", None, None
    dash_warned = [False]

    def dash(event, **kw):  # a failed write is logged once per job and never retried
        ok = _dash(hcfg, job["id"], root, event, **kw)
        if ok is False and not dash_warned[0]:
            dash_warned[0] = True
            _rlog(jd, "niu-dash event not written (events DB unavailable); the build continues")
    p = None
    try:
        pcfg, hcfg = load_project_config(root), load_host_config()
        bwrap = hcfg["sandbox"] == "bwrap"
        if bwrap:
            os.makedirs(pcfg["build_dir"], exist_ok=True)  # bound writable into the read-only project, so it must exist
        for n in pcfg["notes"]:
            _rlog(jd, n)
        con = _Console(jd, int(hcfg["console_cap_mb"] * (1 << 20)))
        deadline = time.monotonic() + pcfg["max_hours"] * 3600
        grace = hcfg["cancel_grace_s"]
        # first heartbeat on the first iteration (node turns "working" at once); SessionStart came from start()
        hb_s, last_hb, last_id = _heartbeat_s(hcfg), float("-inf"), time.monotonic()
        for attempt in (1, 2):
            # masks and the /run socket list are taken right before the sandbox is set up (and again on a retry)
            masks, mnotes = compute_masks(root, pcfg, hcfg) if bwrap else ([], [])
            if attempt == 1:
                for n in mnotes:
                    _rlog(jd, n)
            argv, env = build_command(root, pcfg, hcfg, job["target"], job.get("task"), job.get("force"), job.get("keep_going"), masks)
            con.head = b""
            t_run = time.monotonic()
            p = subprocess.Popen(argv, cwd=str(root), env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                 stderr=subprocess.STDOUT, start_new_session=True, close_fds=True)
            cancel_at, stage, last_prog = None, 0, 0.0
            rfd = p.stdout.fileno()
            while True:
                r, _, _ = select.select([rfd], [], [], 1.0)
                chunk = os.read(rfd, 65536) if r else b""
                if chunk:
                    con.feed(chunk)
                now = time.monotonic()
                if cancel_at is None and (flags["cancel"] or (jd / "cancel.request").exists()):
                    cancel_at, reason = now, "cancelled"
                elif cancel_at is None and now > deadline:
                    cancel_at, reason = now, "timed_out"
                if cancel_at is not None:
                    waited = now - cancel_at
                    steps = [(0, signal.SIGINT), (grace[0], signal.SIGINT), (grace[0] + grace[1], signal.SIGTERM),
                             (grace[0] + grace[1] + grace[2], signal.SIGKILL)]
                    while stage < len(steps) and waited >= steps[stage][0]:
                        _killpg(p.pid, steps[stage][1])
                        stage += 1
                if now - last_prog >= 30:
                    last_prog = now
                    _write_json(jd / "progress.json", con.snapshot())
                if now - last_hb >= hb_s:
                    last_hb = now
                    dash("PreToolUse", tool=ne.HEARTBEAT_TOOL, summary=_progress_line(con.snapshot()))
                if now - last_id >= IDENTITY_REFRESH_S:
                    last_id = now
                    dash("UserPromptSubmit", summary=_identity(job["target"], job.get("task")))
                if p.poll() is not None and not chunk:
                    break
            for _ in range(20):  # drain what is left; a daemonized bitbake server may keep the pipe open, so do not wait for EOF
                r, _, _ = select.select([rfd], [], [], 0.1)
                if not r:
                    break
                chunk = os.read(rfd, 65536)
                if not chunk:
                    break
                con.feed(chunk)
            rc = p.returncode
            _killpg(p.pid, signal.SIGKILL)
            try:
                p.stdout.close()
            except OSError:
                pass
            berr, retry = bwrap_setup_error(con.head) if bwrap and rc != 0 else (None, False)
            if berr:
                _rlog(jd, f"bwrap setup error (attempt {attempt}): {berr}")
            if retry and attempt == 1 and reason is None and time.monotonic() - t_run < 60:
                _rlog(jd, "a mount on /run failed during sandbox setup (a socket may have vanished); retrying once with a fresh socket list")
                con.feed(b"\n[niu-bitbake: sandbox setup failed, retrying once]\n")
                continue
            break
        state = "succeeded" if rc == 0 else (reason or "failed")
    except (BitbakeError, OSError, ValueError) as e:
        if p is not None:
            _killpg(p.pid, signal.SIGKILL)  # never leave a build running behind a failed runner
        _rlog(jd, f"runner error: {str(e)[:300]}")
        state = "failed"
    except BaseException:
        if p is not None:
            _killpg(p.pid, signal.SIGKILL)
        raise
    finally:
        if con:
            try:
                con.close()
                _write_json(jd / "progress.json", con.snapshot())
            except OSError:
                pass
    ended = time.time()
    job = _update_job(jd, state=state, exit=rc, ended=ended, duration=round(ended - t0, 1),
                      summary_state="pending" if state in ("failed", "timed_out") else "none")
    prog = con.snapshot() if con else {}
    # before the (possibly minutes-long) failure summary, so the dashboard shows the outcome at once
    dash("PreToolUse", tool=ne.HEARTBEAT_TOOL, summary=_progress_line(prog))
    dash("SessionEnd", summary=state)
    _cleanup_orphans(job)
    if state in ("failed", "timed_out"):
        try:
            _store_summary(jd, _agent_summary(root, job["id"]))
        except (BitbakeError, OSError) as e:
            _rlog(jd, f"summary failed: {str(e)[:200]}")
            _update_job(jd, summary_state="failed")
    else:
        facts = facts_text(job, prog)
        _write_json(jd / "summary.json", {"ok": True, "answer": facts, "notes": [], "mode": "facts", "generated": time.time()})
    try:
        _prune(root, load_host_config()["keep_jobs"])
    except (BitbakeError, OSError):
        pass
    return 0


# ---------- digest gather ----------

RE_ERRLINE = re.compile(r"(?i)\b(error|fatal|failed|undefined reference|no such file|cannot find|permission denied|"
                        r"read-only file system|traceback|exception)\b")
SECTION_MARK = "\n@@NIU-SECTION@@\n"


def _extract_log(path):
    """Error lines with 2 lines of context plus the last 60 lines, from the last 256 KB of one task log."""
    lines, _ = _tail_lines(path, 256 * 1024)
    keep, seen = set(), set()
    for i, l in enumerate(lines):
        if RE_ERRLINE.search(l):
            keep.update(range(max(0, i - 2), min(len(lines), i + 3)))
    out = []
    for i in sorted(keep):
        if lines[i] in seen and lines[i].strip():
            continue
        seen.add(lines[i])
        out.append(lines[i])
    tail = [l for l in lines[-60:]]
    return "\n".join(out[-400:]), "\n".join(tail)


def _select_logs(parsed, root, pcfg, hcfg, notes):
    allowed = [os.path.realpath(pcfg["build_dir"])] + [os.path.realpath(d) for d in hcfg.get("extra_write_dirs", [])]
    chosen, seen = [], set()
    cands = [f["logfile"] for f in parsed["failed"] if f.get("logfile")] + parsed["logfiles"]
    for lf in cands:
        if lf in seen:
            continue
        seen.add(lf)
        if len(chosen) >= 3:
            break
        why = None
        real = os.path.realpath(lf)
        if not RE_LOGPATH.fullmatch(lf):
            why = "not a bitbake task log name"
        elif not any(_within(real, a) for a in allowed):
            why = "outside the build dir"
        elif real != lf and os.path.islink(lf):
            why = "is a symlink"
        elif not no.guard_allows(real, root):
            why = "protected"
        if why:
            notes.append(f"skipped a failure log ({why})")
            continue
        try:
            chosen.append((lf, _extract_log(lf)))
        except OSError:
            notes.append("skipped a failure log (unreadable)")
    return chosen


def _alloc(sections, budget):
    """sections [(title, text)] -> fitted blocks; equal share, unused share flows to the next section; each cut keeps the tail."""
    out, left = [], max(0, budget)
    n = len(sections)
    for i, (title, text) in enumerate(sections):
        share = left // max(1, n - i)
        head = f"### {title}\n"
        body = nr.fit(text, max(0, share - len(head)), "tail") if share > len(head) else ""
        blk = head + body if body else ""
        out.append(blk)
        left -= len(blk)
    return [b for b in out if b]


def gather(args, cwd, cfg):
    """Digest contract for `niu-agent bitbake --job=ID`: {'text','commands','redactions','notes','keep','pack','post'}."""
    try:
        root = project_root(cwd)
        job_id = getattr(args, "job", None)
        jd = _job_dir(root, job_id)
        job = _read_job(jd)
        if job.get("state") in ACTIVE:
            raise BitbakeError(f"job {job.get('id')} is still {job.get('state')}")
        pcfg, hcfg = load_project_config(root), load_host_config()
    except BitbakeError as e:
        raise nr.RunError(str(e))
    notes = []
    parsed = parse_console(jd / "console.log", 8 << 20)
    if not parsed["lines"]:
        raise nr.RunError("the job has no console output to summarize")
    logs = _select_logs(parsed, root, pcfg, hcfg, notes)
    failed = [f"{f['recipe']}:{f['task']}" for f in parsed["failed"]][:20]
    # raw sections, in priority order (logs get 70 %, console 30 %)
    log_secs = []
    for lf, (errs, tail) in logs:
        parts = [p for p in (errs, tail) if p.strip()]
        name = lf.split("/temp/")[0].rstrip("/").split("/")
        recipe = name[-2] if len(name) >= 2 and RE_RECIPE.fullmatch(name[-2]) else "recipe"
        task = os.path.basename(lf).split(".")[1] if "." in os.path.basename(lf) else "task"
        title = f"task log {recipe}:{task}"
        log_secs.append((title, "\n[...]\n".join(dict.fromkeys(parts))))
    lines = parsed["lines"]
    errw, seenl = [], set()
    for l in parsed["error_lines"] + parsed["warning_lines"]:
        if l not in seenl:
            seenl.add(l)
            errw.append(l)
        if len(errw) >= 200:
            break
    con_secs = [("console errors and warnings", "\n".join(errw)), ("console summary", "\n".join(parsed["summary"])),
                ("console last lines", "\n".join(lines[-80:]))]
    con_secs = [(t, x) for t, x in con_secs if x.strip()]
    secs = log_secs + con_secs
    cap = nr._cfg_run(cfg)[1]
    per = max(1000, cap // max(1, len(secs)))
    secs = [(t, x if len(x) <= per else x[-per:]) for t, x in secs]  # bound regex work before redaction
    literals = []
    for ep, _m in no.candidates("bitbake", no.domain_of(root), cfg):
        try:
            k = no.read_api_key(ep)
            if k:
                literals.append(k)
        except no.KeyProblem:
            pass
    joined = SECTION_MARK.join(x for _t, x in secs)
    joined, n1 = nr.redact(joined, entropy=True)
    masker = _HostMasker(hcfg, literals)
    joined, n2 = masker.run(joined)
    parts = joined.split(SECTION_MARK) if secs else []
    secs = [(t, parts[i] if i < len(parts) else "") for i, (t, _x) in enumerate(secs)]
    n_logs = len(log_secs)
    header = (f"Build job {job.get('id')}: {job.get('display')}\nstate: {job.get('state')}, exit: {job.get('exit')}, "
              f"duration: {_dur(job.get('duration') or 0)}, sandbox: {job.get('sandbox')}\n"
              f"tasks done: {parsed['progress']['done']} of {parsed['progress']['total']}; errors: {parsed['errors']}, warnings: {parsed['warnings']}\n"
              f"failed tasks: {', '.join(failed) or 'none recognised'}")
    if parsed["parse_errors"] or parsed["nothing_provides"]:
        header += "\nnote: parse errors or missing providers reported (see console sections)"
    header = header[:900]

    def pack(budget):
        rest = max(0, int(budget) - len(header) - 1)
        lg = secs[:n_logs]
        cs = secs[n_logs:]
        if lg and cs:
            lb = int(rest * 0.7)
            lblocks = _alloc(lg, lb)
            cblocks = _alloc(cs, rest - sum(len(b) for b in lblocks))
        elif lg:
            lblocks, cblocks = _alloc(lg, rest), []
        else:
            lblocks, cblocks = [], _alloc(cs, rest)
        body = "\n".join([header, *lblocks, *cblocks])
        return body if len(body) <= budget else nr.fit(body, int(budget), "head")

    def post(answer):
        return masker.run(answer)

    text = header + "\n" + "\n".join(f"### {t}\n{x}" for t, x in secs)
    return {"text": text, "commands": [job.get("display") or "bitbake"], "redactions": n1 + n2, "notes": notes, "keep": "tail",
            "pack": pack, "post": post}

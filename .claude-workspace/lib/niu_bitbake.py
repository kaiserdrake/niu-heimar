"""local_bitbake: detached, sandboxed Yocto builds with digest-mode failure summaries. Stdlib only.

This is the one niu-local tool that is NOT read-only: bitbake writes tmp/, sstate and downloads and runs recipe code.
The write surface is stated and enforced by a bubblewrap sandbox (read-only /, writable project + user-approved dirs,
secrets masked) or, with host sandbox "docker", by a hardened build container (allowlisted mounts only, non-root, no
capabilities, no --privileged); argv is built only from validated values and never goes through a shell with caller input.

State lives in files under <state>/bitbake/<project-key>/<job-id>/ (not in the events DB). The detached runner holds
flock()s for the whole build, so locks cannot go stale and jobs survive an MCP server restart.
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
RE_IMAGE = re.compile(r"[a-z0-9][a-z0-9.-]{0,252}(:[0-9]{1,5})?(/[a-z0-9][a-z0-9._-]{0,127}){0,8}(:[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?(@sha256:[0-9a-f]{64})?")
RE_CONTAINER = re.compile(r"niu-bb-[0-9a-f]{8}-bb-[0-9]{8}-[0-9]{6}-[0-9a-f]{6}")
RE_APPARMOR = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}")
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
    "hide_paths": ["~/.claude", "~/.config/gh", "~/.config/glab-cli", "~/.docker/config.json"],
    "private_domains": ["internal", "lan", "local", "corp", "intranet", "home.arpa", "ts.net"],
    "public_hosts": ["github.com", "gitlab.com", "git.yoctoproject.org", "downloads.yoctoproject.org", "git.openembedded.org",
                     "sourceware.org", "ftp.gnu.org", "kernel.org", "git.kernel.org", "cdn.kernel.org", "sourceforge.net",
                     "pypi.org", "files.pythonhosted.org", "crates.io", "static.crates.io", "proxy.golang.org"],
    "env_passthrough": ["http_proxy", "https_proxy", "no_proxy", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "SSH_AUTH_SOCK"],
    "nice": 19, "ionice_class": 2, "ionice_level": 7,
    "max_hours_cap": 48, "single_build_per_machine": True, "min_free_gb": 50,
    "keep_jobs": 20, "console_cap_mb": 64, "cancel_grace_s": [60, 30, 10],
    "docker_image": "", "docker_apparmor_profile": "", "docker_seccomp": "default", "docker_network": "host",
    "docker_home_ro": ["~/.ssh", "~/.netrc", "~/.gitconfig"],
}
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
    # build dir
    bd = raw.get("build_dir", "build")
    if not isinstance(bd, str) or not bd or bd.startswith("/") or "\x00" in bd:
        raise BitbakeError("build_dir must be a relative path inside the project")
    bd_real = Path(os.path.realpath(rr / bd))
    if bd_real == rr or not _within(bd_real, rr):
        raise BitbakeError("build_dir must be a folder inside the project (not the project root)")
    rel = bd_real.relative_to(rr)
    if rel.parts[0] in (".git", ".claude"):
        raise BitbakeError("build_dir must not be under .git or .claude")
    if not no.guard_allows(bd_real, rr):
        raise BitbakeError("build_dir is protected by the workspace guard")
    try:
        ig = subprocess.run(["git", "-C", str(rr), "check-ignore", "-q", "--", str(rel)], capture_output=True, timeout=10)
        if ig.returncode == 1:
            notes.append("build_dir is not git-ignored")
    except (OSError, subprocess.TimeoutExpired):
        pass
    out = {"init_script": str(init_real), "init_takes_build_dir": bool(raw.get("init_takes_build_dir", True)),
           "build_dir": str(bd_real), "machine": None, "distro": None}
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
    di = raw.get("docker_image")
    out["docker_image"] = None if di is None else _check_image(di, "docker_image")
    out["notes"] = notes
    return out


def _check_image(v, name):
    if not isinstance(v, str) or len(v) > 255 or v.startswith("-") or not RE_IMAGE.fullmatch(v):
        raise BitbakeError(f"{name} must be a docker image reference (registry/name:tag or @sha256:digest, lower case, at most 255 chars)")
    return v


def host_config_path():
    if os.environ.get("NIU_BITBAKE_HOST_CONFIG"):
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
        if p == Path("/") or p == home or _within(WS, p) or _within(p, WS) or _within(p, state) or _within(state, p):
            raise BitbakeError(f"extra_write_dirs entry not allowed (root, home, workspace or niu state): {d[:80]}")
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
    if hc["sandbox"] not in ("bwrap", "docker", "none"):
        raise BitbakeError('host config: sandbox must be "bwrap", "docker" or "none"')
    for k in ("extra_write_dirs", "hide_paths", "private_domains", "public_hosts", "env_passthrough", "docker_home_ro"):
        if not isinstance(hc[k], list) or not all(isinstance(x, str) for x in hc[k]):
            raise BitbakeError(f"host config: {k} must be a list of strings")
    hc["extra_write_dirs"] = _check_extra_dirs(hc["extra_write_dirs"])
    _check_docker_host(hc)
    for k, lo, hi in (("nice", 0, 19), ("ionice_class", 1, 3), ("ionice_level", 0, 7), ("max_hours_cap", 0.001, 10000),
                      ("min_free_gb", 0, 1e6), ("keep_jobs", 1, 1000), ("console_cap_mb", 1, 4096)):
        hc[k] = _num(hc[k], k, lo, hi)
    g = hc["cancel_grace_s"]
    if not (isinstance(g, list) and len(g) == 3 and all(isinstance(x, (int, float)) and not isinstance(x, bool) and 0 <= x <= 3600 for x in g)):
        raise BitbakeError("host config: cancel_grace_s must be three numbers")
    hc["single_build_per_machine"] = bool(hc["single_build_per_machine"])
    hc["_source"] = p.name
    return hc


def _check_docker_host(hc):
    """Validate (and normalize) the docker_* host keys in place."""
    if hc["docker_image"] != "":
        _check_image(hc["docker_image"], "host config: docker_image")
    ap = hc["docker_apparmor_profile"]
    if not isinstance(ap, str) or (ap and (not RE_APPARMOR.fullmatch(ap) or ap.lower() == "unconfined")):
        raise BitbakeError('host config: docker_apparmor_profile must be "" or a profile name ([A-Za-z0-9][A-Za-z0-9._-]{0,63}), not "unconfined"')
    sc = hc["docker_seccomp"]
    if not isinstance(sc, str) or (sc not in ("default", "unconfined") and (
            not sc.startswith("/") or "," in sc or "\n" in sc or not os.path.isfile(sc))):
        raise BitbakeError('host config: docker_seccomp must be "default", "unconfined" or the absolute path of an existing profile file')
    if hc["docker_network"] not in ("host", "bridge"):
        raise BitbakeError('host config: docker_network must be "host" or "bridge"')
    home = os.path.normpath(os.path.expanduser("~"))
    state = str(state_root().parent)
    hidden = [os.path.normpath(os.path.expanduser(h)) for h in hc["hide_paths"]]
    out = []
    for e in hc["docker_home_ro"]:
        p = os.path.normpath(os.path.expanduser(e)) if e.startswith("~/") else None
        if (p is None or p == home or not _within(p, home) or _within(p, state)
                or _within(os.path.realpath(p), state) or _within(state, p)):
            raise BitbakeError(f"host config: docker_home_ro entries must be ~/... paths inside the home folder (not the home itself or the niu state): {e[:80]}")
        if not any(_within(p, h) for h in hidden) and p not in out:
            out.append(p)
    hc["docker_home_ro"] = out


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
           "LANG": "C.UTF-8", "LC_ALL": "C.UTF-8", "TERM": "dumb", "SHELL": "/bin/bash"}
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


def sandbox_args(root, pcfg, hcfg, masks):
    """bubblewrap arguments (pure apart from existence checks). masks: [("dir"|"file", path) | path].
    Order matters: the workspace tmpfs comes before the project bind, masks come last."""
    root = str(root)
    a = ["--die-with-parent", "--unshare-pid", "--unshare-ipc", "--new-session",
         "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp",
         "--tmpfs", str(WS), "--bind", root, root]
    for d in hcfg.get("extra_write_dirs", []):
        a += ["--bind", d, d]

    def mask(kind, p):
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


def container_name(project, job_id):
    """Pure: the docker container name of a job, derived (never read from stored data) by the runner, cancel and cleanup."""
    return f"niu-bb-{project_key(project)[:8]}-{job_id}"


def _docker_exe():
    exe = shutil.which("docker")
    if not exe:
        raise BitbakeError("docker is not installed")
    return os.path.abspath(exe)


def _docker_client_env(env=None):
    """Env for the docker client process: `env` plus the client-only selectors (never passed into the container)."""
    if env is None:
        env = {"HOME": os.environ.get("HOME") or os.path.expanduser("~"), "PATH": "/usr/local/bin:/usr/bin:/bin", "LANG": "C.UTF-8"}
    out = dict(env)
    for k in ("DOCKER_HOST", "DOCKER_CONTEXT", "XDG_RUNTIME_DIR"):
        if os.environ.get(k):
            out[k] = os.environ[k]
    return out


def _docker_security(hcfg):
    a = ["--user", f"{os.getuid()}:{os.getgid()}", "--cap-drop", "ALL", "--security-opt", "no-new-privileges"]
    if hcfg.get("docker_apparmor_profile"):
        a += ["--security-opt", f"apparmor={hcfg['docker_apparmor_profile']}"]
    if hcfg.get("docker_seccomp", "default") != "default":
        a += ["--security-opt", f"seccomp={hcfg['docker_seccomp']}"]
    return a


def _nice_prefix(hcfg):
    return ["ionice", "-c", str(hcfg["ionice_class"]), "-n", str(hcfg["ionice_level"]), "nice", "-n", str(hcfg["nice"])]


def docker_args(root, pcfg, hcfg, masks, job_id, env):
    """`docker run` options (pure apart from existence checks): an allowlist of mounts, hardening, env names only.
    masks: [("dir"|"file", path) | path]; only those inside a mounted tree are emitted."""
    if os.getuid() == 0:
        raise BitbakeError("docker sandbox refuses to run as root")
    root = str(root)
    uid, gid = os.getuid(), os.getgid()
    home = env["HOME"]
    home_ro = [p for p in hcfg.get("docker_home_ro", []) if os.path.exists(p)]
    sock = None
    if env.get("SSH_AUTH_SOCK"):
        try:
            if stat.S_ISSOCK(os.stat(env["SSH_AUTH_SOCK"]).st_mode):
                sock = env["SSH_AUTH_SOCK"]
        except OSError:
            pass
    extra = list(hcfg.get("extra_write_dirs", []))
    trees = [root, *extra, *home_ro]
    cand = [("dir", str(state_root().parent))]
    for h in hcfg.get("hide_paths", []):
        cand.append(os.path.expanduser(h))
    cand += list(masks or [])
    mlist, seen = [], set()
    for m in cand:
        if isinstance(m, (tuple, list)):
            kind, p = m[0], str(m[1])
            if not os.path.lexists(p):
                continue
        elif os.path.isdir(m):
            kind, p = "dir", str(m)
        elif os.path.exists(m):
            kind, p = "file", str(m)
        else:
            continue
        if p in seen or not any(_within(p, t) for t in trees):
            continue
        seen.add(p)
        mlist.append((kind, p))
    for p in [root, *extra, *home_ro, *([sock] if sock else []), *(p for _, p in mlist)]:
        if "," in p or "\n" in p:
            raise BitbakeError(f"docker sandbox: a mount path contains ',' or a newline: {p[:80]!r}")
    if not home.startswith("/") or home == "/" or ":" in home or "," in home or "\n" in home:
        raise BitbakeError("docker sandbox: HOME must be an absolute path without ':' or ','")
    a = ["--rm", "--init", "--pull", "never", "--sig-proxy=false"]
    if job_id:
        a += ["--name", container_name(root, job_id), "--label", f"niu-heimar.bitbake.job={job_id}"]
    a += _docker_security(hcfg)
    a += ["--network", hcfg.get("docker_network", "host") if pcfg["network"] else "none",
          "--mount", "type=bind,src=/etc/passwd,dst=/etc/passwd,readonly",
          "--mount", "type=bind,src=/etc/group,dst=/etc/group,readonly",
          "--tmpfs", f"{home}:rw,nosuid,nodev,size=512m,uid={uid},gid={gid},mode=0700"]
    for p in home_ro:
        a += ["--mount", f"type=bind,src={p},dst={p},readonly"]
    if sock:
        a += ["--mount", f"type=bind,src={sock},dst={sock}"]
    a += ["--mount", f"type=bind,src={root},dst={root}"]
    cl = os.path.join(root, ".claude")
    if os.path.isdir(cl) and not os.path.islink(cl):
        a += ["--mount", f"type=bind,src={cl},dst={cl},readonly"]
    for d in extra:
        a += ["--mount", f"type=bind,src={d},dst={d}"]
    for kind, p in mlist:
        a += ["--mount", f"type=tmpfs,dst={p}" if kind == "dir" else f"type=bind,src=/dev/null,dst={p},readonly"]
    a += ["--workdir", root]
    for k in env:
        a += ["-e", k]
    return a


def build_command(root, pcfg, hcfg, target, task, force, keep_going, masks=None, job_id=None):
    """Pure: (argv, env). `masks` (optional, from compute_masks) is expanded by the runner, not at start.
    In docker mode `env` is the docker client's env; the container gets the same names via `-e NAME` (never values on argv)."""
    if pcfg["max_hours"] > hcfg["max_hours_cap"]:
        raise BitbakeError(f"max_hours {pcfg['max_hours']} is above the host cap {hcfg['max_hours_cap']}")
    target, task = check_request(pcfg, target, task, force, keep_going)
    env = _env(pcfg, hcfg)
    build = pcfg["build_dir"] if pcfg["init_takes_build_dir"] else ""
    tail = ["/bin/bash", "--noprofile", "--norc", "-c", SCRIPT, "niu-bitbake", str(root), pcfg["init_script"], build,
            *bitbake_args(target, task, force, keep_going)]
    if hcfg["sandbox"] == "docker":
        image = pcfg.get("docker_image") or hcfg.get("docker_image")
        if not image:
            raise BitbakeError('sandbox "docker" needs docker_image in .claude/bitbake.json or the host config')
        exe = _docker_exe()
        argv = [exe, "run", *docker_args(root, pcfg, hcfg, masks or [], job_id, env), "--entrypoint", "/usr/bin/env", image,
                *_nice_prefix(hcfg), *tail]
        return argv, _docker_client_env(env)
    argv = _nice_prefix(hcfg)
    if hcfg["sandbox"] == "bwrap":
        argv += ["bwrap", *sandbox_args(root, pcfg, hcfg, masks or []), "--clearenv"]
        for k, v in env.items():
            argv += ["--setenv", k, v]
        argv.append("--")
    argv += tail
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
    skip = {os.path.realpath(pcfg["build_dir"]), str(root / ".git")}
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
                if not _within(os.path.realpath(m), root):
                    continue
                if os.path.isdir(m) and not os.path.islink(m):
                    masks.append(("dir", m))
                elif os.path.isfile(m):
                    masks.append(("file", m))
    # de-duplicate, keep order; a masked directory covers its contents
    out, seen_p = [], set()
    for k, p in masks:
        if p not in seen_p:
            seen_p.add(p)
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


def docker_probe_argv(image, hcfg):
    """Pure: the probe does what bb.utils.disable_network does (new user + network namespace, uid_map write),
    in the real image with the build's security options, entrypoint and tools."""
    return [_docker_exe(), "run", "--rm", "--init", "--pull", "never", "--network", "none", *_docker_security(hcfg),
            "--entrypoint", "/usr/bin/env", image, *_nice_prefix(hcfg), "/bin/bash", "--noprofile", "--norc", "-c", "unshare -Urn true"]


def _userns_restrict():
    try:
        return Path("/proc/sys/kernel/apparmor_restrict_unprivileged_userns").read_text().strip() or "?"
    except OSError:
        return "?"


def _probe_error(stderr, image, hcfg):
    s = stderr or ""
    lo = s.lower()
    prof = hcfg.get("docker_apparmor_profile") or "docker-default"
    if ("permission denied" in lo and "docker.sock" in lo) or "cannot connect to the docker daemon" in lo:
        return "cannot reach the docker daemon (is it running, and is this user in the docker group?)"
    if any(x in lo for x in ("no such image", "unable to find image", "pull access denied")):
        return "docker_image is not present locally; pull it once with docker pull"
    if "apparmor" in lo and any(x in lo for x in ("not found", "profile", "does not exist")):
        return f"AppArmor profile {prof} is not loaded (sudo apparmor_parser -r /etc/apparmor.d/{prof})"
    if any(x in lo for x in ("uid_map", "gid_map", "setgroups")):
        return (f"user namespaces are blocked by AppArmor in the container (kernel.apparmor_restrict_unprivileged_userns={_userns_restrict()}); "
                "set docker_apparmor_profile to a profile that allows userns")
    if "unshare failed" in lo and "operation not permitted" in lo:
        return 'unshare is blocked in the container (seccomp or AppArmor); set docker_seccomp ("unconfined" or a profile file) and docker_apparmor_profile'
    if any(x in lo for x in ("ionice", "nice", "/bin/bash")) and ("not found" in lo or "no such file" in lo):
        return "the image lacks ionice, nice or /bin/bash"
    lits = [image]
    first = image.split("/", 1)[0]
    if "/" in image and ("." in first or ":" in first or first == "localhost"):  # docker's rule for a registry component
        lits += [first, first.split(":", 1)[0]]
    return "docker probe failed: " + redact_hosts(s.strip()[:2000], hcfg, lits)[0][:160]  # redact before cutting


def probe_docker(image, hcfg, force=False):
    """(ok, err). Only successes are cached (keyed on image and security options), so a fix takes effect on the next start."""
    if not shutil.which("docker"):
        return False, "docker is not installed"
    if not image:
        return False, 'sandbox "docker" needs docker_image in .claude/bitbake.json or the host config'
    cache = state_root() / "docker-probe.json"
    key = hashlib.sha256(json.dumps([image, hcfg.get("docker_apparmor_profile", ""), hcfg.get("docker_seccomp", "default"),
                                     os.getuid(), os.getgid(), hcfg["ionice_class"], hcfg["ionice_level"], hcfg["nice"]]).encode()).hexdigest()
    c = _read_json(cache)
    if not force and c.get("ok") is True and c.get("key") == key and time.time() - c.get("ts", 0) < _PROBE_TTL:
        return True, ""
    try:
        r = subprocess.run(docker_probe_argv(image, hcfg), capture_output=True, text=True, timeout=45, stdin=subprocess.DEVNULL,
                           env=_docker_client_env())
    except subprocess.TimeoutExpired:
        return False, "docker probe failed: timed out after 45s"
    except (OSError, BitbakeError) as e:
        return False, f"docker probe failed: {str(e)[:100]}"
    if r.returncode != 0:
        return False, _probe_error(r.stderr, image, hcfg) if (r.stderr or "").strip() else f"docker probe failed: exit {r.returncode}"
    try:
        _mkdirs(state_root())
        _write_json(cache, {"ts": time.time(), "key": key, "ok": True})
    except OSError:
        pass
    return True, ""


def _docker_signal(name, sig):
    """Best effort: `docker kill --signal=SIG NAME` (errors ignored)."""
    exe = shutil.which("docker")
    if not exe or not RE_CONTAINER.fullmatch(name):
        return
    try:
        subprocess.run([exe, "kill", f"--signal={sig.name}", name], timeout=10, capture_output=True, stdin=subprocess.DEVNULL,
                       env=_docker_client_env())
    except (OSError, subprocess.TimeoutExpired):
        pass


def _docker_rm(name):
    """Best effort: `docker rm -f NAME` (with --rm the container is usually gone already)."""
    exe = shutil.which("docker")
    if not exe or not RE_CONTAINER.fullmatch(name):
        return
    try:
        subprocess.run([exe, "rm", "-f", name], timeout=30, capture_output=True, stdin=subprocess.DEVNULL, env=_docker_client_env())
    except (OSError, subprocess.TimeoutExpired):
        pass


# ---------- job store ----------

def project_key(root):
    return hashlib.sha256(os.path.realpath(root).encode()).hexdigest()[:16]


def project_dir(root):
    return state_root() / project_key(root)


def new_job_id():
    return f"bb-{time.strftime('%Y%m%d-%H%M%S')}-{secrets.token_hex(3)}"


def _jobs(root):
    """Job ids of this project, oldest first."""
    d = project_dir(root)
    try:
        return sorted(n for n in os.listdir(d) if RE_JOB.fullmatch(n) and (d / n).is_dir() and not (d / n).is_symlink())
    except OSError:
        return []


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
    """sandbox docker: remove the job's container (derived name). sandbox none: kill a bitbake server this job left
    behind in its build dir (identified by bitbake.lock)."""
    if job.get("sandbox") == "docker":
        if isinstance(job.get("project"), str) and isinstance(job.get("id"), str) and RE_JOB.fullmatch(job["id"]):
            name = container_name(job["project"], job["id"])
            if RE_CONTAINER.fullmatch(name):
                _docker_rm(name)
        return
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
    elif hcfg["sandbox"] == "docker":
        ok, err = probe_docker(pcfg.get("docker_image") or hcfg["docker_image"], hcfg)
        if not ok:
            raise BitbakeError(err)
    display =shlex.join(["bitbake", *bitbake_args(target, task, force, keep_going), str(pcfg["init_script"])])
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
        env = dict(os.environ)
        env.pop("NIU_BITBAKE_MACHINE_FD", None)
        if mfd is not None:
            env["NIU_BITBAKE_MACHINE_FD"] = str(mfd)
        try:
            subprocess.Popen(_runner_cmd(jd, pfd), start_new_session=True, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL, close_fds=True, pass_fds=tuple(fds), env=env)
        except OSError as e:
            _update_job(jd, state="failed", ended=time.time(), notes=[f"runner could not start: {e}"])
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
        self.tail = collections.deque(maxlen=5000)
        self.capped = False
        self.done = self.total = self.errors = self.warnings = 0
        self.running = collections.deque(maxlen=5)

    def feed(self, chunk):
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


def _killpg(pgid, sig):
    try:
        os.killpg(pgid, sig)
    except OSError:
        pass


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
    con = None
    state, rc, reason = "failed", None, None
    try:
        pcfg, hcfg = load_project_config(root), load_host_config()
        masks, mnotes = compute_masks(root, pcfg, hcfg) if hcfg["sandbox"] in ("bwrap", "docker") else ([], [])
        for n in mnotes + pcfg["notes"]:
            _rlog(jd, n)
        argv, env = build_command(root, pcfg, hcfg, job["target"], job.get("task"), job.get("force"), job.get("keep_going"), masks,
                                  job_id=job["id"])
        cname = container_name(root, job["id"]) if hcfg["sandbox"] == "docker" else None
        con = _Console(jd, int(hcfg["console_cap_mb"] * (1 << 20)))
        p = subprocess.Popen(argv, cwd=str(root), env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                             stderr=subprocess.STDOUT, start_new_session=True, close_fds=True)
        deadline = time.monotonic() + pcfg["max_hours"] * 3600
        grace = hcfg["cancel_grace_s"]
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
                    if cname:  # the client is not signalled (--sig-proxy=false), so bitbake gets one SIGINT, not two
                        _docker_signal(cname, steps[stage][1])
                    else:
                        _killpg(p.pid, steps[stage][1])
                    stage += 1
            if now - last_prog >= 30:
                last_prog = now
                _write_json(jd / "progress.json", con.snapshot())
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
        if cname:
            _docker_rm(cname)
        try:
            p.stdout.close()
        except OSError:
            pass
        state = "succeeded" if rc == 0 else (reason or "failed")
    except (BitbakeError, OSError, ValueError) as e:
        _rlog(jd, f"runner error: {str(e)[:300]}")
        state = "failed"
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
    _cleanup_orphans(job)
    prog = con.snapshot() if con else {}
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

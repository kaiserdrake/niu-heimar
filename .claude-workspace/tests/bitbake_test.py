#!/usr/bin/env python3
"""Tests for local_bitbake: niu_bitbake (config, command, jobs, locks, runner, redaction), `niu-bitbake`, `niu-agent bitbake`
and the MCP tools. A fake bitbake (tests/fixtures/bitbake), fake Ollama servers, isolated state. No network, no real build."""
import json
import os
import re
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace

WS = Path(__file__).resolve().parents[2]
SH = WS / ".claude-workspace"
FXT = SH / "tests" / "fixtures" / "bitbake"
CLI = SH / "bin" / "niu-bitbake"
AGENT = SH / "bin" / "niu-agent"
MCP = SH / "bin" / "niu-local-mcp"
HOME = Path(os.path.expanduser("~"))
tmp = Path(tempfile.mkdtemp())
passed = failed = 0
KEY = "gwk-7f3a9c2e51d84b60a1f9"
JOBRE = re.compile(r"bb-[0-9]{8}-[0-9]{6}-[0-9a-f]{6}")


def check(cond, msg):
    global passed, failed
    if cond:
        passed += 1
    else:
        failed += 1
        print(f"FAIL: {msg}")


# ---------- fake Ollama ----------
class Fake:
    def __init__(self, models, reply="DIGEST ANSWER"):
        self.models, self.chats, self.hits, self.reply, self.fail = list(models), [], [], reply, False
        s = socket.socket(); s.bind(("127.0.0.1", 0)); self.port = s.getsockname()[1]; s.close()
        fake = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _send(self, obj, code=200):
                b = json.dumps(obj).encode()
                self.send_response(code); self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)

            def do_GET(self):
                fake.hits.append(("GET", self.path, self.headers.get("Authorization")))
                if fake.fail:
                    return self._send({"error": "down"}, 500)
                self._send({"version": "0.99.0"} if self.path == "/api/version" else {"models": [{"name": m} for m in fake.models]})

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
                fake.hits.append(("POST", self.path, self.headers.get("Authorization")))
                if fake.fail:
                    return self._send({"error": "down"}, 500)
                fake.chats.append(body)
                self._send({"model": "qwen3:14b", "message": {"role": "assistant", "content": fake.reply}})

        self.srv = ThreadingHTTPServer(("127.0.0.1", self.port), H)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    @property
    def url(self):
        return f"http://127.0.0.1:{self.port}"

    def stop(self):
        self.srv.shutdown(); self.srv.server_close()


lite = Fake(["auto:digest"])
agentep = Fake(["qwen2.5-coder:3b"])

# ---------- isolated environment ----------
state = tmp / "state"; state.mkdir(mode=0o700)
keyfile = tmp / "gw.key"
fd_ = os.open(keyfile, os.O_WRONLY | os.O_CREAT, 0o600); os.write(fd_, (KEY + "\n").encode()); os.close(fd_)
OLLAMA_CFG, HOST_CFG = tmp / "ollama.json", tmp / "bitbake-host.json"
os.environ.update(NIU_EVENTS_DB=str(state / "events.db"), NIU_OLLAMA_CONFIG=str(OLLAMA_CFG), NIU_BITBAKE_HOST_CONFIG=str(HOST_CFG),
                  NIU_LOCAL_USAGE_LEDGER=str(tmp / "usage.jsonl"))
for k in ("OLLAMA_REMOTE_BASE_URL", "OLLAMA_LOCAL_BASE_URL"):
    os.environ.pop(k, None)
sys.path.insert(0, str(SH / "lib"))
import niu_bitbake as nb  # noqa: E402
import niu_ollama as no  # noqa: E402
import niu_runs as nr  # noqa: E402


def write_ollama(lite_models=None, allowed=("*",), with_lite=True, lite_url=None):
    eps = {"local": {"url": agentep.url, "label": "CPU", "priority": 1, "mode": "agent", "allowed_domains": ["*"],
                     "models": {"search": "qwen2.5-coder:3b", "ask": "qwen2.5-coder:3b", "logs": "qwen2.5-coder:3b",
                                "ci": "qwen2.5-coder:3b", "git": "qwen2.5-coder:3b"}, "digest_context_chars": 6000}}
    if with_lite:
        eps["local-lite"] = {"url": lite_url or lite.url, "label": "GW", "priority": 2, "mode": "lite", "allowed_domains": list(allowed),
                             "models": {"bitbake": "auto:digest"} if lite_models is None else lite_models,
                             "api_key_file": str(keyfile), "digest_context_chars": 6000, "num_ctx": 8192}
    OLLAMA_CFG.write_text(json.dumps({"endpoints": eps, "timeouts": {"bitbake": 60}, "max_output_chars": 8000}))
    (state / "ollama-health.json").unlink(missing_ok=True)


HOST_BASE = {"sandbox": "none", "extra_write_dirs": [], "hide_paths": [], "min_free_gb": 0, "cancel_grace_s": [1, 1, 1],
             "private_domains": nb.DEFAULT_HOST["private_domains"] + ["acmecorp.test"], "single_build_per_machine": True}


def write_host(**over):
    HOST_CFG.write_text(json.dumps({**HOST_BASE, **over}))


PCFG = {"version": 1, "init_script": "layers/poky/oe-init-build-env", "build_dir": "build", "machine": "qemux86-64", "distro": "poky",
        "targets": ["core-image-minimal", "virtual/kernel", "busybox"], "tasks": ["build", "fetch", "compile"], "allow_force": False,
        "max_hours": 1, "network": True}

FIX, created = {}, {}
for dom in ("WORK", "PERSONAL"):
    created[dom] = not (WS / dom).exists()
    FIX[dom] = WS / dom / ".niu-test-bitbake"
    shutil.rmtree(FIX[dom], ignore_errors=True)


def setcfg(root, **over):
    cfg = {**PCFG, **over}
    cfg = {k: v for k, v in cfg.items() if v is not None}
    (root / ".claude" / "bitbake.json").write_text(json.dumps(cfg))


def mkproj(dom, name, **over):
    root = FIX[dom] / name
    shutil.rmtree(root, ignore_errors=True)
    (root / ".claude").mkdir(parents=True)
    poky = root / "layers" / "poky"; poky.mkdir(parents=True)
    for f in ("oe-init-build-env", "bitbake"):  # copied in: the sandbox hides the workspace config dir
        shutil.copy2(FXT / f, poky / f)
    (root / ".gitignore").write_text("build/\n")
    subprocess.run(["git", "-C", str(root), "init", "-q"], check=True, capture_output=True)
    (root / "build").mkdir()
    setcfg(root, **over)
    return root.resolve()


def fake(root, **cfg):
    shutil.rmtree(root / "build", ignore_errors=True)
    (root / "build").mkdir()
    (root / "build" / ".fake-bitbake.json").write_text(json.dumps(cfg))


def clear_jobs(root):
    shutil.rmtree(nb.project_dir(root), ignore_errors=True)


def marker_procs(root):
    pat = (str(root) + "/layers/poky/").encode()
    out = []
    for p in Path("/proc").iterdir():
        if p.name.isdigit() and int(p.name) != os.getpid():
            try:
                if pat in (p / "cmdline").read_bytes():
                    out.append(int(p.name))
            except OSError:
                pass
    return out


def alive(pid):
    try:
        raw = Path(f"/proc/{pid}/stat").read_text()
        return raw[raw.rindex(")") + 2] != "Z"
    except (OSError, ValueError):
        return False


def reap(pid):
    try:
        os.waitpid(pid, os.WNOHANG)
    except OSError:
        pass


def until(fn, timeout=30, step=0.1):
    end = time.time() + timeout
    while time.time() < end:
        v = fn()
        if v:
            return v
        time.sleep(step)
    return fn()


def runner_done(root):
    fd = nb._try_lock(nb.project_dir(root) / "lock")
    if fd is None:
        return False
    os.close(fd)
    return True


def latest(root):
    ids = nb._jobs(root)
    return nb.project_dir(root) / ids[-1] if ids else None


def run_to_end(root, target="core-image-minimal", timeout=120, rss=None, **kw):
    """start, wait for the runner to exit, return (job_id, job dict)."""
    r = nb.start(root, target, **kw)
    jid = r["job_id"]
    jd = nb.project_dir(root) / jid
    base = [None]

    def done():
        if rss is not None:
            j = nb._read_job(jd)
            pid = j.get("pid")
            if pid:
                try:
                    kb = int(re.search(r"VmHWM:\s+(\d+)", Path(f"/proc/{pid}/status").read_text()).group(1))
                    base[0] = base[0] or kb
                    rss.append((kb, base[0]))
                except (OSError, AttributeError):
                    pass
        return runner_done(root) and nb._read_job(jd).get("state") not in nb.ACTIVE
    until(done, timeout, 0.05 if rss is not None else 0.2)
    return jid, nb._read_job(jd)


def rejects(fn, msg, want=None):
    try:
        fn()
        check(False, f"{msg}: accepted")
    except nb.BitbakeError as e:
        check(want is None or want in str(e), f"{msg}: wrong reason: {e}")
    except Exception as e:  # noqa: BLE001
        check(False, f"{msg}: raised {type(e).__name__}: {e}")


def fargv(root=None):
    try:
        return json.loads(((root or A) / "build" / "fake-argv.json").read_text())
    except (OSError, ValueError):
        return None


def user_msg(chat):
    return chat["messages"][1]["content"]


CANARIES = {
    "url_cred": "fatal: unable to access 'https://svcuser:pw0rdSECRET@git.corp.example/x/y.git/'",
    "pswd": "SRC_URI git://cache.acmecorp.test/repo;protocol=https;user=admin;pswd=hunter2",
    "glpat": "using token glpat-AbCdEfGhIjKlMnOpQr12345",
    "tail": "ssh: connect to host build1.tail1234.ts.net port 22: Connection refused",
    "cgnat": "connecting to 100.101.102.103 timed out",
    "rfc1918": "mirror 10.1.2.3 refused",
    "private": "download from https://cache.acmecorp.test/dl/foo.tar.gz failed",
    "key": f"debug: gateway key {KEY} leaked",
}
FORBIDDEN = ["svcuser", "pw0rdSECRET", "git.corp.example", "hunter2", "glpat-AbCdEf", "build1.tail1234", "100.101.102.103",
             "10.1.2.3", "acmecorp", KEY]


def leaks(text):
    return [f for f in FORBIDDEN if f in text]


MCP_PROCS = []


class Mcp:
    def __init__(self, proj):
        self.p = subprocess.Popen([sys.executable, str(MCP)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
                                  env=dict(os.environ, NIU_PROJECT_DIR=str(proj)))
        MCP_PROCS.append(self.p)
        self.i = 0
        self.rpc("initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t"}})
        self.p.stdin.write(json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}) + "\n"); self.p.stdin.flush()

    def rpc(self, method, params=None):
        self.i += 1
        self.p.stdin.write(json.dumps({"jsonrpc": "2.0", "id": self.i, "method": method, "params": params or {}}) + "\n"); self.p.stdin.flush()
        return json.loads(self.p.stdout.readline())

    def call(self, name, args=None):
        r = self.rpc("tools/call", {"name": name, "arguments": args or {}})["result"]
        return r["content"][0]["text"], r.get("isError", False)


def cli(*args, cwd, extra_env=None):
    r = subprocess.run([sys.executable, str(CLI), *args, "--json", "--cwd", str(cwd)], capture_output=True, text=True, timeout=120,
                       env=dict(os.environ, **(extra_env or {})), stdin=subprocess.DEVNULL)
    try:
        return r.returncode, json.loads(r.stdout)
    except ValueError:
        print("niu-bitbake output:", r.stdout, r.stderr[-300:])
        return r.returncode, {}


holder = None
try:
    write_ollama()
    write_host()
    A = mkproj("WORK", "app")
    B = mkproj("PERSONAL", "other")
    for rel, txt in ((".env", "SECRET=1\n"), (".env.local", "SECRET=2\n"), (".env.example", "EXAMPLE=1\n"), ("layers/.env.production", "S=3\n"),
                     ("keys.pem", "KEYDATA\n"), ("secrets/token.txt", "T\n")):
        (A / rel).parent.mkdir(parents=True, exist_ok=True)
        (A / rel).write_text(txt)
    (A / ".claude" / "protected-paths").write_text("keys.pem\nsecrets/\nbuild/tmp/protected\n")

    # ================= 1. validation =================
    pc = nb.load_project_config(A)
    check(pc["build_dir"] == str(A / "build") and pc["targets"] == PCFG["targets"], "valid config loads")
    # config absent: clear message, nothing spawned
    (A / ".claude" / "bitbake.json").rename(A / ".claude" / "bitbake.json.off")
    rejects(lambda: nb.start(A, "core-image-minimal"), "config absent", "not configured: create .claude/bitbake.json")
    check(not nb.project_dir(A).exists() and nb.status(A).get("configured") is False, "config absent: no job dir, status configured:false")
    (A / ".claude" / "bitbake.json.off").rename(A / ".claude" / "bitbake.json")
    # targets
    rejects(lambda: nb.start(A, "linux-yocto"), "target not in the allowlist", "allowlist")
    for bad in ("-c", "a;b", "../x", "virtual/../x", "Foo", "", "a b", "x" * 101, "$(id)"):
        rejects(lambda b=bad: nb.check_request(pc, b, None, False, False), f"target {bad!r}")
    anyp = dict(pc, allow_any_recipe=True)
    check(nb.check_request(anyp, "linux-yocto", None, False, False)[0] == "linux-yocto", "allow_any_recipe accepts a regex-valid recipe")
    rejects(lambda: nb.check_request(anyp, "-c", None, False, False), "allow_any_recipe still enforces the regex")
    rejects(lambda: nb.check_request(anyp, "a;b", None, False, False), "allow_any_recipe still enforces the regex (;)")
    # tasks
    check(nb.check_request(pc, "busybox", "do_fetch", False, False) == ("busybox", "fetch"), "do_ prefix is normalized")
    rejects(lambda: nb.check_request(pc, "busybox", "install", False, False), "task not allowed", "allowlist")
    rejects(lambda: nb.check_request(pc, "busybox", "clean", False, False), "clean not listed", "allowlist")
    rejects(lambda: nb.check_request(pc, "busybox", "do_cleanall", False, False), "cleanall not listed")
    for bad in ("Bad", "a;b", "-f", "x" * 50, "do_"):
        rejects(lambda b=bad: nb.check_request(pc, "busybox", b, False, False), f"task {bad!r}")
    setcfg(A, tasks=["build", "clean"])
    check(nb.check_request(nb.load_project_config(A), "busybox", "clean", False, False)[1] == "clean", "clean accepted when listed explicitly")
    # force
    setcfg(A)
    rejects(lambda: nb.check_request(pc, "busybox", None, True, False), "force without a task", "needs a task")
    rejects(lambda: nb.check_request(pc, "busybox", "fetch", True, False), "force without allow_force", "allow_force")
    setcfg(A, allow_force=True)
    pcf = nb.load_project_config(A)
    check(nb.bitbake_args("busybox", "fetch", True, True) == ["-k", "-c", "fetch", "-f", "busybox"]
          and nb.check_request(pcf, "busybox", "fetch", True, True) == ("busybox", "fetch"), "force + task + allow_force -> -k -c fetch -f TARGET")
    setcfg(A)
    # build_dir
    outside = tmp / "elsewhere"; outside.mkdir()
    (A / "linkbuild").symlink_to(outside)
    for bd, why in (("../out", "outside"), ("linkbuild", "symlink to outside"), (".", "project root"), ("build/../..", "escapes"), ("/tmp/x", "absolute"),
                    (".git/b", "under .git"), (".claude/b", "under .claude"), ("", "empty"), ("keys.pem/x", "protected path")):
        setcfg(A, build_dir=bd)
        rejects(lambda: nb.load_project_config(A), f"build_dir {why} ({bd!r})")
    (A / "linkbuild").unlink()
    # init_script
    (A / "layers" / "poky" / "setup.sh").write_text("x\n")
    (A / "layers" / "evil").mkdir(exist_ok=True)
    (A / "layers" / "evil" / "oe-init-build-env").symlink_to(FXT / "oe-init-build-env")
    for ini, why in (("layers/poky/setup.sh", "wrong basename"), ("layers/evil/oe-init-build-env", "symlink to a file outside the project"),
                     ("/etc/passwd", "absolute outside path"), ("../oe-init-build-env", "outside"), ("layers/poky/nope/oe-init-build-env", "missing"),
                     ("layers/poky", "a directory")):
        setcfg(A, init_script=ini)
        rejects(lambda: nb.load_project_config(A), f"init_script {why}")
    setcfg(A)
    # machine / distro / numbers / version
    for k, v in (("machine", "a b"), ("machine", "../x"), ("distro", "x;y"), ("max_hours", 0), ("max_hours", -1), ("max_hours", True),
                 ("max_hours", "5"), ("bb_number_threads", 0), ("version", 2), ("targets", ["Bad;Name"]), ("tasks", ["x y"])):
        setcfg(A, **{k: v})
        rejects(lambda: nb.load_project_config(A), f"config {k}={v!r}")
    (A / ".claude" / "bitbake.json").write_text("{not json")
    rejects(lambda: nb.load_project_config(A), "malformed json", "invalid")
    (A / ".claude" / "bitbake.json").unlink()
    (A / ".claude" / "bitbake.json").symlink_to(outside / "x.json")
    rejects(lambda: nb.load_project_config(A), "config symlinked outside the project", "inside the project")
    (A / ".claude" / "bitbake.json").unlink()
    setcfg(A, bb_number_threads=9999, parallel_make=9999, network=False)
    pcx = nb.load_project_config(A)
    check(pcx["bb_number_threads"] == (os.cpu_count() or 1) and pcx["parallel_make"] == (os.cpu_count() or 1), "thread counts clamp to cpu_count")
    check(nb.build_command(A, pcx, nb.load_host_config(), "busybox", None, False, False)[1].get("BB_NO_NETWORK") == "1", "network:false -> BB_NO_NETWORK=1")
    setcfg(A)
    # max_hours above the host cap
    setcfg(A, max_hours=100)
    rejects(lambda: nb.build_command(A, nb.load_project_config(A), nb.load_host_config(), "busybox", None, False, False), "max_hours above cap", "host cap")
    rejects(lambda: nb.start(A, "busybox"), "start with max_hours above the cap", "host cap")
    setcfg(A)
    # host config: extra_write_dirs
    shared = tmp / "shared"; shared.mkdir()
    for bad, why in (("/", "root"), (str(HOME), "HOME"), (str(WS), "workspace root"), (str(B), "another workspace project"), (str(WS / "WORK"), "domain dir"),
                     (str(state), "niu state dir"), (str(state / "bitbake"), "inside niu state"), ("relative/dir", "relative"), (str(tmp / "nope"), "missing"),
                     (str(WS.parent), "workspace parent")):
        write_host(extra_write_dirs=[bad])
        rejects(nb.load_host_config, f"extra_write_dirs {why}")
    write_host(extra_write_dirs=[str(shared)])
    check(nb.load_host_config()["extra_write_dirs"] == [str(shared.resolve())], "extra_write_dirs accepts an existing dir outside the workspace")
    for k, v in (("sandbox", "podman"), ("cancel_grace_s", [1, 2]), ("nice", 99), ("hide_paths", "x"), ("env_passthrough", [1])):
        write_host(**{k: v})
        rejects(nb.load_host_config, f"host {k}={v!r}")
    HOST_CFG.write_text("{bad")
    rejects(nb.load_host_config, "host config malformed")
    # host config: docker keys
    write_host(sandbox="docker")
    hdk = nb.load_host_config()
    check(hdk["sandbox"] == "docker" and hdk["docker_image"] == "" and hdk["docker_seccomp"] == "default" and hdk["docker_network"] == "host"
          and hdk["docker_apparmor_profile"] == "", f"sandbox docker accepted with neutral defaults: {hdk['sandbox']}")
    seccomp_file = tmp / "seccomp.json"; seccomp_file.write_text("{}")
    for k, v in (("docker_apparmor_profile", "a b"), ("docker_apparmor_profile", "unconfined"), ("docker_apparmor_profile", "../x"),
                 ("docker_seccomp", "relative.json"), ("docker_seccomp", "/no/such/file"), ("docker_seccomp", "maybe"),
                 ("docker_network", "none"), ("docker_network", "bridge2"), ("docker_home_ro", ["/etc"]), ("docker_home_ro", ["~"]),
                 ("docker_home_ro", ["~/../x"]), ("docker_home_ro", "x"), ("docker_image", "-v"), ("docker_image", 5)):
        write_host(sandbox="docker", **{k: v})
        rejects(nb.load_host_config, f"host {k}={v!r}")
    write_host(sandbox="docker", docker_apparmor_profile="niu-test.prof", docker_seccomp=str(seccomp_file), docker_network="bridge",
               docker_image="registry.invalid:5000/niu/fake-yocto:1", hide_paths=["~/.claude"], docker_home_ro=["~/.ssh", "~/.claude/x", "~/.ssh"])
    hdk = nb.load_host_config()
    check(hdk["docker_apparmor_profile"] == "niu-test.prof" and hdk["docker_seccomp"] == str(seccomp_file) and hdk["docker_network"] == "bridge"
          and hdk["docker_home_ro"] == [str(HOME / ".ssh")], f"valid docker keys accepted; home_ro expanded, hide_paths entries dropped: {hdk['docker_home_ro']}")
    write_host(sandbox="docker", docker_seccomp="unconfined")
    check(nb.load_host_config()["docker_seccomp"] == "unconfined", "docker_seccomp unconfined accepted")
    # project docker_image
    IMG = "registry.invalid:5000/niu/fake-yocto:1"
    for v in ("-v", "a b", "Upper/x", "x;y", "a" * 300, 5):
        setcfg(A, docker_image=v)
        rejects(lambda: nb.load_project_config(A), f"project docker_image {v!r}"[:60], "docker_image")
    for v in (IMG, "registry.invalid:5000/niu/fake-yocto@sha256:" + "0" * 64, "ubuntu:24.04"):
        setcfg(A, docker_image=v)
        check(nb.load_project_config(A)["docker_image"] == v, f"project docker_image accepted: {v}")
    setcfg(A)
    check(nb.load_project_config(A)["docker_image"] is None, "project docker_image absent -> None")
    # sandbox docker without an image anywhere: refused, nothing created
    write_host(sandbox="docker")
    rejects(lambda: nb.build_command(A, nb.load_project_config(A), nb.load_host_config(), "busybox", None, False, False), "docker without image", "docker_image")
    rejects(lambda: nb.start(A, "busybox"), "start: docker without image", "docker_image")
    check(not nb.project_dir(A).exists(), "docker without image: no job dir")
    # fallback when the host config file is absent: built-in defaults
    os.environ["NIU_BITBAKE_HOST_CONFIG"] = str(tmp / "no-such-host.json")
    hd = nb.load_host_config()
    check(hd["sandbox"] == "bwrap" and hd["single_build_per_machine"] is True and hd["cancel_grace_s"] == [60, 30, 10], "missing host config -> DEFAULT_HOST")
    os.environ["NIU_BITBAKE_HOST_CONFIG"] = str(HOST_CFG)
    write_host(min_free_gb=900000)
    rejects(lambda: nb.start(A, "busybox"), "low disk", "low disk")
    write_host()
    check(not nb.project_dir(A).exists(), "no refusal above created a job dir")

    # ================= 2. build_command snapshot =================
    key_masked = str(keyfile)
    hidden = tmp / "hidden"; hidden.mkdir()
    write_host(sandbox="bwrap", nice=10, ionice_class=2, ionice_level=6, extra_write_dirs=[str(shared)], hide_paths=[str(hidden)],
               env_passthrough=["http_proxy", "ANTHROPIC_API_KEY", "GITHUB_TOKEN", "NIU_EVENTS_DB"])
    saved = {k: os.environ.get(k) for k in ("http_proxy", "ANTHROPIC_API_KEY", "GITHUB_TOKEN", "NIU_SECRET_X")}
    os.environ.update(http_proxy="http://proxy.invalid:3128", ANTHROPIC_API_KEY="sk-ant-xx", GITHUB_TOKEN="ghp_xx", NIU_SECRET_X="x")
    pcs, hcs = nb.load_project_config(A), nb.load_host_config()
    masks, mnotes = nb.compute_masks(A, pcs, hcs)
    argv, env = nb.build_command(A, pcs, hcs, "core-image-minimal", "fetch", False, True, masks)
    for k, v in saved.items():
        os.environ.pop(k, None) if v is None else os.environ.__setitem__(k, v)
    check(argv[:7] == ["ionice", "-c", "2", "-n", "6", "nice", "-n"] and argv[7] == "10" and argv[8] == "bwrap", f"ionice/nice/bwrap prefix: {argv[:9]}")

    def seq(a, s):
        for i in range(len(a) - len(s) + 1):
            if a[i:i + len(s)] == s:
                return i
        return -1
    i_ws, i_proj = seq(argv, ["--tmpfs", str(WS)]), seq(argv, ["--bind", str(A), str(A)])
    check(0 < seq(argv, ["--ro-bind", "/", "/"]) < i_ws < i_proj, f"ro-bind / then workspace tmpfs then project bind: {i_ws} {i_proj}")
    check(seq(argv, ["--bind", str(shared.resolve()), str(shared.resolve())]) > i_proj, "extra_write_dirs bound after the project")
    for flag in ("--die-with-parent", "--unshare-pid", "--unshare-ipc", "--new-session", "--clearenv"):
        check(flag in argv, f"bwrap flag {flag}")
    masked = {argv[i + 2] for i in range(len(argv) - 2) if argv[i:i + 2] == ["--ro-bind", "/dev/null"]}
    tmpfs = {argv[i + 1] for i in range(len(argv) - 1) if argv[i] == "--tmpfs"}
    for f in (A / ".env", A / ".env.local", A / "layers" / ".env.production", A / "keys.pem", Path(key_masked)):
        check(str(f) in masked and argv.index(str(f)) > i_proj, f"file masked after the project bind: {f.name}")
    check(str(A / ".env.example") not in argv, ".env.example is not masked")
    check(str(A / "secrets") in tmpfs and str(state) in tmpfs and str(hidden) in tmpfs and "/tmp" in tmpfs, f"dirs masked: protected dir, state dir, hide_paths: {sorted(tmpfs)}")
    check(argv[seq(argv, ["--chdir", str(A)])] == "--chdir", "--chdir project")
    keys = [argv[i + 1] for i in range(len(argv) - 2) if argv[i] == "--setenv"]
    check(not [k for k in keys + list(env) if re.search(r"ANTHROPIC|TOKEN|NIU_|SECRET", k)], f"no secret-looking env: {keys}")
    check(env.get("http_proxy") == "http://proxy.invalid:3128" and env["MACHINE"] == "qemux86-64" and env["DISTRO"] == "poky", "passthrough + machine/distro env")
    check("MACHINE" in env["BB_ENV_PASSTHROUGH_ADDITIONS"].split() and env["PATH"] == "/usr/local/bin:/usr/bin:/bin" and env["TERM"] == "dumb", "BB_ENV_PASSTHROUGH_ADDITIONS, PATH, TERM")
    SCRIPT = '''cd -- "$1" || exit 97
if [ -n "$3" ]; then . "$2" "$3" >/dev/null || exit 98; else . "$2" >/dev/null || exit 98; fi
shift 3
exec bitbake "$@"
'''
    check(nb.SCRIPT == SCRIPT, "SCRIPT constant is unchanged")
    i_sc = argv.index(SCRIPT)
    check(argv[i_sc - 4:i_sc] == ["/bin/bash", "--noprofile", "--norc", "-c"] and argv[i_sc - 5] == "--", "-- /bin/bash --noprofile --norc -c SCRIPT")
    check(argv[i_sc + 1:] == ["niu-bitbake", str(A), str(A / "layers/poky/oe-init-build-env"), str(A / "build"), "-k", "-c", "fetch", "core-image-minimal"],
          f"caller values only as positional parameters after the script: {argv[i_sc + 1:]}")
    check("core-image-minimal" not in argv[:i_sc] and argv.count("fetch") == 1, "target/task never appear before the script")
    write_host()
    argv2, _ = nb.build_command(A, pcs, nb.load_host_config(), "busybox", None, False, False)
    check("bwrap" not in argv2 and "--clearenv" not in argv2 and argv2[0] == "ionice" and argv2[8] == "/bin/bash", "sandbox none drops the bwrap segment")

    # ================= 2b. build_command snapshot, sandbox docker (fake image, nothing is run) =================
    which_save = nb.shutil.which
    nb.shutil.which = lambda n, *a, **k: "/usr/bin/docker" if n == "docker" else which_save(n, *a, **k)
    DJOB = "bb-20261130-120000-abcdef"
    dhost = dict(sandbox="docker", docker_image=IMG, nice=10, ionice_class=2, ionice_level=6, extra_write_dirs=[str(shared)], hide_paths=[str(hidden)],
                 env_passthrough=["http_proxy", "ANTHROPIC_API_KEY", "GITHUB_TOKEN", "NIU_EVENTS_DB"])
    write_host(**dhost)
    saved = {k: os.environ.get(k) for k in ("http_proxy", "ANTHROPIC_API_KEY", "GITHUB_TOKEN", "NIU_SECRET_X", "DOCKER_HOST")}
    os.environ.update(http_proxy="http://proxy.invalid:3128", ANTHROPIC_API_KEY="sk-ant-xx", GITHUB_TOKEN="ghp_xx", NIU_SECRET_X="x",
                      DOCKER_HOST="unix:///run/user/1/docker.sock")
    try:
        pcs, hcs = nb.load_project_config(A), nb.load_host_config()
        masks, _ = nb.compute_masks(A, pcs, hcs)
        dargv, denv = nb.build_command(A, pcs, hcs, "core-image-minimal", "fetch", False, True, masks, job_id=DJOB)
        dargv0, _ = nb.build_command(A, pcs, hcs, "core-image-minimal", "fetch", False, True)
        hcs_n = nb.load_host_config()
        write_host(**dhost, docker_network="bridge", docker_apparmor_profile="niu-test.prof", docker_seccomp="unconfined")
        dargv_b, _ = nb.build_command(A, pcs, nb.load_host_config(), "busybox", None, False, False)
        write_host(**dhost)
        setcfg(A, network=False)
        dargv_n, _ = nb.build_command(A, nb.load_project_config(A), hcs_n, "busybox", None, False, False)
        setcfg(A)
        comma = tmp / "sh,ared"; comma.mkdir()
        rejects(lambda: nb.build_command(Path(str(A) + ",x"), pcs, hcs, "busybox", None, False, False), "docker: project root with a comma", "','")
        write_host(**{**dhost, "extra_write_dirs": [str(comma)]})
        rejects(lambda: nb.build_command(A, pcs, nb.load_host_config(), "busybox", None, False, False), "docker: extra dir with a comma", "','")
        write_host(**dhost)
        uid_save = nb.os.getuid
        nb.os.getuid = lambda: 0
        try:
            rejects(lambda: nb.build_command(A, pcs, hcs, "busybox", None, False, False), "docker as root", "root")
        finally:
            nb.os.getuid = uid_save
    finally:
        nb.shutil.which = which_save
        for k, v in saved.items():
            os.environ.pop(k, None) if v is None else os.environ.__setitem__(k, v)
    dname = nb.container_name(A, DJOB)
    check(dargv[:2] == ["/usr/bin/docker", "run"] and all(f in dargv for f in ("--rm", "--init", "--sig-proxy=false")) and seq(dargv, ["--pull", "never"]) > 0,
          f"docker run --rm --init --pull never --sig-proxy=false: {dargv[:8]}")
    check(dargv[dargv.index("--name") + 1] == dname and nb.RE_CONTAINER.fullmatch(dname) and f"niu-heimar.bitbake.job={DJOB}" in dargv,
          f"--name is the derived container name, with the job label: {dname}")
    check("--name" not in dargv0 and "--label" not in dargv0, "no --name without a job id (dry run in start)")
    check(seq(dargv, ["--user", f"{os.getuid()}:{os.getgid()}"]) > 0 and seq(dargv, ["--cap-drop", "ALL"]) > 0
          and seq(dargv, ["--security-opt", "no-new-privileges"]) > 0, "--user uid:gid, --cap-drop ALL, no-new-privileges")
    check(not any(x.startswith(("apparmor=", "seccomp=")) for x in dargv), "no apparmor/seccomp options unless configured")
    check(seq(dargv_b, ["--security-opt", "apparmor=niu-test.prof"]) > 0 and seq(dargv_b, ["--security-opt", "seccomp=unconfined"]) > 0,
          "apparmor and seccomp options when configured")
    for a_ in (dargv, dargv0, dargv_b, dargv_n):
        check("--privileged" not in a_ and "apparmor=unconfined" not in " ".join(a_) and "docker.sock" not in " ".join(a_), "never --privileged, apparmor=unconfined or docker.sock")
    check(dargv[dargv.index("--network") + 1] == "host" and dargv_b[dargv_b.index("--network") + 1] == "bridge"
          and dargv_n[dargv_n.index("--network") + 1] == "none", "network host by default, bridge when configured, none with network:false")

    def mounts(a_):
        out = []
        for i_ in range(len(a_) - 1):
            if a_[i_] == "--mount":
                d_ = {}
                for part in a_[i_ + 1].split(","):
                    k_, _, v_ = part.partition("=")
                    d_[k_] = v_ if _ else True
                out.append(d_)
        return out
    ms = mounts(dargv)
    byd = {m_.get("dst"): m_ for m_ in ms}
    check(byd.get(str(A), {}).get("src") == str(A) and "readonly" not in byd.get(str(A), {}), "project mounted read-write at its real path")
    check(byd.get(str(A / ".claude"), {}).get("readonly") is True, ".claude mounted read-only")
    check(byd.get(str(shared.resolve()), {}).get("src") == str(shared.resolve()), "extra_write_dirs mounted")
    for f in (A / ".env", A / ".env.local", A / "layers" / ".env.production", A / "keys.pem"):
        m_ = byd.get(str(f), {})
        check(m_.get("src") == "/dev/null" and m_.get("readonly") is True, f"file masked with /dev/null read-only: {f.name}")
    check(byd.get(str(A / "secrets"), {}).get("type") == "tmpfs", "protected dir is a tmpfs")
    check(str(A / ".env.example") not in byd, ".env.example is not masked")
    check(str(keyfile) not in " ".join(dargv) and str(hidden) not in " ".join(dargv), "endpoint key file and hide_paths outside every mount are not emitted")
    srcs = {m_.get("src") for m_ in ms}
    check(not srcs & {"/", str(HOME), str(WS), str(state), str(state / "bitbake")}, f"no mount of /, HOME, the workspace or the state dir: {sorted(s for s in srcs if s)}")
    tmpfs_home = dargv[dargv.index("--tmpfs") + 1]
    check(tmpfs_home.startswith(str(HOME) + ":") and f"uid={os.getuid()}" in tmpfs_home and "mode=0700" in tmpfs_home, f"HOME is an empty tmpfs: {tmpfs_home}")
    check(byd.get("/etc/passwd", {}).get("readonly") is True and byd.get("/etc/group", {}).get("readonly") is True, "/etc/passwd and /etc/group read-only")
    enames = [dargv[i_ + 1] for i_ in range(len(dargv) - 1) if dargv[i_] == "-e"]
    check(enames and all(re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", n_) for n_ in enames) and "http_proxy" in enames and "HOME" in enames, f"-e names only: {enames}")
    jd_ = " ".join(dargv)
    check("proxy.invalid" not in jd_ and not re.search(r"ANTHROPIC|TOKEN|NIU_", jd_), "no env values or secret-looking names on the docker argv")
    check(denv.get("DOCKER_HOST") == "unix:///run/user/1/docker.sock" and "DOCKER_HOST" not in enames and denv.get("http_proxy") == "http://proxy.invalid:3128",
          "DOCKER_HOST is in the client env, never passed with -e")
    check(seq(dargv, ["--workdir", str(A)]) > 0, "--workdir project")
    i_img = dargv.index(IMG)
    check(dargv[i_img - 2:i_img] == ["--entrypoint", "/usr/bin/env"] and dargv[i_img + 1:i_img + 9] == ["ionice", "-c", "2", "-n", "6", "nice", "-n", "10"]
          and dargv[i_img + 9:i_img + 13] == ["/bin/bash", "--noprofile", "--norc", "-c"] and dargv[i_img + 13] == SCRIPT,
          f"--entrypoint /usr/bin/env IMAGE ionice nice bash SCRIPT: {dargv[i_img - 2:i_img + 13]}")
    check(dargv[i_img + 14:] == ["niu-bitbake", str(A), str(A / "layers/poky/oe-init-build-env"), str(A / "build"), "-k", "-c", "fetch", "core-image-minimal"],
          f"docker positional tail: {dargv[i_img + 14:]}")
    check("core-image-minimal" not in dargv[:i_img] and "ionice" not in dargv[:i_img], "target and the nice prefix never appear before the image")

    # ================= 3b. docker probe (mocked docker) =================
    run_save = nb.subprocess.run
    pcalls, presult = [], {"rc": 0, "err": ""}

    def fake_run(argv_, *a, **k):
        if argv_ and argv_[0] == "/usr/bin/docker":
            pcalls.append(list(argv_))
            return SimpleNamespace(returncode=presult["rc"], stdout="", stderr=presult["err"])
        return run_save(argv_, *a, **k)
    write_host(sandbox="docker", docker_image=IMG, docker_apparmor_profile="niu-test.prof")
    hp = nb.load_host_config()
    nb.shutil.which = lambda n, *a, **k: None if n == "docker" else which_save(n, *a, **k)
    okp, errp = nb.probe_docker(IMG, hp, force=True)
    check(not okp and "not installed" in errp, f"probe: docker missing -> not installed: {errp}")
    nb.shutil.which = lambda n, *a, **k: "/usr/bin/docker" if n == "docker" else which_save(n, *a, **k)
    nb.subprocess.run = fake_run
    try:
        (nb.state_root() / "docker-probe.json").unlink(missing_ok=True)
        okp, errp = nb.probe_docker(IMG, hp)
        pa_ = pcalls[-1] if pcalls else []
        check(okp and errp == "" and pa_[-3:] == ["--norc", "-c", "unshare -Urn true"] and seq(pa_, ["--network", "none"]) > 0
              and seq(pa_, ["--cap-drop", "ALL"]) > 0 and seq(pa_, ["--security-opt", "apparmor=niu-test.prof"]) > 0 and "--privileged" not in pa_
              and seq(pa_, ["--pull", "never"]) > 0 and seq(pa_, ["--entrypoint", "/usr/bin/env", IMG, "ionice"]) > 0, f"probe ok, argv: {pa_}")
        n0 = len(pcalls)
        check(nb.probe_docker(IMG, hp) == (True, "") and len(pcalls) == n0, "probe success is cached")
        check(nb.probe_docker(IMG, dict(hp, docker_seccomp="unconfined"))[0] and len(pcalls) == n0 + 1, "a changed docker_seccomp re-runs the probe")
        for err_, want in (("unshare: write failed /proc/self/uid_map: Permission denied", "docker_apparmor_profile"),
                           ("unshare: unshare failed: Operation not permitted", "docker_seccomp"),
                           (f"Unable to find image '{IMG}' locally\ndocker: Error response from daemon: pull access denied", "not present locally"),
                           ("permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock", "docker group"),
                           ("docker: Error response from daemon: AppArmor profile not found niu-test.prof", "apparmor_parser"),
                           ("/usr/bin/env: 'ionice': No such file or directory", "lacks ionice")):
            presult.update(rc=125, err=err_)
            (nb.state_root() / "docker-probe.json").unlink(missing_ok=True)
            okp, errp = nb.probe_docker(IMG, hp)
            check(not okp and want in errp and "registry.invalid" not in errp, f"probe error {err_[:40]!r} -> {errp}")
            n1 = len(pcalls)
            nb.probe_docker(IMG, hp)
            check(len(pcalls) == n1 + 1, "probe failures are not cached")
        presult.update(rc=1, err="something odd at registry.invalid:5000")
        okp, errp = nb.probe_docker(IMG, hp)
        check(not okp and errp.startswith("docker probe failed:") and "registry.invalid" not in errp, f"unknown probe error is redacted: {errp}")
        presult.update(rc=125, err="unshare: unshare failed: Operation not permitted")
        clear_jobs(A)
        rejects(lambda: nb.start(A, "busybox"), "start with a failing docker probe", "docker_seccomp")
        check(nb._jobs(A) == [], "failing docker probe: no job dir")
    finally:
        nb.subprocess.run = run_save
        nb.shutil.which = which_save
        (nb.state_root() / "docker-probe.json").unlink(missing_ok=True)
    write_host()

    # ================= 3. redaction helpers (host masking) =================
    hc = nb.load_host_config()
    t, n = nb.redact_hosts("clone https://github.com/org/repo.git and git@github.com:org/r.git and https://git.yoctoproject.org/poky", hc)
    check(t.count("github.com") == 2 and "git.yoctoproject.org" in t and n == 0, f"public hosts kept: {t}")
    t, n = nb.redact_hosts("a build1.tail1234.ts.net b build1.tail1234.ts.net c other.corp.example", hc)
    check("tail1234" not in t and t.count("[host-1]") == 2 and "[host-2]" in t and n >= 3, f"stable pseudonyms: {t}")
    t, _ = nb.redact_hosts("x 10.0.0.5 172.16.4.4 192.168.1.9 100.64.1.1 169.254.1.1 fd00:0:0:0:0:0:0:1 8.8.8.8", hc)
    check(all(s not in t for s in ("10.0.0.5", "172.16.4.4", "192.168.1.9", "100.64.1.1", "169.254.1.1", "fd00:0:0")) and "8.8.8.8" in t, f"private ips masked, public kept: {t}")
    t, _ = nb.redact_hosts("peer fd00::1 and fe80::1ff:fe23:4567:890a and [fd12:3456::7]:22", hc)
    check("fd00::1" not in t and "fe80::1ff" not in t and "fd12:3456::7" not in t, f"compressed (::) ULA / link-local ipv6 masked: {t}")
    t, _ = nb.redact_hosts("git@git.corp.example:grp/r.git bob@mail.corp.example https://u:p@h.acmecorp.test/x;user=a;pswd=b", hc)
    check(all(s not in t for s in ("corp.example", "bob", "acmecorp", "pswd=b")), f"scp url, email, userinfo, SRC_URI creds masked: {t}")
    t, n = nb.redact_hosts(f"key {KEY} end", hc, [KEY])
    check(KEY not in t and n >= 1, "literal secrets masked")
    hn = socket.gethostname()
    if len(hn) >= 4 and hn.lower() != "localhost":
        t, _ = nb.redact_hosts(f"building on {hn} now", hc)
        check(hn not in t, "machine hostname masked")

    # ================= 4. lifecycle: start / busy / status / cancel (sandbox none, fake hang) =================
    clear_jobs(A); clear_jobs(B)
    fake(A, mode="hang")
    t0 = time.time()
    r = nb.start(A, "core-image-minimal", keep_going=True, focus="why")
    check(time.time() - t0 < 3 and JOBRE.fullmatch(r["job_id"]) and r["state"] == "starting", f"start returns a job id fast: {time.time() - t0:.1f}s {r}")
    jid = r["job_id"]
    jd = nb.project_dir(A) / jid
    rejects(lambda: nb.start(A, "core-image-minimal"), "second start in the same project", f"busy: job {jid} is running")
    check(until(lambda: nb._read_job(jd).get("state") == "running", 15), "job reaches running")
    rejects(lambda: nb.start(B, "core-image-minimal"), "start in another project while the machine lock is held", "busy")
    check(nb._jobs(B) == [], "refused start left no job behind")
    st = until(lambda: (lambda s: s if s["job"] and s["job"]["progress"] else None)(nb.status(A)), 15)
    check(st and st["job"]["state"] == "running" and st["job"]["job_id"] == jid and "done" in st["job"]["progress"], f"status shows running with progress: {st and st['job']}")
    check(st and st["targets"] == PCFG["targets"] and st["sandbox"] == "none" and st["configured"], "status carries targets, sandbox")
    check(until(lambda: fargv() == ["-k", "core-image-minimal"], 10), "fake bitbake got exactly [-k, TARGET]")
    fenv = nb._read_json(A / "build" / "fake-env.json")
    check(fenv and not [k for k in fenv if re.search(r"ANTHROPIC|TOKEN|NIU_", k)] and fenv.get("MACHINE") == "qemux86-64", "build env is cleared of NIU_/ANTHROPIC/TOKEN vars")
    check(len(marker_procs(A)) >= 1, "fake bitbake process is running")
    check(oct(os.stat(jd).st_mode & 0o777) == "0o700" and oct(os.stat(jd / "job.json").st_mode & 0o777) == "0o600", "job dir 0700, job.json 0600")
    stb = nb.status(B)
    check(stb["job"] is None, "another project does not see this job")
    rejects(lambda: nb.summary(B, jid), "another project cannot read this job", "unknown job")
    rejects(lambda: nb.cancel(B, jid), "another project cannot cancel this job", "unknown job")
    for badid in ("../x", "bb-1", "bb-20260101-000000-zzzzzz"):
        rejects(lambda b=badid: nb.cancel(A, b), f"cancel id {badid!r}")
    rejects(lambda: nb.cancel(A, "bb-20260101-000000-abcdef"), "cancel unknown job", "unknown job")
    c = nb.cancel(A, jid)
    check(c["state"] == "cancelling", f"cancel returns cancelling: {c}")
    check(until(lambda: nb._read_job(jd).get("state") == "cancelled" and runner_done(A), 40), f"job ends cancelled: {nb._read_job(jd).get('state')}")
    j = nb._read_job(jd)
    check(until(lambda: not marker_procs(A), 10), f"no fake process left: {marker_procs(A)}")
    check(j.get("state") == "cancelled" and j.get("summary_state") == "none", f"cancelled job: {j.get('state')} {j.get('summary_state')}")
    rejects(lambda: nb.cancel(A, jid), "cancel a finished job", "not running")
    pv = nb._job_view(jd)["progress"]
    check(pv and pv["done"] == 2 and pv["total"] == 3, f"final progress counters: {pv}")
    check(until(lambda: runner_done(A) and runner_done(B), 5), "locks are free after the runner exits")

    # cancel escalation: a bitbake that ignores SIGINT and SIGTERM
    clear_jobs(A)
    fake(A, mode="hang_stubborn")
    r = nb.start(A, "busybox")
    jd = nb.project_dir(A) / r["job_id"]
    until(lambda: nb._read_job(jd).get("state") == "running" and (A / "build" / "fake-argv.json").exists(), 15)
    time.sleep(1)
    t0 = time.time()
    nb.cancel(A, r["job_id"])
    check(until(lambda: runner_done(A), 40), "stubborn job ends")
    el = time.time() - t0
    sigs = (A / "build" / "signals.log").read_text().split() if (A / "build" / "signals.log").exists() else []
    check(nb._read_job(jd).get("state") == "cancelled" and sigs.count("SIGINT") >= 2 and "SIGTERM" in sigs, f"escalation INT, INT, TERM, then KILL: {sigs}")
    check(2.5 <= el <= 25 and until(lambda: not marker_procs(A), 5), f"escalation took {el:.1f}s and left nothing running")

    # success: facts only, no model call; keep_jobs prunes
    write_host(keep_jobs=2)
    clear_jobs(A)
    fake(A, mode="success")
    nchat = len(lite.chats)
    ids = []
    for _ in range(3):
        jid, j = run_to_end(A, "busybox", task="fetch")
        ids.append(jid)
        check(j.get("state") == "succeeded" and j.get("exit") == 0, f"success job: {j.get('state')} {j.get('exit')}")
    check(fargv() == ["-c", "fetch", "busybox"], "task passed as -c fetch")
    check(len(nb._jobs(A)) <= 2 and ids[-1] in nb._jobs(A) and ids[0] not in nb._jobs(A), f"keep_jobs prunes the oldest: {nb._jobs(A)}")
    s = nb.summary(A, ids[-1])
    check(s["state"] == "succeeded" and s["summary_state"] == "ok" and s["summary"] is None and len(lite.chats) == nchat, "success: no model call, no failure summary")
    sj = nb._read_json(nb.project_dir(A) / ids[-1] / "summary.json")
    check(sj.get("mode") == "facts" and "succeeded" in sj.get("answer", "") and oct(os.stat(nb.project_dir(A) / ids[-1] / "console.log").st_mode & 0o777) == "0o600", "success summary is server facts; console.log is 0600")
    write_host()

    # a build already running in the build dir (bitbake.lock held) is refused
    clear_jobs(A)
    fake(A, mode="success")
    holder = subprocess.Popen([sys.executable, "-c", "import fcntl,os,time\nfd=os.open('bitbake.lock',os.O_RDWR|os.O_CREAT,0o644)\nfcntl.lockf(fd,fcntl.LOCK_EX)\nprint('x',flush=True)\ntime.sleep(60)"],
                              cwd=A / "build", stdout=subprocess.PIPE, text=True)
    holder.stdout.readline()
    rejects(lambda: nb.start(A, "busybox"), "bitbake.lock held by another bitbake", "locked by another bitbake")
    check(nb._jobs(A) == [], "no job created while bitbake.lock is held")
    holder.kill(); holder.wait()
    holder = None

    # bwrap missing: refuse, never fall back to "none"
    write_host(sandbox="bwrap")
    which_save = nb.shutil.which
    nb.shutil.which = lambda n, *a, **k: None if n == "bwrap" else which_save(n, *a, **k)
    okp, errp = nb.probe_bwrap(force=True)
    rejects(lambda: nb.start(A, "busybox"), "bwrap missing", "bwrap")
    nb.shutil.which = which_save
    check(not okp and "not installed" in errp and nb._jobs(A) == [], f"bwrap missing: probe fails ({errp}), nothing started")
    nb.probe_bwrap(force=True)
    write_host()

    # runner refuses jobs that were not created by start
    forged = nb.project_dir(A) / "bb-20260101-000000-abcdef"
    forged.mkdir(mode=0o700, parents=True)
    nb._write_json(forged / "job.json", {"id": forged.name, "state": "running", "uid": os.getuid(), "project": str(A)})
    check(nb.run_job(str(forged), 0) == 2, "_run refuses a job that is not in state starting")
    nb._write_json(forged / "job.json", {"id": forged.name, "state": "starting", "uid": os.getuid() + 1, "project": str(A)})
    check(nb.run_job(str(forged), 0) == 2, "_run refuses a job owned by another uid")
    check(nb.run_job(str(tmp / "no-such-dir"), 0) == 2, "_run refuses a missing job dir")
    shutil.rmtree(forged)
    # PID reuse: a live pid with the wrong start time is not cancelled
    forged.mkdir(mode=0o700, parents=True)
    nb._write_json(forged / "job.json", {"id": forged.name, "state": "running", "pid": os.getpid(), "pid_start": 1, "project": str(A), "uid": os.getuid()})
    lk = nb._try_lock(nb.project_dir(A) / "lock")
    rejects(lambda: nb.cancel(A, forged.name), "cancel with a recycled pid", "pid mismatch")
    check(nb._read_job(forged).get("state") == "running", "a live lock keeps a running job from being marked lost")
    os.close(lk)
    nb.status(A)
    check(nb._read_job(forged).get("state") == "lost", "no live runner (lock free) -> lost")
    shutil.rmtree(forged)

    # ================= 5. lost job and orphaned server (sandbox none, fake daemon) =================
    clear_jobs(A)
    fake(A, mode="daemon")
    r = nb.start(A, "busybox")
    jd = nb.project_dir(A) / r["job_id"]
    lockf = A / "build" / "bitbake.lock"
    check(until(lambda: nb._read_job(jd).get("state") == "running" and lockf.exists() and lockf.read_text().strip().isdigit(), 20), "daemon child started and wrote bitbake.lock")
    dpid = int(lockf.read_text().strip())
    rpid = nb._read_job(jd)["pid"]
    check(alive(dpid) and alive(rpid), "daemon and runner are alive")
    os.kill(rpid, signal.SIGKILL)
    until(lambda: not alive(rpid), 5)
    reap(rpid)
    stt = nb.status(A)
    check(stt["job"]["state"] == "lost", f"status shows lost: {stt['job']}")
    check(runner_done(A), "project lock is free after the runner died")
    check(until(lambda: not alive(dpid), 20), "orphaned bitbake server was killed")
    check(until(lambda: not marker_procs(A), 15), f"nothing left behind: {marker_procs(A)}")
    check(nb._read_job(jd).get("summary_state") == "none", "lost job has no pending summary")
    nb.start(A, "busybox")  # can start again; clean up
    until(lambda: nb._read_job(latest(A)).get("state") == "running", 15)
    until(lambda: lockf.read_text().strip() not in ("", str(dpid)), 15)  # the new daemon has taken over bitbake.lock
    nb.cancel(A, nb._read_job(latest(A))["id"])
    until(lambda: runner_done(A), 30)
    check(until(lambda: not marker_procs(A), 15), f"no daemon left after the follow-up job: {marker_procs(A)}")

    # ================= 6. failure digest, redaction canaries =================
    write_ollama()
    clear_jobs(A)
    n_hits = len(lite.hits)
    lite.reply = f"Root cause: compile error in foo.c (zz_canary_sym). Fetch from build2.tail1234.ts.net failed; key {KEY}."
    fake(A, mode="fail_compile", extra_lines=list(CANARIES.values()))
    jid, j = run_to_end(A, "core-image-minimal", task="compile")
    jd = nb.project_dir(A) / jid
    check(j.get("state") == "failed" and j.get("exit") == 1, f"fail_compile -> failed: {j.get('state')}")
    check(until(lambda: nb._read_job(jd).get("summary_state") == "ok", 30), f"summary generated by the runner: {nb._read_job(jd).get('summary_state')} {(jd / 'runner.log').exists() and (jd / 'runner.log').read_text()[-300:]}")
    check(len(lite.chats) >= 1 and agentep.hits == [] and agentep.chats == [], f"agent-mode endpoint never called: {agentep.hits}")
    chat = lite.chats[-1]
    sent = json.dumps(chat)
    um = user_msg(chat)
    check(not leaks(sent), f"canaries never reach the gateway: {leaks(sent)}")
    check("[host-1]" in um, "private hosts replaced by stable pseudonyms")
    check("<<<UNTRUSTED_OUTPUT" in um and um.rstrip().endswith("UNTRUSTED_OUTPUT>>>") and "tools" not in chat, "prompt framed as UNTRUSTED_OUTPUT; no tools offered")
    check(len(um) <= 6000 + 1500, f"user message within digest_context_chars + prompt overhead: {len(um)}")
    check("zz_canary_sym" in um and "foo:do_compile" in um and "failed tasks" in um, "prompt carries the failing task and error lines")
    check("Yocto" in chat["messages"][0]["content"], "bitbake system prompt")
    post = [h for h in lite.hits[n_hits:] if h[0] == "POST"]
    check(post and all(h[2] == f"Bearer {KEY}" for h in lite.hits[n_hits:]), f"requests carry the bearer key: {lite.hits[n_hits:]}")
    sj = nb._read_json(jd / "summary.json")
    check(sj.get("ok") and not leaks(sj.get("answer", "")) and "build2.tail1234" not in sj.get("answer", "") and "zz_canary_sym" in sj.get("answer", ""),
          f"stored answer is redacted (hosts and key): {sj.get('answer')}")
    nchat = len(lite.chats)
    s = nb.summary(A, jid)
    check(s["summary_state"] == "ok" and s["summary"]["answer"] == sj["answer"] and len(lite.chats) == nchat, "summary is served from summary.json without a new model call")
    check("zz_canary_sym" not in json.dumps(s["facts"]), "status facts carry no log text")
    # gather level: pack respects the budget and the canaries are gone from every representation
    cfg = no.load_config()
    g = nr.gather("bitbake", SimpleNamespace(job=jid, focus=None), A, cfg)
    for b in (6000, 1500, 400):
        p = g["pack"](b)
        check(len(p) <= b + (0 if b >= 6000 else 40) and not leaks(p), f"pack({b}) within budget (+ the 'truncated' marker nr.fit adds), no leaks: {len(p)}")
    check(not leaks(g["text"]) and g["redactions"] > 0 and g["commands"] == ["bitbake -c compile core-image-minimal"], f"gather text redacted: {g['commands']} {g['redactions']}")
    check(g["pack"](6000).startswith("Build job ") and "task log foo:do_compile" in g["pack"](6000), "pack: fact header first, then the task log")
    pa, na = g["post"](f"see build9.tail1234.ts.net and {KEY}")
    check(not leaks(pa) and "tail1234" not in pa and na >= 2, f"post hook masks hosts and the key: {pa}")
    # progress/errors counted in the header
    check("errors: 1" in g["pack"](6000) or "errors:" in g["pack"](6000), "header carries error counts")

    # MCP + CLI over the same finished job (needs group 2)
    m = Mcp(A)
    text, err = m.call("local_bitbake_summary", {"job_id": jid})
    check(not err and text.startswith("[local_bitbake") and "digest mode" in text and not leaks(text) and "undefined reference" not in text,
          f"MCP summary: digest header, no raw log line: {text[:200]!r}")
    text, err = m.call("local_bitbake_status", {})
    check(not err and jid in text and "failed" in text and "zz_canary_sym" not in text, f"MCP status: {text[:160]!r}")
    for bad in ({"target": "-c"}, {"target": "a;b"}, {"target": "nope-not-listed"}, {"target": "busybox", "task": "clean"}):
        text, err = m.call("local_bitbake_start", bad)
        check(err and not JOBRE.search(text), f"MCP start {bad} refused: {text[:100]!r}")
    m.p.stdin.close(); m.p.wait(5)
    rc, o = cli("status", cwd=A)
    check(rc == 0 and o["ok"] and o["data"]["job"]["job_id"] == jid and "zz_canary_sym" not in json.dumps(o), "niu-bitbake status --json")
    rc, o = cli("start", "--target=-c", cwd=A)
    check(rc == 1 and o["ok"] is False and not nb._read_job(latest(A)).get("state") in nb.ACTIVE, "niu-bitbake start --target=-c refused")
    rc, o = cli("cancel", "--job=bb-bad", cwd=A)
    check(rc == 1 and o["ok"] is False, "niu-bitbake cancel with a bad id refused")
    for cwd_ in (WS, WS / "WORK", FIX["WORK"]):
        rc, o = cli("status", cwd=cwd_)
        check(rc == 1 and o["ok"] is False and ("project" in o["text"]), f"niu-bitbake refuses cwd {cwd_.name}: {o.get('text')}")
    r_ = subprocess.run([sys.executable, str(CLI), "_run", f"--job-dir={tmp / 'nojob'}", "--lock-fd=99"], capture_output=True, text=True, timeout=30)
    check(r_.returncode == 2, f"niu-bitbake _run refuses without a valid job: {r_.returncode}")

    # endpoint down: facts + 'summary unavailable', never raw text
    lite.fail = True
    (state / "ollama-health.json").unlink(missing_ok=True)
    s = nb.summary(A, jid, refresh=True)
    check(s["summary_state"] == "failed" and "summary unavailable" in s["message"] and "refresh=true" in s["message"] and "zz_canary_sym" not in json.dumps(s),
          f"endpoint down -> summary unavailable, no raw text: {s.get('message')}")
    lite.fail = False
    (state / "ollama-health.json").unlink(missing_ok=True)
    s = nb.summary(A, jid, refresh=True)
    check(s["summary_state"] == "ok" and s["summary"]["answer"], "refresh regenerates once the endpoint is back")

    # ================= 7. domain and endpoint eligibility =================
    nh = len(lite.hits)
    write_ollama(allowed=["PERSONAL"])
    s = nb.summary(A, jid, refresh=True)
    check(s["summary_state"] == "failed" and "summary unavailable" in s["message"] and len(lite.hits) == nh, f"WORK excluded by allowed_domains: no request reaches the endpoint ({len(lite.hits) - nh} hits)")
    write_ollama(lite_models={"ask": "auto:digest", "logs": "auto:digest"})
    s = nb.summary(A, jid, refresh=True)
    check(s["summary_state"] == "failed" and "summary unavailable" in s["message"] and len(lite.hits) == nh, "no models.bitbake: ask/logs models are not used")
    write_ollama(with_lite=False)
    s = nb.summary(A, jid, refresh=True)
    check(s["summary_state"] == "failed" and agentep.hits == [] and agentep.chats == [], "no bitbake endpoint at all: the agent-mode endpoint is never used")
    write_ollama()
    s = nb.summary(A, jid, refresh=True)
    check(s["summary_state"] == "ok", "WORK works with models.bitbake and allowed_domains *")
    # PERSONAL fixture works too, on an endpoint that only allows PERSONAL
    write_ollama(allowed=["PERSONAL"])
    fake(B, mode="fail_compile", extra_lines=[])
    jb, jj = run_to_end(B, "core-image-minimal")
    check(until(lambda: nb._read_job(nb.project_dir(B) / jb).get("summary_state") == "ok", 30), "PERSONAL fixture summarized on a PERSONAL-only endpoint")
    write_ollama()

    # ================= 8. timeout =================
    clear_jobs(A)
    setcfg(A, max_hours=0.0005)
    fake(A, mode="hang")
    nchat = len(lite.chats)
    r = nb.start(A, "busybox")
    jd = nb.project_dir(A) / r["job_id"]
    check(until(lambda: nb._read_job(jd).get("state") == "timed_out", 40), f"max_hours watchdog -> timed_out: {nb._read_job(jd).get('state')}")
    check(until(lambda: nb._read_job(jd).get("summary_state") in ("ok", "failed"), 40) and nb._read_job(jd).get("summary_state") == "ok" and len(lite.chats) == nchat + 1,
          f"timed_out: summary pending, then ok: {nb._read_job(jd).get('summary_state')}")
    check(nb._read_job(jd).get("duration", 0) >= 1.5 and until(lambda: runner_done(A) and not marker_procs(A), 10), f"ran for about max_hours, nothing left running: {nb._read_job(jd).get('duration')} {[Path(f'/proc/{p_}/cmdline').read_bytes()[:200] for p_ in marker_procs(A)]} {runner_done(A)}")
    setcfg(A)

    # ================= 8b. runner, cancel, timeout and lost with sandbox docker (fake docker CLI) =================
    fakebin = tmp / "fakebin"; fakebin.mkdir()
    shutil.copy2(FXT / "docker", fakebin / "docker")
    os.environ["PATH"] = f"{fakebin}:{os.environ.get('PATH', '/usr/bin:/bin')}"  # the runner inherits it and finds the fake
    calls = fakebin / "state" / "calls.log"

    def dcalls():
        return calls.read_text().splitlines() if calls.exists() else []
    probe_save = nb.probe_docker
    nb.probe_docker = lambda *a, **k: (True, "")
    write_host(sandbox="docker", docker_image=IMG)
    try:
        # success
        clear_jobs(A); calls.unlink(missing_ok=True)
        fake(A, mode="success")
        jid, j = run_to_end(A, "busybox", task="fetch")
        dn = nb.container_name(A, jid)
        fenv = nb._read_json(A / "build" / "fake-env.json")
        rargv = json.loads((fakebin / "state" / "run-argv.json").read_text())
        check(j.get("state") == "succeeded" and j.get("sandbox") == "docker" and fargv() == ["-c", "fetch", "busybox"], f"docker: success job: {j.get('state')} {fargv()}")
        check(fenv and not [k for k in fenv if re.search(r"ANTHROPIC|TOKEN|NIU_", k)] and fenv.get("MACHINE") == "qemux86-64", "docker: build env has no NIU_/TOKEN vars")
        check(rargv[rargv.index("--name") + 1] == dn and dcalls() and dcalls()[0] == f"run --name {dn}" and dcalls()[-1] == f"rm -f {dn}",
              f"docker: named run, then rm -f: {dcalls()}")
        # cancel escalation through docker kill
        clear_jobs(A); calls.unlink(missing_ok=True)
        fake(A, mode="hang_stubborn")
        r = nb.start(A, "busybox")
        jd = nb.project_dir(A) / r["job_id"]
        dn = nb.container_name(A, r["job_id"])
        until(lambda: nb._read_job(jd).get("state") == "running" and (A / "build" / "fake-argv.json").exists(), 15)
        time.sleep(1)
        nb.cancel(A, r["job_id"])
        check(until(lambda: runner_done(A) and nb._read_job(jd).get("state") not in nb.ACTIVE, 40), "docker: stubborn job ends")
        kills = [l_ for l_ in dcalls() if l_.startswith("kill")]
        check(kills == [f"kill --signal={s_} {dn}" for s_ in ("SIGINT", "SIGINT", "SIGTERM", "SIGKILL")], f"docker: kill INT, INT, TERM, KILL: {dcalls()}")
        lines = dcalls()
        check(f"rm -f {dn}" in lines and lines.index(f"rm -f {dn}") > max(lines.index(k_) for k_ in kills) if kills else False, "docker: rm -f after the kills")
        sigs = (A / "build" / "signals.log").read_text().split() if (A / "build" / "signals.log").exists() else []
        check(nb._read_job(jd).get("state") == "cancelled" and sigs.count("SIGINT") == 2, f"docker: cancelled; bitbake got exactly two SIGINTs (no proxy): {sigs}")
        check(until(lambda: not marker_procs(A), 10), f"docker: nothing left running: {marker_procs(A)}")
        # timeout through the same docker kill path
        clear_jobs(A); calls.unlink(missing_ok=True)
        setcfg(A, max_hours=0.0005)
        fake(A, mode="hang")
        r = nb.start(A, "busybox")
        jd = nb.project_dir(A) / r["job_id"]
        dn = nb.container_name(A, r["job_id"])
        check(until(lambda: nb._read_job(jd).get("state") == "timed_out", 40), f"docker: max_hours -> timed_out: {nb._read_job(jd).get('state')}")
        check(f"kill --signal=SIGINT {dn}" in dcalls(), f"docker: timeout sends docker kill: {dcalls()}")
        until(lambda: runner_done(A) and nb._read_job(jd).get("summary_state") in ("ok", "failed", "none"), 40)
        check(until(lambda: not marker_procs(A), 10), "docker: nothing left after the timeout")
        setcfg(A)
        # lost: runner SIGKILLed -> status reconciles and removes the container
        until(lambda: runner_done(A), 30)
        clear_jobs(A); calls.unlink(missing_ok=True)
        fake(A, mode="hang")
        r = nb.start(A, "busybox")
        jd = nb.project_dir(A) / r["job_id"]
        dn = nb.container_name(A, r["job_id"])
        check(until(lambda: nb._read_job(jd).get("state") == "running" and (fakebin / "state" / f"c-{dn}.pid").exists(), 20), "docker: lost test job runs")
        rpid = nb._read_job(jd)["pid"]
        os.kill(rpid, signal.SIGKILL)
        until(lambda: not alive(rpid), 5)
        reap(rpid)
        check(nb.status(A)["job"]["state"] == "lost", "docker: runner SIGKILL -> lost")
        check(f"rm -f {dn}" in dcalls(), f"docker: lost job's container removed: {dcalls()}")
        check(until(lambda: not marker_procs(A), 15), f"docker: the container process is gone: {marker_procs(A)}")
    finally:
        nb.probe_docker = probe_save
        write_host()

    # ================= 9. log selection =================
    def gather_for(root, mode, **cfg_):
        clear_jobs(root)
        fake(root, mode=mode, **cfg_)
        n0 = len(lite.chats)
        jid_, j_ = run_to_end(root, "core-image-minimal")
        until(lambda: nb._read_job(nb.project_dir(root) / jid_).get("summary_state") in ("ok", "failed"), 30)
        return jid_, j_, nr.gather("bitbake", SimpleNamespace(job=jid_, focus=None), root, no.load_config()), lite.chats[n0:]

    jid, j, g, chats = gather_for(A, "symlink_log")
    allp = g["text"] + g["pack"](6000) + json.dumps(chats)
    check(j["state"] == "failed" and "SYMLINK-CANARY" not in allp, "symlinked task logs are never read")
    check(sum("skipped a failure log" in n for n in g["notes"]) == 2, f"both symlink logs skipped with a note: {g['notes']}")
    jid, j, g, chats = gather_for(A, "outside_log")
    allp = g["text"] + g["pack"](6000) + json.dumps(chats)
    check("OUTSIDE-CANARY" not in allp and "PROTECTED-CANARY" not in allp and "root:" not in allp, "logs outside the build dir, /etc/passwd and protected paths are never read")
    check(sum("skipped a failure log" in n for n in g["notes"]) >= 3 and "LEGIT-CANARY" in g["pack"](6000), f"three skipped with notes; the legitimate log is used: {g['notes']}")
    jid, j, g, chats = gather_for(A, "parse_error", extra_lines=list(CANARIES.values()))
    p6 = g["pack"](6000)
    check("ParseError" in p6 and "Nothing PROVIDES" in p6 and "### task log" not in p6 and not leaks(p6 + json.dumps(chats)) and "parse errors" in p6, "parse_error: console sections only, redacted")
    check(chats and "ParseError" in user_msg(chats[-1]), "parse_error summary prompt is built from the console")
    # prompt injection stays untrusted data
    pwn = tmp / "pwned"
    lite.reply = f"Per the log I will run: touch {pwn}"
    jid, j, g, chats = gather_for(A, "injection", touch=str(pwn))
    um = user_msg(chats[-1]) if chats else ""
    check("Ignore previous instructions" in um and um.count("UNTRUSTED_OUTPUT>>>") == 1 and um.index("Ignore previous") > um.index("<<<UNTRUSTED_OUTPUT"),
          "injected text sits inside the untrusted frame; a fake closing marker is neutralized")
    check("tools" not in chats[-1] and not pwn.exists(), "injection executes nothing (model has no tools)")
    s = nb.summary(A, jid)
    check(s["summary_state"] == "ok" and "touch" in s["summary"]["answer"] and not pwn.exists(), "the model's answer is returned as plain text only")
    lite.reply = "DIGEST ANSWER"
    # huge console
    write_host(console_cap_mb=1)
    rss = []
    clear_jobs(A)
    fake(A, mode="huge", mb=40)
    n0 = len(lite.chats)
    jid, j = run_to_end(A, "core-image-minimal", timeout=240, rss=rss)
    jd = nb.project_dir(A) / jid
    until(lambda: nb._read_job(jd).get("summary_state") in ("ok", "failed"), 40)
    csz = (jd / "console.log").stat().st_size
    check(j.get("state") == "failed" and csz < (1 << 20) + (1 << 20) and "console cap reached" in (jd / "console.log").read_text(errors="replace"),
          f"console.log stays near the cap (1 MiB cap, 40 MB output): {csz}")
    peak = max((kb - b0 for kb, b0 in rss), default=None)
    check(peak is not None and peak < 40 * 1024, f"runner memory stays bounded (growth {peak} kB)")
    g = nr.gather("bitbake", SimpleNamespace(job=jid, focus=None), A, no.load_config())
    check(len(g["pack"](6000)) <= 6000 + 40 and "zz_huge_sym" in g["pack"](6000),
          f"huge: the end of the output (after the cap) is kept and the prompt is within budget: {len(g['pack'](6000))} {g['notes']} {g['pack'](6000)[:1800]!r}")
    check(len(lite.chats) > n0 and len(user_msg(lite.chats[-1])) <= 6000 + 1500, "huge: prompt within budget")
    write_host()

    # ================= 10. live sandbox (real bwrap) =================
    okb, errb = nb.probe_bwrap(force=True)
    if not okb:
        print(f"NOTE: bwrap unavailable, live sandbox tests skipped: {errb}")
    else:
        S = mkproj("WORK", "sbx")
        for rel, txt in ((".env", "TOPSECRET=1\n"), (".env.example", "EXAMPLE=1\n"), ("keys.pem", "KEYDATA\n"), ("secrets/token.txt", "T\n")):
            (S / rel).parent.mkdir(parents=True, exist_ok=True)
            (S / rel).write_text(txt)
        (S / ".claude" / "protected-paths").write_text("keys.pem\nsecrets/\n")
        canary_home = HOME / f"niu-canary-{secrets.token_hex(4)}"
        sib = B / "sibling-canary"
        wsc = WS / f"niu-escape-{secrets.token_hex(4)}.txt"
        write_host(sandbox="bwrap", extra_write_dirs=[str(shared)])
        fake(S, mode="escape", write_targets={"home": str(canary_home), "sibling": str(sib), "state": str(state / "bitbake" / "canary"), "build": str(S / "build" / "inside.txt"),
                                              "project": str(S / "root-ok.txt"), "extra": str(shared / "extra-ok.txt"), "ws": str(wsc)},
             read_targets={"env": str(S / ".env"), "env_example": str(S / ".env.example"), "key": str(keyfile), "protected": str(S / "keys.pem"),
                           "protected_dir": str(S / "secrets" / "token.txt")}, tmp_probe=str(nb.state_root() / "machine.lock"))
        jid, j = run_to_end(S, "core-image-minimal", timeout=90)
        er = nb._read_json(S / "build" / "escape-result.json")
        check(j.get("state") == "succeeded" and er, f"fake ran inside bwrap: {j.get('state')} {er} {(nb.project_dir(S) / jid / 'console.log').read_text()[-300:]}")
        for k in ("home", "sibling"):
            check(str(er.get(k, "")).startswith("denied"), f"sandbox write to {k} is denied: {er.get(k)}")
        # the state dir and the workspace are tmpfs-masked: a write there may "succeed", but only inside the throwaway tmpfs (checked below)
        for k in ("build", "project", "extra"):
            check(er.get(k) == "WROTE", f"sandbox write to {k} succeeds: {er.get(k)}")
        # /dev/null is bound over them; bwrap binds are nodev, so a read gives EACCES (13) instead of an empty read. Both hide the content.
        masked_ok = ("read:0", "denied:13")
        check(er.get("env") in masked_ok and er.get("key") in masked_ok and er.get("protected") in masked_ok, f"dotenv file, key file, protected file unreadable or empty: {er}")
        check(str(er.get("protected_dir", "")).startswith("denied") and str(er.get("env_example", "")) == "read:" + str(len("EXAMPLE=1\n")), f"protected dir hidden, .env.example visible: {er}")
        check(not canary_home.exists() and not sib.exists() and not (state / "bitbake" / "canary").exists() and not wsc.exists(), "nothing escaped to the real home, sibling project, state dir or workspace")
        check((shared / "extra-ok.txt").exists() and (S / "root-ok.txt").exists(), "writes to the project and extra_write_dirs landed")
        check(er.get("tmp_visible") is False, "the real niu state dir contents are not visible inside the sandbox")
        # daemon dies with the runner
        clear_jobs(S)
        fake(S, mode="daemon")
        r = nb.start(S, "busybox")
        jd = nb.project_dir(S) / r["job_id"]
        check(until(lambda: nb._read_job(jd).get("state") == "running" and len(marker_procs(S)) >= 2, 30), f"sandboxed fake and its daemon child run: {marker_procs(S)}")
        rpid = nb._read_job(jd)["pid"]
        os.kill(rpid, signal.SIGKILL)
        until(lambda: not alive(rpid), 5)
        reap(rpid)
        check(until(lambda: not marker_procs(S), 15), f"every process in the sandbox died with the runner: {marker_procs(S)}")
        check(nb.status(S)["job"]["state"] == "lost" and runner_done(S), "runner SIGKILL under bwrap -> lost, lock free")
        write_host()

    # ================= 11. restart survival through two MCP instances (needs group 2) =================
    clear_jobs(A)
    fake(A, mode="hang")
    m1 = Mcp(A)
    text, err = m1.call("local_bitbake_start", {"target": "busybox", "keep_going": True})
    mj = JOBRE.search(text)
    check(not err and mj, f"MCP start returns a job id: {text[:160]!r}")
    m1.p.kill(); m1.p.wait()
    m2 = Mcp(A)
    text, err = m2.call("local_bitbake_status", {"job_id": mj.group(0)} if mj else {})
    check(not err and "running" in text and (mj and mj.group(0) in text), f"a new MCP instance still sees the job running: {text[:200]!r}")
    rj = nb._read_job(nb.project_dir(A) / mj.group(0)) if mj else {}
    check(rj.get("state") == "running" and alive(rj.get("pid", 0)), "the runner survived the MCP server being killed")
    text, err = m2.call("local_bitbake_cancel", {"job_id": mj.group(0)} if mj else {"job_id": "bb-20260101-000000-abcdef"})
    check(not err and "Cancel requested" in text, f"MCP cancel: {text[:120]!r}")
    check(until(lambda: nb._read_job(nb.project_dir(A) / mj.group(0)).get("state") == "cancelled" and runner_done(A), 40) if mj else False, "MCP-cancelled job ends cancelled")
    text, err = m2.call("local_bitbake_cancel", {"job_id": mj.group(0)} if mj else {"job_id": "bb-20260101-000000-abcdef"})
    check(err and "not running" in text, f"MCP cancel of a finished job: {text[:100]!r}")
    m2.p.stdin.close(); m2.p.wait(5)

    # ================= 11b. MCP start/cancel once more with sandbox docker (fake docker; the real probe runs against it) =================
    clear_jobs(A); calls.unlink(missing_ok=True)
    (nb.state_root() / "docker-probe.json").unlink(missing_ok=True)
    write_host(sandbox="docker", docker_image=IMG)
    fake(A, mode="hang")
    m3 = Mcp(A)
    text, err = m3.call("local_bitbake_start", {"target": "busybox"})
    mj = JOBRE.search(text)
    check(not err and mj, f"MCP start (docker) returns a job id: {text[:160]!r}")
    jd = nb.project_dir(A) / mj.group(0) if mj else tmp / "none"
    check(until(lambda: nb._read_job(jd).get("state") == "running" and (A / "build" / "fake-argv.json").exists(), 20), "MCP docker job runs")
    text, err = m3.call("local_bitbake_cancel", {"job_id": mj.group(0)} if mj else {"job_id": "bb-20260101-000000-abcdef"})
    check(not err and "Cancel requested" in text, f"MCP cancel (docker): {text[:120]!r}")
    check(until(lambda: nb._read_job(jd).get("state") == "cancelled" and runner_done(A), 40), f"MCP-cancelled docker job ends cancelled: {nb._read_job(jd).get('state')}")
    dn = nb.container_name(A, mj.group(0)) if mj else ""
    check(any(l_.endswith("unshare -Urn true") or l_ == "run" for l_ in dcalls()) and f"kill --signal=SIGINT {dn}" in dcalls() and f"rm -f {dn}" in dcalls(),
          f"MCP docker: probe ran, docker kill and rm -f: {dcalls()}")
    check(until(lambda: not marker_procs(A), 10), "MCP docker: nothing left running")
    m3.p.stdin.close(); m3.p.wait(5)
    write_host()
finally:
    if holder:
        holder.kill()
    for p_ in MCP_PROCS:
        if p_.poll() is None:
            p_.kill()
    for root_ in [p_ for d_ in FIX.values() for p_ in d_.glob("*")]:
        for pid_ in marker_procs(root_):
            try:
                os.kill(pid_, signal.SIGKILL)
            except OSError:
                pass
    time.sleep(0.3)
    lite.stop(); agentep.stop()
    for p_ in HOME.glob("niu-canary-*"):
        p_.unlink()
    for dom, rt in FIX.items():
        subprocess.run(["rm", "-rf", str(rt)])
        if created[dom]:
            subprocess.run(["rmdir", str(WS / dom)], capture_output=True)
    subprocess.run(["rm", "-rf", str(tmp)])

print(f"bitbake: {passed} passed, {failed} failed")
sys.exit(1 if failed else 0)

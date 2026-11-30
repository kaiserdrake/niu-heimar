#!/usr/bin/env python3
"""Tests for niu-agent / niu-local-mcp with a fake Ollama server and a fake `claude` (no network, no real models)."""
import json
import os
import socket
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

WS = Path(__file__).resolve().parents[2]
SH = WS / ".claude-workspace"
AGENT = SH / "bin" / "niu-agent"
MCP = SH / "bin" / "niu-local-mcp"
tmp = Path(tempfile.mkdtemp())
passed = failed = 0


def check(cond, msg):
    global passed, failed
    if cond:
        passed += 1
    else:
        failed += 1
        print(f"FAIL: {msg}")


# ---------- fake Ollama ----------
class Fake:
    def __init__(self, models, key=None):
        self.models, self.chats, self.up, self.key = list(models), [], True, key
        self.redirect_to, self.auth_seen, self.no_counts, self.served = None, [], False, None
        s = socket.socket(); s.bind(("127.0.0.1", 0)); self.port = s.getsockname()[1]; s.close()
        fake = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _send(self, obj, code=200):
                b = json.dumps(obj).encode()
                self.send_response(code); self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)

            def _authed(self):
                if fake.key and self.headers.get("Authorization") != f"Bearer {fake.key}":
                    self._send({"error": "unauthorized"}, 401)
                    return False
                return True

            def do_GET(self):
                fake.auth_seen.append(self.headers.get("Authorization"))
                if fake.redirect_to:
                    self.send_response(302); self.send_header("Location", fake.redirect_to + self.path)
                    self.send_header("Content-Length", "0"); self.end_headers()
                    return
                if not self._authed():
                    return
                if self.path == "/api/version":
                    return self._send({"version": "0.99.0"})
                if self.path == "/api/tags":
                    return self._send({"models": [{"name": m} for m in fake.models]})
                self._send({"error": "nf"}, 404)

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
                if not self._authed():
                    return
                if self.path == "/api/chat":
                    fake.chats.append(body)
                    out = {"message": {"role": "assistant", "content": "LITE ANSWER src/a.py:1"}}
                    if not fake.no_counts:
                        out.update(prompt_eval_count=123, eval_count=45)
                    if fake.served:  # a gateway resolves an auto:* alias and reports the model that ran
                        out["model"] = fake.served
                    return self._send(out)
                self._send({"error": "nf"}, 404)

        self.srv = ThreadingHTTPServer(("127.0.0.1", self.port), H)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    @property
    def url(self):
        return f"http://127.0.0.1:{self.port}"

    def stop(self):
        self.srv.shutdown(); self.srv.server_close()


remote = Fake(["qwen3-coder:30b", "gpt-oss:20b"])
local = Fake(["qwen2.5-coder:3b"])

# ---------- fake claude ----------
(tmp / "bin").mkdir()
fake_claude = tmp / "bin" / "claude"
fake_claude.write_text(r'''#!/usr/bin/env python3
import json, os, sys
rec = {"argv": sys.argv[1:], "cwd": os.getcwd(), "env": {k: os.environ.get(k) for k in (
    "ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "CLAUDE_CONFIG_DIR", "CLAUDE_CODE_OAUTH_TOKEN",
    "NIU_AGENT_LABEL", "CLAUDECODE", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC")}}
open(os.environ["FAKE_CLAUDE_LOG"], "a").write(json.dumps(rec) + "\n")
if os.environ.get("FAKE_CLAUDE_TEXTCALL"):
    print(json.dumps({"type": "result", "is_error": False, "result": "I'll search.\n<function=Grep>\n<parameter=pattern>x</parameter>\n</function>\n</tool_call>"})); sys.exit(0)
if os.environ.get("FAKE_CLAUDE_FAIL"):
    print(json.dumps({"type": "result", "is_error": True, "result": "model error"})); sys.exit(1)
print(json.dumps({"type": "result", "is_error": False, "result": "AGENT ANSWER src/a.py:1", "num_turns": 3}))
''')
fake_claude.chmod(0o755)
log = tmp / "claude.log"

# ---------- fixture project (inside the workspace so the guard applies) ----------
proj = WS / "PERSONAL" / ".niu-test-ollama" / "app"
(proj / "src").mkdir(parents=True, exist_ok=True)
(proj / ".claude").mkdir(exist_ok=True)
(proj / "src" / "a.py").write_text("def LiveThing():\n    return 1\n")
(proj / "secret.txt").write_text("LiveThing TOPSECRET-VALUE\n")
(proj / ".claude" / "protected-paths").write_text("secret.txt\n")
for args in (["init", "-q"], ["add", "-A"], ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"]):
    subprocess.run(["git", "-C", str(proj), *args], check=True, capture_output=True)
(proj / "dot").write_text("x")  # untracked noise
envfile = proj / (".e" + "nv")
envfile.write_text("API_TOKEN=ENVSECRET\n")

state = tmp / "state"
# Pin the endpoint config to the template: the user's local ollama.json (gitignored) must not change results.
base_env = dict(os.environ, NIU_EVENTS_DB=str(state / "events.db"), NIU_OLLAMA_CONFIG=str(WS / ".claude-workspace" / "ollama.template.json"), NIU_AGENT_CONFIG_DIR=str(tmp / "agentcfg"),
                FAKE_CLAUDE_LOG=str(log), OLLAMA_REMOTE_BASE_URL=remote.url, OLLAMA_LOCAL_BASE_URL=local.url,
                PATH=f"{tmp / 'bin'}:{os.environ['PATH']}", CLAUDE_CODE_OAUTH_TOKEN="PARENT-OAUTH-SECRET",
                ANTHROPIC_API_KEY="PARENT-API-KEY", CLAUDECODE="1")


def agent(*args, extra=None):
    env = dict(base_env, **(extra or {}))
    (state / "ollama-health.json").unlink(missing_ok=True)
    r = subprocess.run([sys.executable, str(AGENT), *args, "--json", "--cwd", str(proj)], env=env, capture_output=True, text=True, timeout=60)
    try:
        return json.loads(r.stdout)
    except ValueError:
        print("niu-agent output:", r.stdout, r.stderr)
        return {}


def last_claude():
    lines = log.read_text().splitlines() if log.exists() else []
    return json.loads(lines[-1]) if lines else {}


try:
    # 1. agent mode on the GPU endpoint, isolated from the parent's credentials
    res = agent("search", "where is LiveThing defined?")
    check(res.get("ok") and res.get("endpoint") == "remote" and res.get("mode") == "agent", f"remote agent mode: {res}")
    check(res.get("model") == "gpt-oss:20b" and "AGENT ANSWER" in res.get("answer", ""), "model + answer")
    rec = last_claude(); env = rec.get("env", {}); argv = rec.get("argv", [])
    check(env.get("ANTHROPIC_BASE_URL") == remote.url, "child talks to Ollama")
    check(env.get("ANTHROPIC_AUTH_TOKEN") == "ollama", "plain Ollama endpoint gets the dummy token")
    check(env.get("ANTHROPIC_API_KEY") == "" and env.get("CLAUDE_CODE_OAUTH_TOKEN") is None, f"parent credentials not passed: {env}")
    check(env.get("CLAUDE_CONFIG_DIR") == str(tmp / "agentcfg"), "isolated config dir")
    check(env.get("CLAUDECODE") is None, "nested-session marker stripped")
    check(env.get("NIU_AGENT_LABEL") == "local:gpt-oss:20b", "dashboard label")
    check(rec.get("cwd") == str(proj), "runs in the project")
    i = argv.index("--disallowedTools") if "--disallowedTools" in argv else -1
    allowed = argv[argv.index("--allowedTools") + 1:i] if "--allowedTools" in argv and i > 0 else []
    check(set(allowed) == {"Read", "Grep", "Glob"}, f"only read tools allowed: {allowed}")
    check(i > 0 and all(t in argv[i:] for t in ("Bash", "Write", "Edit", "WebFetch")), "shell/write/web tools denied")
    check("agent-scope.py" in json.dumps(json.loads((tmp / "agentcfg" / "settings.json").read_text())["hooks"]["PreToolUse"][0]), "scope hook first")
    check("--strict-mcp-config" in argv, "no MCP servers in the child (no recursion)")
    cfg = json.loads((tmp / "agentcfg" / "settings.json").read_text())
    check("block-env.sh" in json.dumps(cfg["hooks"]["PreToolUse"]), "guard hook in isolated config")
    check(not list((tmp / "agentcfg").glob("*credentials*")), "no credentials in isolated config")

    # 1b. scope hook: read-only, inside the project only
    def scope(tool, ti, cwd=str(proj)):
        r = subprocess.run([sys.executable, str(SH / "hooks" / "agent-scope.py")],
                           input=json.dumps({"tool_name": tool, "cwd": cwd, "tool_input": ti}),
                           text=True, capture_output=True, env=dict(os.environ, NIU_AGENT_ROOT=str(proj)))
        return r.returncode
    check(scope("Read", {"file_path": str(proj / "src" / "a.py")}) == 0, "scope: read inside project")
    check(scope("Read", {"file_path": "src/a.py"}) == 0, "scope: relative read inside project")
    check(scope("Read", {"file_path": str(Path.home() / ".ssh" / "id_ed25519")}) == 2, "scope: no reads outside project")
    check(scope("Read", {"file_path": "../../../../etc/passwd"}) == 2, "scope: no ../ escape")
    check(scope("Grep", {"pattern": "x", "path": "/etc"}) == 2, "scope: no grep outside project")
    check(scope("Glob", {"pattern": "/home/**/*.pem"}) == 2, "scope: no absolute glob")
    check(scope("Glob", {"pattern": "src/**/*.py"}) == 0, "scope: glob inside project")
    check(scope("Bash", {"command": "git diff --output=/tmp/x"}) == 2, "scope: no shell at all")
    check(scope("Write", {"file_path": "src/x.py"}) == 2, "scope: no writes")

    # 1c. diff prompt carries the guard-filtered diff (the agent has no shell)
    (proj / "src" / "a.py").write_text("def LiveThing():\n    return 3\n")
    (proj / "secret.txt").write_text("LiveThing DIFF-SECRET\n")
    agent("diff", "--base", "HEAD")
    prompt = last_claude().get("argv", ["", ""])[1]
    check("return 3" in prompt and "DIFF-SECRET" not in prompt and "skipped: protected path" in prompt, "agent diff prompt is guard-filtered")
    subprocess.run(["git", "-C", str(proj), "checkout", "-q", "--", "."], check=True)

    # 2. refuses to run if credentials ever appear in the isolated config -> falls back to lite
    (tmp / "agentcfg" / ".credentials.json").write_text("{}")
    res = agent("search", "LiveThing")
    check(res.get("mode") == "lite" and any("refusing" in n for n in res.get("notes", [])), f"credentials guard: {res.get('notes')}")
    (tmp / "agentcfg" / ".credentials.json").unlink()

    # 3. agent failure -> lite on the same endpoint
    res = agent("search", "LiveThing", extra={"FAKE_CLAUDE_FAIL": "1"})
    check(res.get("endpoint") == "remote" and res.get("mode") == "lite", f"agent failure falls back to lite: {res}")

    # 3b. a tool call printed as text (model can't drive Claude Code's tools) -> lite instead of a junk answer
    res = agent("search", "LiveThing", extra={"FAKE_CLAUDE_TEXTCALL": "1"})
    check(res.get("mode") == "lite" and any("tool call as text" in n for n in res.get("notes", [])), f"text tool call detected: {res.get('notes')}")

    # 4. lite context honours the guard: no protected file, no dotenv
    sent = json.dumps(remote.chats[-1]) if remote.chats else ""
    check("src/a.py" in sent, "lite search context includes tracked hit")
    check("TOPSECRET" not in sent and "secret.txt" not in sent, "protected-paths excluded from lite context")
    check("ENVSECRET" not in sent, "dotenv excluded from lite context")

    # 5. model missing on GPU -> local CPU
    remote.models = ["llama3.1:8b", "qwen3-coder:30b"]
    res = agent("search", "LiveThing")
    check(res.get("endpoint") == "local" and res.get("mode") == "lite", f"missing model -> local: {res}")
    check(any("lacks gpt-oss:20b" in n for n in res.get("notes", [])), "says why it fell back")
    remote.models = ["qwen3-coder:30b", "gpt-oss:20b"]

    # 6. diff in lite mode skips protected files
    (proj / "src" / "a.py").write_text("def LiveThing():\n    return 2\n")
    (proj / "secret.txt").write_text("LiveThing CHANGED-SECRET\n")
    res = agent("diff", "--base", "HEAD", "--endpoint", "local")
    sent = json.dumps(local.chats[-1]) if local.chats else ""
    check(res.get("ok") and res.get("mode") == "lite", "local diff review")
    check("return 2" in sent and "CHANGED-SECRET" not in sent and "skipped: protected path" in sent, "diff context honours guard")

    # 6b. lite calls append a counts-only line to the usage ledger
    led = tmp / "l.jsonl"
    res = agent("search", "SECRET-QUERY-TEXT LiveThing", extra={"FAKE_CLAUDE_FAIL": "1", "NIU_LOCAL_USAGE_LEDGER": str(led)})
    check(res.get("mode") == "lite" and res.get("ok"), f"lite fallback ran: {res}")
    rows = [json.loads(x) for x in led.read_text().splitlines()] if led.exists() else []
    check(len(rows) == 1, f"exactly one ledger line per lite call: {rows}")
    if rows:
        row = rows[0]
        check(set(row) == {"v", "id", "ts", "ep", "model", "task", "domain", "in", "out"} and row["ep"] == "remote" and row["model"] == "gpt-oss:20b"
              and row["task"] == "search" and row["domain"] == "PERSONAL" and row["in"] == 123 and row["out"] == 45 and row["v"] == 1,
              f"ledger line content (run_task passes the domain): {row}")
    raw_led = led.read_text()
    for needle in ("LITE ANSWER", "SECRET-QUERY-TEXT", "LiveThing", remote.url, local.url, "gw-test-key-123", str(proj), "src/a.py"):
        check(needle not in raw_led, f"ledger holds no {needle!r}")
    check(oct(led.stat().st_mode & 0o777) == "0o600", f"ledger is 0600: {oct(led.stat().st_mode)}")
    check(oct(led.parent.stat().st_mode & 0o777) in ("0o700", oct(tmp.stat().st_mode & 0o777)), "ledger dir mode")
    # digest path (git log through run_digest) passes the domain too
    led2 = tmp / "l2.jsonl"
    res = agent("git", "--kind", "log", extra={"NIU_LOCAL_USAGE_LEDGER": str(led2)})
    rows2 = [json.loads(x) for x in led2.read_text().splitlines()] if led2.exists() else []
    check(res.get("ok") and res.get("mode") == "digest" and len(rows2) == 1 and rows2[0]["task"] == "git" and rows2[0]["domain"] == "PERSONAL",
          f"digest records task git with the domain: {res.get('notes')} {rows2}")

    def lite_call(env_extra, ep_url=None):
        """lite_run against the fake endpoint in a subprocess; returns (answer, exception name)."""
        code = ("import sys; sys.path.insert(0, sys.argv[1]); import niu_ollama as no\n"
                "try:\n    print(no.lite_run({'name': 'remote', 'url': sys.argv[2]}, 'gpt-oss:20b', 'ask', 'q', 'ctx', 10, domain='PERSONAL'))\n"
                "except Exception as e:\n    print('EXC', type(e).__name__)\n")
        r = subprocess.run([sys.executable, "-c", code, str(SH / "lib"), ep_url or remote.url], env=dict(base_env, **env_extra), capture_output=True, text=True, timeout=30)
        return r.stdout.strip(), r.stderr.strip()

    ref, _ = lite_call({"NIU_LOCAL_USAGE_LEDGER": str(tmp / "ref.jsonl")})
    check(ref == "LITE ANSWER src/a.py:1", f"reference answer: {ref}")
    target = tmp / "target.jsonl"
    target.write_text("keep\n")
    os.chmod(target, 0o600)
    cases = {"symlink": lambda p: p.symlink_to(target), "directory": lambda p: p.mkdir()}
    for name, mk in cases.items():
        pth = tmp / f"iso-{name}.jsonl"
        mk(pth)
        ans, err = lite_call({"NIU_LOCAL_USAGE_LEDGER": str(pth)})
        check(ans == ref and err == "", f"ledger as a {name}: same answer, no error ({ans!r} {err!r})")
    check(target.read_text() == "keep\n", "nothing written through the symlink")
    if os.getuid() != 0:
        ro = tmp / "ro"
        ro.mkdir()
        os.chmod(ro, 0o500)
        ans, err = lite_call({"NIU_LOCAL_USAGE_LEDGER": str(ro / "sub" / "l.jsonl")})
        check(ans == ref and err == "" and not (ro / "sub").exists(), "unwritable ledger dir: same answer")
        os.chmod(ro, 0o700)
    loose = tmp / "loose.jsonl"
    loose.write_text("")
    os.chmod(loose, 0o644)
    ans, _ = lite_call({"NIU_LOCAL_USAGE_LEDGER": str(loose)})
    check(ans == ref and loose.read_text() == "", "a file with group/other bits is not written")
    remote.no_counts = True
    nc = tmp / "nc.jsonl"
    ans, _ = lite_call({"NIU_LOCAL_USAGE_LEDGER": str(nc)})
    check(ans == ref and not nc.exists(), "response without counts: no line")
    remote.no_counts = False
    for sw in ("NIU_USAGE_TOKENS", "NIU_USAGE_COLLECT"):
        off = tmp / f"off-{sw}.jsonl"
        ans, _ = lite_call({"NIU_LOCAL_USAGE_LEDGER": str(off), sw: "0"})
        check(ans == ref and not off.exists(), f"{sw}=0: no ledger line")
    # rotation at 512 KiB
    rot = tmp / "rot.jsonl"
    rot.write_text(("x" * 99 + "\n") * 5400)
    os.chmod(rot, 0o600)
    ans, _ = lite_call({"NIU_LOCAL_USAGE_LEDGER": str(rot)})
    old = rot.with_name("rot.jsonl.1")
    check(ans == ref and old.exists() and old.stat().st_size > 512 * 1024 and len(rot.read_text().splitlines()) == 1 and oct(old.stat().st_mode & 0o777) == "0o600",
          f"rotation: .1 holds the full file, the new one has one line")
    # parallel appends do not interleave
    par = tmp / "par.jsonl"
    ps_ = [subprocess.Popen([sys.executable, "-c", "import sys; sys.path.insert(0, sys.argv[1]); import niu_local_usage as L\n"
                             "for _ in range(40): L.record('remote', 'qwen3:14b', 'ask', 'PERSONAL', {'prompt_eval_count': 1, 'eval_count': 2})",
                             str(SH / "lib")], env=dict(base_env, NIU_LOCAL_USAGE_LEDGER=str(par))) for _ in range(4)]
    for p_ in ps_:
        p_.wait(30)
    lines_ = par.read_text().splitlines()
    check(len(lines_) == 160 and all(json.loads(x)["out"] == 2 for x in lines_), f"parallel appends: {len(lines_)} whole lines")

    # config dir: niu-agent setup and niu_usage.local_agent_root() agree
    cfgd = tmp / "cfgdir"
    r = subprocess.run([sys.executable, str(AGENT), "setup"], env=dict(base_env, NIU_AGENT_CONFIG_DIR=str(cfgd)), capture_output=True, text=True, timeout=30)
    printed = r.stdout.strip().rsplit(" ", 1)[-1]
    r2 = subprocess.run([sys.executable, "-c", "import sys; sys.path.insert(0, sys.argv[1]); import niu_usage as U; print(U.local_agent_root())", str(SH / "lib")],
                        env=dict(base_env, NIU_AGENT_CONFIG_DIR=str(cfgd), CLAUDE_CONFIG_DIR=str(tmp / "no-claude")), capture_output=True, text=True, timeout=30)
    check(printed == str(cfgd) and r2.stdout.strip() == "None", f"setup path {printed!r}; no projects dir yet: {r2.stdout.strip()!r}")
    (cfgd / "projects").mkdir(exist_ok=True)
    r2 = subprocess.run([sys.executable, "-c", "import sys; sys.path.insert(0, sys.argv[1]); import niu_usage as U; print(U.local_agent_root())", str(SH / "lib")],
                        env=dict(base_env, NIU_AGENT_CONFIG_DIR=str(cfgd), CLAUDE_CONFIG_DIR=str(tmp / "no-claude")), capture_output=True, text=True, timeout=30)
    check(r2.stdout.strip() == f"{printed}/projects" or r2.stdout.strip() == str(Path(printed).resolve() / "projects"), f"same dir for the same env: {printed} {r2.stdout.strip()}")

    # 7. GPU box down -> local; both down -> clear failure
    remote.stop()
    res = agent("search", "LiveThing")
    check(res.get("endpoint") == "local" and any("remote unreachable" in n for n in res.get("notes", [])), f"remote down -> local: {res.get('notes')}")
    local.stop()
    res = agent("search", "LiveThing")
    check(res.get("ok") is False and len(res.get("notes", [])) >= 2, "both down -> not ok, with reasons")

    # 8. MCP server round trip (endpoints down: tools still answer, with errors)
    p = subprocess.Popen([sys.executable, str(MCP)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
                         env=dict(base_env, NIU_PROJECT_DIR=str(proj)))

    def rpc(i, method, params=None):
        p.stdin.write(json.dumps({"jsonrpc": "2.0", "id": i, "method": method, "params": params or {}}) + "\n"); p.stdin.flush()
        return json.loads(p.stdout.readline())

    init = rpc(1, "initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t"}})
    check(init["result"]["serverInfo"]["name"] == "niu-local", "MCP initialize")
    p.stdin.write(json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}) + "\n"); p.stdin.flush()
    tools = {t["name"] for t in rpc(2, "tools/list")["result"]["tools"]}
    check(tools == {"local_search", "local_diff_review", "local_ask", "local_status", "local_logs", "local_ci", "local_git",
                "local_bitbake_start", "local_bitbake_status", "local_bitbake_summary", "local_bitbake_cancel"}, f"MCP tools: {tools}")
    st = rpc(3, "tools/call", {"name": "local_status", "arguments": {}})
    check("remote" in st["result"]["content"][0]["text"], "local_status tool")
    sr = rpc(4, "tools/call", {"name": "local_search", "arguments": {"query": "LiveThing"}})
    check(sr["result"]["isError"] is True and "unreachable" in sr["result"]["content"][0]["text"], "search reports endpoints down")
    esc_ = rpc(5, "tools/call", {"name": "local_search", "arguments": {"query": "x", "path": "../../.."}})
    check(esc_["result"]["isError"] is True and "inside the project" in esc_["result"]["content"][0]["text"], "path cannot escape project")
    unk = rpc(6, "tools/call", {"name": "rm_rf", "arguments": {}})
    check("error" in unk, "unknown tool rejected")
    miss = rpc(7, "tools/call", {"name": "local_search", "arguments": {}})
    check(miss["result"]["isError"] is True and "missing argument" in miss["result"]["content"][0]["text"], "missing argument reported")
    bad = rpc(8, "tools/call", {"name": "local_logs", "arguments": {"service": "-rf"}})
    check(bad["result"]["isError"] is True and "service must match" in bad["result"]["content"][0]["text"], "local_logs rejects a flag-like service")
    bl = rpc(9, "tools/call", {"name": "local_git", "arguments": {"kind": "blame"}})
    check(bl["result"]["isError"] is True and "blame needs a file path" in bl["result"]["content"][0]["text"], "local_git blame needs a path")
    bb = rpc(10, "tools/call", {"name": "local_bitbake_start", "arguments": {"target": "-c"}})
    bbt = bb["result"]["content"][0]["text"]
    check(bb["result"]["isError"] is True and bbt.strip() and "bb-" not in bbt, f"local_bitbake_start rejects target '-c' and starts nothing: {bbt[:120]}")
    p.stdin.close(); p.wait(5)

    # ---------- api_key_file: endpoints behind an authenticating gateway ----------
    gw = Fake(["qwen2.5-coder:3b"], key="gw-test-key-123")
    keyf = tmp / "gw.key"
    keyf.write_text("gw-test-key-123\n"); os.chmod(keyf, 0o600)
    gwcfg = tmp / "gw-ollama.json"

    def gw_probe(key_file, cfg_path=gwcfg):
        gwcfg.write_text(json.dumps({"endpoints": {"gw": {"url": gw.url, "api_key_file": str(key_file), "mode": "lite",
                                                           "models": {"ask": "qwen2.5-coder:3b"}}}}))
        (state / "ollama-health.json").unlink(missing_ok=True)
        code = ("import json,sys; sys.path.insert(0, sys.argv[1]); import niu_ollama as no; "
                "ep = no.load_config()['endpoints']['gw']; h = no.health(ep, force=True); "
                "ans = no.lite_run(ep, 'qwen2.5-coder:3b', 'ask', 'q', 'ctx', 10) if h['up'] else None; "
                "print(json.dumps({'up': h['up'], 'error': h['error'], 'answer': ans, 'has_key': 'api_key_file' in ep}))")
        env = dict(base_env, NIU_OLLAMA_CONFIG=str(cfg_path))
        r = subprocess.run([sys.executable, "-c", code, str(SH / "lib")], env=env, capture_output=True, text=True, timeout=30)
        try:
            return json.loads(r.stdout)
        except ValueError:
            print("gw probe output:", r.stdout, r.stderr)
            return {}

    ok = gw_probe(keyf)
    check(ok.get("up") is True and "LITE ANSWER" in (ok.get("answer") or ""), f"key file: health and /api/chat send the bearer key ({ok})")
    os.chmod(keyf, 0o644)
    loose = gw_probe(keyf)
    check(loose.get("up") is False and loose.get("error") == "api key file: perms", f"key file readable by others is refused ({loose})")
    os.chmod(keyf, 0o600)
    link = tmp / "gw-link.key"; link.symlink_to(keyf)
    sym = gw_probe(link)
    check(sym.get("up") is False and sym.get("error") == "api key file: perms", f"symlinked key file is refused ({sym})")
    miss_k = gw_probe(tmp / "nope.key")
    check(miss_k.get("up") is False and miss_k.get("error") == "api key file: missing", f"missing key file reported ({miss_k})")
    gwcfg.write_text(json.dumps({"endpoints": {"gw": {"url": gw.url, "api_key_file": str(keyf), "mode": "agent",
                                                       "models": {"search": "qwen2.5-coder:3b"}}}}))
    ga = agent("search", "where is LiveThing defined?", extra={"NIU_OLLAMA_CONFIG": str(gwcfg)})
    genv = last_claude().get("env", {})
    check(ga.get("ok") and ga.get("endpoint") == "gw" and ga.get("mode") == "agent", f"agent mode through the gateway: {ga}")
    check(genv.get("ANTHROPIC_BASE_URL") == gw.url and genv.get("ANTHROPIC_AUTH_TOKEN") == "gw-test-key-123",
          "agent mode sends the gateway key as ANTHROPIC_AUTH_TOKEN")
    sink = Fake(["qwen2.5-coder:3b"])
    gw.redirect_to = sink.url
    redir = gw_probe(keyf)
    gw.redirect_to = None
    check(redir.get("up") is False and "redirect refused" in (redir.get("error") or ""), f"keyed request refuses a redirect ({redir})")
    check(not any(sink.auth_seen), f"bearer key never reaches the redirect target ({sink.auth_seen})")
    sink.stop()
    fake_shared = tmp / "fake-shared"; fake_shared.mkdir()
    (fake_shared / "ollama.template.json").write_text(json.dumps({"endpoints": {"gw": {"url": gw.url, "api_key_file": str(keyf)}}}))
    code = ("import sys; from pathlib import Path; sys.path.insert(0, sys.argv[1]); import niu_ollama as no; "
            "no.SHARED = Path(sys.argv[2]); print('api_key_file' in no.load_config()['endpoints']['gw'])")
    env = {k: v for k, v in base_env.items() if k != "NIU_OLLAMA_CONFIG"}
    r = subprocess.run([sys.executable, "-c", code, str(SH / "lib"), str(fake_shared)], env=env, capture_output=True, text=True, timeout=30)
    check(r.stdout.strip() == "False", f"tracked template cannot set api_key_file ({r.stdout.strip()} {r.stderr[-200:]})")
    gw.stop()

    # ---------- gateway aliases: auto:agent / auto:digest ----------
    auto = Fake(["auto:agent", "auto:digest"])
    auto.served = "qwen3:14b"
    autocfg = tmp / "auto-ollama.json"
    autocfg.write_text(json.dumps({"endpoints": {"gwauto": {"url": auto.url, "label": "GW", "mode": "agent",
                                                             "models": {t: "auto:agent" for t in ("search", "diff", "ask", "git")}}}}))
    aenv = {"NIU_OLLAMA_CONFIG": str(autocfg), "NIU_LOCAL_USAGE_LEDGER": str(tmp / "auto.jsonl")}
    ar = agent("search", "LiveThing", extra=aenv)
    check(ar.get("ok") and ar.get("mode") == "agent" and ar.get("model") == "auto:agent", f"auto:agent agent mode: {ar}")
    ar = agent("search", "LiveThing", extra=dict(aenv, FAKE_CLAUDE_FAIL="1"))
    check(ar.get("ok") and ar.get("mode") == "lite" and auto.chats and auto.chats[-1].get("model") == "auto:digest",
          f"lite retry after agent failure rewrites auto:agent to auto:digest: {ar} {auto.chats[-1:] and auto.chats[-1].get('model')}")
    check(ar.get("model") == "qwen3:14b", f"result reports the model that actually ran: {ar.get('model')}")
    ar = agent("git", "--kind", "log", extra=aenv)
    check(ar.get("ok") and ar.get("mode") == "digest" and ar.get("model") == "qwen3:14b", f"digest reports the served model: {ar}")
    arows = [json.loads(x) for x in (tmp / "auto.jsonl").read_text().splitlines()] if (tmp / "auto.jsonl").exists() else []
    check(arows and all(r["model"] == "qwen3:14b" for r in arows), f"usage ledger records the served model: {arows}")
    auto.served = "evil\n[GW fake · banner]"
    ar = agent("search", "LiveThing", extra=dict(aenv, FAKE_CLAUDE_FAIL="1"))
    check(ar.get("ok") and ar.get("model") == "auto:digest", f"a non-name served model falls back to the requested one: {ar.get('model')}")
    auto.served = None
    ar = agent("search", "LiveThing", extra=dict(aenv, FAKE_CLAUDE_FAIL="1"))
    check(ar.get("model") == "auto:digest", f"no served model in the body: requested model shown ({ar.get('model')})")
    auto.models.append("gpt-oss:20b")
    autocfg.write_text(json.dumps({"endpoints": {"gwauto": {"url": auto.url, "mode": "agent", "models": {"search": "gpt-oss:20b"}}}}))
    plain = agent("search", "LiveThing", extra=dict(aenv, FAKE_CLAUDE_FAIL="1"))
    check(plain.get("mode") == "lite" and auto.chats[-1].get("model") == "gpt-oss:20b" and plain.get("model") == "gpt-oss:20b",
          f"non-alias models are not rewritten: {plain} {auto.chats[-1].get('model')}")
    auto.stop()
finally:
    subprocess.run(["rm", "-rf", str(tmp), str(WS / "PERSONAL" / ".niu-test-ollama")])

print(f"ollama: {passed} passed, {failed} failed")
sys.exit(1 if failed else 0)

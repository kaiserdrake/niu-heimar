#!/usr/bin/env python3
"""Tests for niu_state.LiveState (shared incremental cache used by niu-dash and agents-dash)."""
import os
import sys
import tempfile
import time
from pathlib import Path

tmp = tempfile.mkdtemp()
os.environ["NIU_EVENTS_DB"] = str(Path(tmp) / "events.db")
# The fixtures use "Vanaheim" as a satellite; pin the hub label so the test passes on a host really named Vanaheim.
os.environ["NIU_HOST_LABEL"] = "Hub"
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
from niu_events import connect  # noqa: E402
from niu_state import LiveState, build, load, to_json, today_stats  # noqa: E402

passed = failed = 0


def check(cond, msg):
    global passed, failed
    if cond:
        passed += 1
    else:
        failed += 1
        print(f"FAIL: {msg}")


con = connect()


def ins(event, sid="s1", ts=None, **kw):
    con.execute("INSERT INTO events(ts,event,session_id,domain,project,project_dir,agent_id,agent_type,tool,summary)"
                " VALUES(?,?,?,?,?,?,?,?,?,?)",
                (ts or time.time(), event, sid, "PERSONAL", "app", "/x", kw.get("aid"), kw.get("at"), kw.get("tool"), kw.get("s", "")))
    con.commit()


def summary(sessions):
    return {sid: (s["state"], sorted(s["subagents"]), len(s["tools"]), s["edited"]) for sid, s in sessions.items()}


ins("SessionStart"); ins("UserPromptSubmit"); ins("PreToolUse", tool="Edit")
ins("SubagentStart", aid="a1", at="security-reviewer")

lv = LiveState(86400)
v1 = lv.refresh()
full = build(load(86400), time.time())
check(summary(lv.sessions) == summary(full), "first build matches a full rebuild")
check(lv.refresh() == v1, "no new events -> no rebuild")

ins("PreToolUse", aid="a1", at="security-reviewer", tool="Bash", s="npm audit")
check(lv.refresh() == v1, "rebuild throttled within 1s")
time.sleep(1.05)
v2 = lv.refresh()
check(v2 == v1 + 1, "new event -> rebuild after throttle window")
check(lv.sessions["s1"]["subagents"]["a1"]["current"][0] == "Bash", "incremental event applied")
check(summary(lv.sessions) == summary(build(load(86400), time.time())), "incremental state matches a full rebuild")
js = lv.json_for(None)
check(js is lv.json_for(None), "per-domain JSON memoized until next rebuild")
check(lv.json_for("WORK")["sessions"] == [], "domain filter applied")

# Out-of-order timestamp (async hooks can insert slightly late)
ins("PreToolUse", sid="s2", ts=time.time() - 5, tool="Read")
time.sleep(1.05)
lv.refresh()
check(all(lv.events[i]["ts"] <= lv.events[i + 1]["ts"] for i in range(len(lv.events) - 1)), "events kept in time order")
check("s2" in lv.sessions, "late event included")

# Window trimming
short = LiveState(3)
ins("SessionStart", sid="old", ts=time.time() - 10)
ins("SessionStart", sid="fresh")
short.refresh()
check("old" not in short.sessions and "fresh" in short.sessions, "events outside the window are dropped")

# Store reset/prune (ids go backwards) is detected
con.execute("DELETE FROM events"); con.commit()
ins("SessionStart", sid="after-reset")
time.sleep(1.05)
lv.refresh()
check(set(lv.sessions) == {"after-reset"}, f"reset detected: {set(lv.sessions)}")

# Idle rebuild keeps stale/idle states moving even without events
LiveState.IDLE_REBUILD = 0.5
v = lv.refresh(); time.sleep(1.1)
check(lv.refresh() == v + 1, "idle rebuild after IDLE_REBUILD")

# Throttle scales with cost
lv.cost = 0.3  # pretend the last build took 300 ms -> next build at least 3 s later
lv.dirty = True; lv.built_at = time.time()
v = lv.refresh()
check(lv.refresh() == v, "slow builds back off (throttle * cost)")

# ---------- naming, system events, local-agent linking (pure build()) ----------
import json as _json  # noqa: E402
T = time.time()


def E(dt, event, sid, **kw):
    return {"id": int(dt * 1000), "ts": T + dt, "event": event, "session_id": sid, "domain": "PERSONAL", "project": "app",
            "project_dir": "/p/app", "agent_id": kw.get("aid"), "agent_type": kw.get("at"), "tool": kw.get("tool"),
            "tool_use_id": kw.get("tuid"), "summary": kw.get("s", "")}


evs = [
    E(0, "SessionStart", "main", s=_json.dumps({"title": "Add login page", "model": "claude-opus-5-5"})),
    E(1, "UserPromptSubmit", "main"),
    E(2, "PreToolUse", "main", tool="mcp__niu-local__local_search", tuid="t1", s="where is auth handled"),
    E(3, "SessionStart", "loc1", s=_json.dumps({"local": "gpt-oss:20b", "task": "search"})),
    E(4, "PreToolUse", "loc1", tool="Grep", s="auth"),
    E(5, "SessionEnd", "loc1"),
    E(6, "PostToolUse", "main", tool="mcp__niu-local__local_search", tuid="t1"),
    E(7, "SessionStart", "loc2", s=_json.dumps({"local": "gpt-oss:20b", "task": "diff"})),  # no open call -> no parent
    E(8, "PreToolUse", "web", tool="gh", s="o/r#1: merged"),                                   # dashboard's own log entry
    E(9, "SessionStart", "old", s="local:qwen3:14b"),                                          # pre-upgrade format
]
ss = build(evs, T + 10)
check(ss["main"].get("title") == "Add login page" and ss["main"].get("model") == "claude-opus-5-5", "title and model recorded")
check(ss["loc1"].get("parent_session") == "main" and ss["loc1"].get("parent_tool") == "local_search", "local run linked to caller")
check(ss["loc1"].get("query") == "where is auth handled" and ss["loc1"].get("task") == "search", "local run carries query and task")
check(ss["loc2"].get("parent_session") is None, "no caller -> no link")
check("web" not in ss, "dashboard system events are not a session")
check(ss["old"].get("local") == "qwen3:14b", "older local label still understood")
js = to_json(ss, evs, T + 10)
check(any(e["session_id"] == "web" for e in js["feed"]), "system events still in the feed")
check(next(s for s in js["sessions"] if s["id"] == "loc1")["parent_session"] == "main", "link exported to the page")

# ---------- hand-off chain and /develop progress (simulated run) ----------
run = [
    E(0, "SessionStart", "dev", s=_json.dumps({"title": "Add --version flag"})),
    E(1, "UserPromptSubmit", "dev"),
    E(2, "PreToolUse", "dev", tool="Skill", s="develop"),
    E(3, "PreToolUse", "dev", tool="Agent", s="designer: Design --version flag"),
    E(4, "SubagentStart", "dev", aid="d1", at="designer"),
    E(5, "PreToolUse", "dev", aid="d1", at="designer", tool="Read", s="bin/niu-dash"),
    E(20, "SubagentStop", "dev", aid="d1", at="designer"),
]
st = to_json(build(run, T + 21), run, T + 21)["sessions"][0]
stages = {p["stage"]: p["status"] for p in st["pipeline"] or []}
check(stages.get("design") == "done" and stages.get("approve") == "active" and stages.get("implement") == "pending",
      f"after design: waiting for approval {stages}")

run += [
    E(25, "PreToolUse", "dev", tool="AskUserQuestion"),
    E(40, "PreToolUse", "dev", tool="Edit", s="bin/niu-dash"),
    E(41, "PreToolUse", "dev", tool="Write", s="tests/v.py"),
    E(50, "PreToolUse", "dev", tool="mcp__niu-local__local_diff_review", tuid="ld", s="error handling"),
    E(51, "SessionStart", "ldiff", s=_json.dumps({"local": "gpt-oss:20b", "task": "diff"})),
    E(70, "SessionEnd", "ldiff"),
    E(71, "PostToolUse", "dev", tool="mcp__niu-local__local_diff_review", tuid="ld"),
    E(80, "PreToolUse", "dev", tool="Agent", s="security-reviewer: review"),
    E(80.5, "PreToolUse", "dev", tool="Agent", s="test-reviewer: review"),
    E(81, "SubagentStart", "dev", aid="r1", at="security-reviewer"),
    E(81.5, "SubagentStart", "dev", aid="r2", at="test-reviewer"),
]
st = to_json(build(run, T + 90), run, T + 90)["sessions"]
dev = next(x for x in st if x["id"] == "dev")
stages = {p["stage"]: p["status"] for p in dev["pipeline"]}
check(stages == {"design": "done", "approve": "done", "implement": "done", "local review": "done", "review": "active",
                 "report": "pending"}, f"mid-review stages {stages}")
groups = dev["chain"]["groups"]
check(groups[0] == ["d1"] and groups[1][0].startswith("impl:") and groups[2] == ["ldiff"] and sorted(groups[3]) == ["r1", "r2"],
      f"steps in order, reviewers in parallel: {groups}")
hand = {(h["from"], h["to"]): h["label"] for h in dev["chain"]["handoffs"]}
impl_id = groups[1][0]
check(hand.get(("d1", impl_id)) == "design", "designer → implement carries the design")
check(hand.get((impl_id, "ldiff")) == "code changes", "implement → local diff review carries code changes")
check(hand.get(("ldiff", "r1")) == "findings" and ("ldiff", "r2") not in hand, "local review → one hand-off into the reviewer phase")
check(not any(k[0] in ("r1", "r2") for k in hand), "no hand-off out of reviewers still running")

run += [E(120, "SubagentStop", "dev", aid="r1", at="security-reviewer"), E(125, "SubagentStop", "dev", aid="r2", at="test-reviewer"),
        E(126, "Stop", "dev")]
dev = next(x for x in to_json(build(run, T + 130), run, T + 130)["sessions"] if x["id"] == "dev")
stages = {p["stage"]: p["status"] for p in dev["pipeline"]}
check(stages.get("review") == "done" and stages.get("report") == "done", f"finished run {stages}")
check(dev["chain"]["review_rounds"] == 1 and {st["id"]: st.get("round") for st in dev["chain"]["steps"]}["r1"] == 1,
      "one review round, both reviewers in round 1")
plain = [E(0, "SessionStart", "p"), E(1, "PreToolUse", "p", tool="Edit")]
check(to_json(build(plain, T + 2), plain, T + 2)["sessions"][0]["pipeline"] is None, "no /develop -> no progress strip")

# Model per agent: actual (SubagentStop transcript) > spawn override > agent definition > inherited
import importlib.util, json as _json  # noqa: E401,E402
pdir = Path(tmp) / "proj"
(pdir / ".claude" / "agents").mkdir(parents=True)
(pdir / ".claude" / "agents" / "designer.md").write_text("---\nname: designer\ndescription: d\nmodel: opus\n---\nbody\n")
(pdir / ".claude" / "agents" / "helper.md").write_text("---\nname: helper\ndescription: d\nmodel: inherit\n---\n")
M = lambda ts, ev, **kw: {**E(ts, ev, "m", **kw), "project_dir": str(pdir)}  # noqa: E731
mrun = [M(0, "SessionStart", s='{"model":"claude-opus-5-5"}'), M(1, "UserPromptSubmit"),
        M(2, "PreToolUse", tool="Agent", s="designer: plan it"), M(3, "SubagentStart", aid="d1", at="designer"),
        M(4, "PreToolUse", tool="Agent", s="helper@haiku: quick look"), M(5, "SubagentStart", aid="h1", at="helper"),
        M(6, "PreToolUse", tool="Agent", s="helper: inherit"), M(7, "SubagentStart", aid="h2", at="helper"),
        M(8, "SubagentStop", aid="d1", at="designer", s='{"model":"claude-opus-5-5"}'),
        M(9, "Stop", s='{"model":"claude-sonnet-5-5"}')]
ms = to_json(build(mrun, T + 10), mrun, T + 10)["sessions"][0]
mm = {x["id"]: (x["model"], x["model_src"]) for x in ms["subagents"]}
check(mm["d1"] == ("claude-opus-5-5", "actual"), f"actual model from transcript: {mm}")
check(mm["h1"] == ("haiku", "requested"), f"spawn override: {mm}")
check(mm["h2"] == ("claude-opus-5-5", "inherited"), f"inherit -> session model at spawn time: {mm}")
check(ms["model"] == "claude-sonnet-5-5", f"session model follows the latest turn: {ms['model']}")
check({x["id"]: x["task"] for x in ms["subagents"]}["h1"] == "quick look", "task text without the @model part")
mrun2 = [M(0, "SessionStart"), M(2, "PreToolUse", tool="Agent", s="designer: plan"), M(3, "SubagentStart", aid="d9", at="designer")]
check(to_json(build(mrun2, T + 4), mrun2, T + 4)["sessions"][0]["subagents"][0]["model_src"] == "definition", "agent definition model")

# Hook: model of the last assistant message, only from transcripts under the Claude config dir
spec = importlib.util.spec_from_file_location("agent_events", Path(__file__).resolve().parents[1] / "hooks" / "agent-events.py")
ae = importlib.util.module_from_spec(spec); spec.loader.exec_module(ae)
cdir = Path(tmp) / "claudecfg" / "projects" / "x"
cdir.mkdir(parents=True)
os.environ["CLAUDE_CONFIG_DIR"] = str(Path(tmp) / "claudecfg")
tr = cdir / "t.jsonl"
tr.write_text("\n".join(_json.dumps(o) for o in (
    {"type": "assistant", "message": {"model": "claude-opus-5-5"}}, {"type": "user", "message": {"content": "hi"}},
    {"type": "assistant", "message": {"model": "claude-sonnet-5-5"}}, {"type": "assistant", "message": {"model": "<synthetic>"}})) + "\n")
check(ae.model_from_transcript(str(tr)) == "claude-sonnet-5-5", "last real assistant model")
outside = Path(tmp) / "elsewhere.jsonl"
outside.write_text(tr.read_text())
check(ae.model_from_transcript(str(outside)) is None, "transcripts outside the Claude config dir are ignored")
bad = cdir / "b.jsonl"
bad.write_text(_json.dumps({"message": {"model": "x y <script>"}}) + "\n")
check(ae.model_from_transcript(str(bad)) is None and ae.model_from_transcript(None) is None, "invalid model strings rejected")
check(ae.summarize("Agent", {"subagent_type": "helper", "description": "d", "model": "haiku"}, "") == "helper@haiku: d", "spawn summary carries model")
check(ae.summarize("Agent", {"subagent_type": "helper", "description": "d", "model": "a b"}, "") == "helper: d", "bad override dropped")

# /develop with Sonnet implementer agents and no reviewers (they run per PR): implement done, review skipped, report done
drun = [E(0, "SessionStart", "dv"), E(1, "UserPromptSubmit", "dv"), E(2, "SubagentStart", "dv", aid="ds", at="designer"),
        E(10, "SubagentStop", "dv", aid="ds", at="designer"), E(12, "PreToolUse", "dv", tool="AskUserQuestion"),
        E(20, "SubagentStart", "dv", aid="i1", at="implementer"), E(21, "SubagentStart", "dv", aid="i2", at="implementer"),
        E(40, "SubagentStop", "dv", aid="i1", at="implementer")]
dv = to_json(build(drun, T + 41), drun, T + 41)["sessions"][0]
check({p["stage"]: p["status"] for p in dv["pipeline"]}["implement"] == "active", f"implement active while a worker runs: {dv['pipeline']}")
drun += [E(45, "SubagentStop", "dv", aid="i2", at="implementer"), E(50, "Stop", "dv")]
dv = to_json(build(drun, T + 51), drun, T + 51)["sessions"][0]
st = {p["stage"]: p["status"] for p in dv["pipeline"]}
check((st["implement"], st["review"], st["report"]) == ("done", "skipped", "done"), f"build-only /develop run: {st}")

# Stale: a working session that went quiet for 30 min is stale; a waiting one stays waiting (needs you) for 12 h
q = [E(0, "SessionStart", "w1"), E(1, "UserPromptSubmit", "w1"), E(2, "Notification", "w1", s="permission_prompt"),
     E(0, "SessionStart", "k1"), E(1, "UserPromptSubmit", "k1")]
qs = {x["id"]: x["state"] for x in to_json(build(q, T + 3600), q, T + 3600)["sessions"]}
check(qs == {"w1": "waiting", "k1": "stale"}, f"waiting survives 1 h, working goes stale: {qs}")
qs = {x["id"]: x["state"] for x in to_json(build(q, T + 13 * 3600), q, T + 13 * 3600)["sessions"]}
check(qs["w1"] == "stale", f"waiting goes stale after 12 h: {qs}")

# ---------- multi-machine: host on sessions/feed, hosts list, host filter, no file lookups for remote sessions ----------
import niu_state  # noqa: E402
from niu_events import host_label, show_domain  # noqa: E402

RT = 1_700_000_000.0


def R(dt, event, sid, host, **kw):
    return {"id": 0, "ts": RT + dt, "event": event, "session_id": sid, "domain": kw.get("domain", "PERSONAL"), "project": "app",
            "project_dir": f"{host}:PERSONAL/app" if host else "/x/PERSONAL/app", "agent_id": kw.get("aid"), "agent_type": kw.get("at"),
            "tool": kw.get("tool"), "summary": kw.get("s", ""), "tool_use_id": None, "host": host}


mm = [R(0, "SessionStart", "hub1", None), R(1, "UserPromptSubmit", "hub1", None),
      R(0, "SessionStart", "van1", "Vanaheim", domain="(workspace)"), R(1, "UserPromptSubmit", "van1", "Vanaheim", domain="(workspace)"),
      R(2, "SubagentStart", "van1", "Vanaheim", aid="a1", at="designer", domain="(workspace)"),
      R(3, "PreToolUse", "van1", "Vanaheim", tool="Bash", s="ls", domain="(workspace)")]
mm.sort(key=lambda e: e["ts"])
mss = build(mm, RT + 5)
check(mss["van1"]["host"] == "Vanaheim" and mss["hub1"]["host"] is None, "sessions carry host from their first event")

boom_calls = []


def boom(name):
    def f(*a, **k):
        boom_calls.append(name)
        raise AssertionError(f"{name} must not be called for a remote session")
    return f


real = (niu_state.agent_source, niu_state.agent_model, niu_state.project_agents)
niu_state.agent_source, niu_state.agent_model, niu_state.project_agents = boom("agent_source"), boom("agent_model"), boom("project_agents")
try:
    only_remote = build([e for e in mm if e["host"]], RT + 5)
    rj = to_json(only_remote, [e for e in mm if e["host"]], RT + 5)
    vs = rj["sessions"][0]
    check(vs["id"] == "van1" and vs["host"] == "Vanaheim" and vs["pending"] == [], f"remote session renders without lookups: {vs['pending']}")
    check(vs["subagents"][0]["source"] == "remote" and vs["subagents"][0]["model"] is None, "remote subagent: source remote, no model from files")
    check(not boom_calls, f"no local file lookups for remote sessions: {boom_calls}")
    sess_model = {**only_remote["van1"], "model": "opus"}
    only_remote["van1"] = sess_model
    check(to_json(only_remote, [], RT + 5)["sessions"][0]["subagents"][0]["model"] == "opus", "remote model inherited from events only")
finally:
    niu_state.agent_source, niu_state.agent_model, niu_state.project_agents = real

mj = to_json(mss, mm, RT + 5)
check(mj["hosts"] == sorted({host_label(), "Vanaheim"}), f"hosts list incl. the hub label: {mj['hosts']}")
check({s["id"]: s["host"] for s in mj["sessions"]} == {"hub1": None, "van1": "Vanaheim"}, "every session has a host")
check(all("host" in f for f in mj["feed"]) and {f["host"] for f in mj["feed"]} == {None, "Vanaheim"}, "every feed row has a host")
vj = to_json(mss, mm, RT + 5, host="Vanaheim")
check([s["id"] for s in vj["sessions"]] == ["van1"] and {f["host"] for f in vj["feed"]} == {"Vanaheim"}, "host filter: remote only")
hj = to_json(mss, mm, RT + 5, host=host_label())
check([s["id"] for s in hj["sessions"]] == ["hub1"] and {f["host"] for f in hj["feed"]} == {None}, "host == host_label() means hub rows")
check(to_json(mss, mm, RT + 5, host="Nope")["sessions"] == [], "unknown host -> nothing")
check(show_domain("(workspace)", "Vanaheim") == "WORKSPACE" and show_domain("(workspace)") == "WORKSPACE", "(workspace) is WORKSPACE, not a host name")

# same project_dir key on two hosts stays distinct; a remote open niu-local call never links a hub session
two = [R(0, "SessionStart", "x1", "Vanaheim"), R(0, "SessionStart", "x2", None)]
check(build(two, RT + 1)["x1"]["project_dir"] != build(two, RT + 1)["x2"]["project_dir"], "project_dir keys keep hosts apart")

# memo key includes host; old rows without a host key still build
mlv = LiveState(10 * 365 * 86400)
mlv.sessions, mlv.events, mlv.built_at, mlv.version = mss, mm, RT + 5, 1
check(mlv.json_for(None, 60, "Vanaheim") is not mlv.json_for(None, 60), "memo key includes host")
check(mlv.json_for(None, 60, "Vanaheim") is mlv.json_for(None, 60, "Vanaheim"), "host JSON memoized")
legacy = [{k: v for k, v in e.items() if k != "host"} for e in mm if not e["host"]]
check(build(legacy, RT + 5)["hub1"]["host"] is None and to_json(build(legacy, RT + 5), legacy, RT + 5)["feed"][0]["host"] is None,
      "events without a host column (old DB) are hub rows")

# ---------- local_bitbake builds as synthetic local runs (parenting, heartbeats, outcome, parent liveness, feed) ----------
BB = _json.dumps({"local": "bitbake", "task": "busybox", "title": "bitbake busybox"})
bb = [
    E(0, "SessionStart", "caller"), E(1, "UserPromptSubmit", "caller"),
    E(2, "SessionStart", "other"), E(3, "UserPromptSubmit", "other"),
    E(4, "PreToolUse", "caller", tool="mcp__niu-local__local_bitbake_start", tuid="bt", s="busybox"),
    E(5, "PreToolUse", "other", tool="mcp__niu-local__local_search", tuid="os", s="where"),  # opened later, still open
    E(6, "SessionStart", "bb-20261130-120000-abcdef", s=BB),
    E(7, "PostToolUse", "caller", tool="mcp__niu-local__local_bitbake_start", tuid="bt"),
    E(8, "PreToolUse", "bb-20261130-120000-abcdef", tool="build", s="starting"),
    E(9, "Stop", "caller"),
]
bss = build(bb, T + 10)
kid = bss["bb-20261130-120000-abcdef"]
check((kid.get("parent_session"), kid.get("parent_tool")) == ("caller", "local_bitbake_start"),
      f"bitbake run prefers the open local_bitbake_start call: {kid.get('parent_session')} {kid.get('parent_tool')}")
check(kid["state"] == "working" and kid["current"][:2] == ("build", "starting"), f"first heartbeat -> working: {kid['state']}")

# heartbeat every 25 min for 3 h keeps the kid working; the parent (quiet the whole time) is not stale and shows child_busy
hb = list(bb) + [E(10 + i * 1500, "PreToolUse", "bb-20261130-120000-abcdef", tool="build", s=f"tasks {i} of 99")
                 for i in range(1, 8)]
# a parent that was working (not idle) with no own events for ~3 h
hb = [e for e in hb if not (e["session_id"] == "caller" and e["event"] == "Stop")]
now3 = T + 10 + 7 * 1500 + 60
hj = to_json(build(hb, now3), hb, now3)
by = {s["id"]: s for s in hj["sessions"]}
check(by["bb-20261130-120000-abcdef"]["state"] == "working", f"heartbeats keep the build working: {by['bb-20261130-120000-abcdef']['state']}")
check(by["caller"]["state"] == "working" and by["caller"]["child_busy"] is True,
      f"parent with a live build is not stale: {by['caller']['state']} {by['caller']['child_busy']}")
check(by["other"]["state"] == "stale" and by["other"]["child_busy"] is False, f"unrelated quiet session still goes stale: {by['other']['state']}")
check(not any(f["event"] == "PreToolUse" and f["tool"] == "build" for f in hj["feed"]), "heartbeat rows are not in the feed")
check(any(f["event"] == "SessionStart" and f["session_id"] == "bb-20261130-120000-abcdef" for f in hj["feed"]),
      "the build's SessionStart is still in the feed")

# the kid goes stale (heartbeats stop for > 30 min) -> the parent can go stale again
later = now3 + 3600
lj = {s["id"]: s for s in to_json(build(hb, later), hb, later)["sessions"]}
check(lj["bb-20261130-120000-abcdef"]["state"] == "stale" and lj["caller"]["state"] == "stale" and not lj["caller"]["child_busy"],
      f"stale build no longer keeps the parent alive: {lj['caller']['state']}")

# the build ends with an outcome; ended kids do not keep the parent alive
done = hb + [E(10 + 7 * 1500 + 30, "SessionEnd", "bb-20261130-120000-abcdef", s="failed")]
dj = {s["id"]: s for s in to_json(build(done, now3), done, now3)["sessions"]}
check(dj["bb-20261130-120000-abcdef"]["outcome"] == "failed" and dj["bb-20261130-120000-abcdef"]["ended"], "SessionEnd failed -> outcome")
check(dj["caller"]["state"] == "stale" and not dj["caller"]["child_busy"], f"ended build no longer keeps the parent alive: {dj['caller']['state']}")
check(dj["caller"]["outcome"] is None and dj["other"]["outcome"] is None, "Claude sessions have no outcome")
plain_end = [E(0, "SessionStart", "c"), E(1, "SessionEnd", "c", s="other")]
check(to_json(build(plain_end, T + 2), plain_end, T + 2)["sessions"][0]["outcome"] is None, "outcome only for local runs")
agent_end = [E(0, "SessionStart", "la", s=_json.dumps({"local": "gpt-oss:20b", "task": "search"})), E(1, "SessionEnd", "la", s="other")]
check(to_json(build(agent_end, T + 2), agent_end, T + 2)["sessions"][0]["outcome"] is None, "niu-agent exit reason is not an outcome")

# without an open local_bitbake_start call the bitbake run falls back to any open niu-local call
fb = [E(0, "SessionStart", "c2"), E(1, "PreToolUse", "c2", tool="mcp__niu-local__local_status", tuid="ls"),
      E(2, "SessionStart", "bb-x", s=BB)]
check(build(fb, T + 3)["bb-x"].get("parent_tool") == "local_status", "bitbake run falls back to another open niu-local call")
check(bss["caller"]["bg"]["build"] == 1 and bss["caller"]["bg_busy"] and bss["caller"]["child_busy"],
      f"a live build is background work of its caller: {bss['caller']['bg']}")
check(by["caller"]["bg"]["build"] == 1 and by["caller"]["bg_busy"] is True, "bg.build exported with child_busy")
check(lj["caller"]["bg"]["build"] == 0 and lj["caller"]["bg_busy"] is False, "a stale build is no background work")

# ---------- background work reported at Stop (shells, background subagents) ----------
from niu_state import BG_REPORT_CAP_SECS, STALE_SECS  # noqa: E402


def STOP(dt, sid, bg=None):
    return E(dt, "Stop", sid, s=_json.dumps({"model": "claude-opus-5-5", **({} if bg is None else {"bg": bg})}))


# 1. a background shell reported at Stop: idle + bg_busy until the report cap runs out
sh = [E(0, "SessionStart", "b1"), E(1, "UserPromptSubmit", "b1"), STOP(2, "b1", {"shell": 1})]
b1 = build(sh, T + 60)["b1"]
check(b1["state"] == "idle" and b1["bg_busy"] and b1["bg"]["shell"] == 1 and b1["bg"]["reported"] == T + 2
      and b1["bg"]["since"] == T + 2, f"reported background shell: {b1['state']} {b1['bg']}")
check(b1["model"] == "claude-opus-5-5", "Stop with bg still records the model")
late = build(sh, T + 2 + BG_REPORT_CAP_SECS + 1)["b1"]
check(not late["bg_busy"] and late["bg"]["shell"] == 0 and late["state"] == "idle", f"report expires after the cap: {late['bg']}")
check(build(sh, T + 2 + BG_REPORT_CAP_SECS)["b1"]["bg_busy"], "report still counts right at the cap")
js1 = next(s for s in to_json(build(sh, T + 60), sh, T + 60)["sessions"] if s["id"] == "b1")
check(js1["bg_busy"] is True and js1["bg"]["shell"] == 1 and js1["child_busy"] is False, f"to_json bg fields: {js1['bg']}")

# 2. the next prompt clears the report; a later Stop with bg={} says nothing is running
sh2 = sh + [E(3, "UserPromptSubmit", "b1")]
check(not build(sh2, T + 4)["b1"]["bg_busy"], "UserPromptSubmit clears the report")
sh2 += [STOP(5, "b1", {})]
b1b = build(sh2, T + 6)["b1"]
check(b1b["state"] == "idle" and not b1b["bg_busy"], f"Stop bg={{}} -> no background work: {b1b['bg']}")
check(not build(sh + [E(3, "SessionEnd", "b1")], T + 4)["b1"]["bg_busy"], "SessionEnd clears the report")
check(not build(sh + [E(3, "SessionStart", "b1")], T + 4)["b1"]["bg_busy"], "SessionStart clears the report")
check(build([E(0, "SessionStart", "o"), STOP(1, "o", {"other": 2})], T + 2)["o"]["bg"]["other"] == 2, "other background tasks count")

# 3. a background subagent named by id stays open; its tool calls keep the parent idle; SubagentStop clears it
ag = [E(0, "SessionStart", "b3"), E(1, "UserPromptSubmit", "b3"), E(2, "SubagentStart", "b3", aid="a1", at="Explore"),
      STOP(3, "b3", {"agent": 1, "ids": ["a1"]})]
b3 = build(ag, T + 4)["b3"]
a1 = b3["subagents"]["a1"]
check(a1["stop"] is None and a1["bg"] and b3["state"] == "idle" and b3["bg"]["agent"] == 1 and b3["bg_busy"],
      f"background subagent stays open: stop={a1['stop']} bg={a1['bg']} {b3['state']} {b3['bg']}")
check(b3["bg"]["since"] == T + 2 and b3["bg"]["reported"] is None, f"bg since = agent start: {b3['bg']}")
ag2 = ag + [E(10, "PreToolUse", "b3", aid="a1", at="Explore", tool="Grep", s="x"), E(11, "PostToolUse", "b3", aid="a1", at="Explore", tool="Grep")]
b3b = build(ag2, T + 12)["b3"]
check(b3b["state"] == "idle" and b3b["subagents"]["a1"]["last"] == T + 11 and b3b["subagents"]["a1"]["tools"],
      f"background subagent's tools keep the parent idle: {b3b['state']}")
js3 = next(s for s in to_json(build(ag2, T + 12), ag2, T + 12)["sessions"] if s["id"] == "b3")
check(js3["subagents"][0]["bg"] is True and js3["subagents"][0]["stop"] is None, "subagents[].bg exported")
b3c = build(ag2 + [E(13, "SubagentStop", "b3", aid="a1", at="Explore")], T + 14)["b3"]
check(b3c["bg"]["agent"] == 0 and not b3c["bg_busy"], f"SubagentStop clears bg.agent: {b3c['bg']}")
# ...and the agent reporting back re-invokes the parent: working, then the next Stop restates the truth
b3d = build(ag2 + [E(13, "SubagentStop", "b3", aid="a1"), E(14, "UserPromptSubmit", "b3")], T + 15)["b3"]
check(b3d["state"] == "working", "the background agent reporting back makes the parent work again")

# 4. count-only snapshot (no ids): the N most recently started open subagents stay open, the rest close
cnt = [E(0, "SessionStart", "b4"), E(1, "UserPromptSubmit", "b4"), E(2, "SubagentStart", "b4", aid="old", at="Explore"),
       E(3, "SubagentStart", "b4", aid="new", at="Explore"), STOP(4, "b4", {"agent": 1})]
b4 = build(cnt, T + 5)["b4"]
check(b4["subagents"]["new"]["stop"] is None and b4["subagents"]["new"]["bg"], "count fallback keeps the most recent open")
check(b4["subagents"]["old"]["stop"] == T + 4 and not b4["subagents"]["old"]["bg"], "count fallback closes the others")
# ids that don't match any hook agent id also fall back to the count
b4i = build(cnt[:-1] + [STOP(4, "b4", {"agent": 1, "ids": ["zz"]})], T + 5)["b4"]
check(b4i["subagents"]["new"]["stop"] is None and b4i["subagents"]["old"]["stop"] == T + 4, "unknown ids fall back to the count")
# a later Stop that no longer lists the agent closes it
b4l = build(cnt + [E(5, "UserPromptSubmit", "b4"), STOP(6, "b4", {})], T + 7)["b4"]
check(b4l["subagents"]["new"]["stop"] == T + 6 and not b4l["bg_busy"], "a later snapshot without the agent closes it")

# 5. legacy Stop (no bg) closes every subagent, exactly as before
leg = cnt[:-1] + [STOP(4, "b4")]
b5 = build(leg, T + 5)["b4"]
check(all(sb["stop"] == T + 4 and not sb["bg"] for sb in b5["subagents"].values()) and not b5["bg_busy"]
      and b5["bg"] == {"build": 0, "agent": 0, "shell": 0, "other": 0, "since": None, "reported": None},
      f"legacy Stop closes all subagents: {b5['bg']}")
leg2 = cnt[:-1] + [E(4, "Stop", "b4", s="")]
check(all(sb["stop"] == T + 4 for sb in build(leg2, T + 5)["b4"]["subagents"].values()), "Stop without summary closes all")
bad = cnt[:-1] + [STOP(4, "b4", "x")]
check(all(sb["stop"] == T + 4 for sb in build(bad, T + 5)["b4"]["subagents"].values()) and not build(bad, T + 5)["b4"]["bg_busy"],
      "a non-dict bg is no snapshot")
legw = leg + [E(10, "PreToolUse", "b4", aid="new", at="Explore", tool="Grep")]
check(build(legw, T + 11)["b4"]["state"] == "working", "legacy: a closed subagent's late tool call still flips the parent to working")

# 6. a quiet background subagent stops counting; a live one keeps a non-idle parent from going stale
q = build(ag, T + 3 + STALE_SECS + 5)["b3"]
check(q["bg"]["agent"] == 0 and not q["bg_busy"], f"a background agent quiet > 30 min no longer counts: {q['bg']}")
wk = [E(0, "SessionStart", "b6"), E(1, "UserPromptSubmit", "b6"), E(2, "SubagentStart", "b6", aid="a1", at="Explore"),
      STOP(3, "b6", {"agent": 1, "ids": ["a1"]}), E(4, "Notification", "b6", s="permission")]
wk += [E(5 + i * 1200, "PreToolUse", "b6", aid="a1", at="Explore", tool="Read") for i in range(1, 40)]
nowk = T + 5 + 39 * 1200 + 60
b6 = build(wk, nowk)["b6"]
check(b6["state"] == "waiting" and b6["bg"]["agent"] == 1, f"background agent calls don't clear waiting; parent not stale: {b6['state']}")

# ---------- phantom helper stops and one hand-off per phase boundary ----------
ph = [E(0, "SessionStart", "ph"), E(1, "SubagentStart", "ph", aid="d1", at="designer"),
      E(2, "SubagentStop", "ph", aid="d1", at="designer"), E(3, "SubagentStop", "ph", aid="h1")]
pss = build(ph, T + 5)
p1 = pss["ph"]
check("h1" not in p1["subagents"] and p1["ran"] == {"designer"}, "phantom stop ignored")
pch = to_json(pss, ph, T + 5)["sessions"][0]["chain"]
check(all("h1" not in g for g in pch["groups"]) and all(x["id"] != "h1" for x in pch["steps"]), "phantom stop not in chain")
check(today_stats(pss, T + 5)["subagent_runs"] == 1, "phantom stop not counted in today stats")
check(any(r.get("agent_id") == "h1" for r in to_json(pss, ph, T + 5)["feed"]), "phantom raw row still in the feed")
dm = [E(0, "SessionStart", "dm"), E(1, "SessionEnd", "dm", s="dismissed"), E(2, "SubagentStop", "dm", aid="h9")]
check(build(dm, T + 3)["dm"]["ended"] is True, "phantom stop does not revive a dismissed session")
rs = [E(0, "SessionStart", "rs"), E(1, "PreToolUse", "rs", aid="x1", tool="Read"), E(2, "SubagentStop", "rs", aid="x1")]
rss = build(rs, T + 3)["rs"]
check(rss["subagents"].get("x1", {}).get("stop") is not None and "subagent" in rss["ran"], "stop with tool events kept")
ty = [E(0, "SessionStart", "ty"), E(1, "SubagentStop", "ty", aid="y1", at="Explore")]
check("y1" in build(ty, T + 2)["ty"]["subagents"], "typed stop without start kept")
pp = [E(0, "SessionStart", "pp"), E(1, "UserPromptSubmit", "pp"),
      E(2, "SubagentStart", "pp", aid="d1", at="designer"), E(5, "SubagentStop", "pp", aid="d1", at="designer")]
for n, (st_, en) in enumerate([(10, 20), (10.5, 21), (11, 25), (11.5, 22)], 1):
    pp += [E(st_, "SubagentStart", "pp", aid=f"i{n}", at="implementer"), E(en, "SubagentStop", "pp", aid=f"i{n}", at="implementer")]
for n, (st_, en) in enumerate([(30, 40), (30.5, 41)], 1):
    pp += [E(st_, "SubagentStart", "pp", aid=f"r{n}", at="security-reviewer"), E(en, "SubagentStop", "pp", aid=f"r{n}", at="security-reviewer")]
pch = to_json(build(pp, T + 50), pp, T + 50)["sessions"][0]["chain"]
check(pch["groups"] == [["d1"], ["i1", "i2", "i3", "i4"], ["r1", "r2"]], f"phases grouped: {pch['groups']}")
check([(h["from"], h["to"], h["label"]) for h in pch["handoffs"]] == [("d1", "i1", "design"), ("i3", "r1", "code changes")],
      f"one hand-off per phase boundary: {pch['handoffs']}")

print(f"live: {passed} passed, {failed} failed")
os.system(f"rm -rf {tmp}")
sys.exit(1 if failed else 0)

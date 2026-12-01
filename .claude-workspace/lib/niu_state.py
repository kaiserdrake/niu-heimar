"""Shared session/subagent model built from the event store (used by agents-dash and niu-dash)."""
import json
import re
import threading
import time
from datetime import datetime

import niu_events
from niu_events import EDIT_TOOLS, MANDATORY, agent_model, agent_source, connect, host_label, project_agents

# Progress heartbeat rows of a synthetic local run (a local_bitbake build): PreToolUse with this tool name.
HEARTBEAT_TOOL = getattr(niu_events, "HEARTBEAT_TOOL", "build")

MAX_TICKS = 400


def new_sub(e):
    return {"type": e["agent_type"] or "subagent", "start": e["ts"], "stop": None, "current": None,
            "tools": [], "task": "", "parent": None, "model": None, "model_req": None, "model_ctx": None,
            "last": e["ts"], "bg": False}


STALE_SECS = 30 * 60
# Background shells/tasks Claude Code reported at a Stop count as running for at most this long (no completion event).
BG_REPORT_CAP_SECS = 2 * 3600
# A background subagent with no events for this long is treated as gone.
BG_AGENT_QUIET_SECS = STALE_SECS
# A session waiting for the user (permission prompt, question) stays "needs you" much longer before it counts as gone.
WAITING_STALE_SECS = 12 * 3600


def parse_since(s):
    units = {"s": 1, "m": 60, "h": 3600, "d": 86400}
    if s and s[-1] in units:
        return float(s[:-1]) * units[s[-1]]
    return float(s)


def dur(secs):
    secs = max(0, int(secs))
    if secs < 60:
        return f"{secs}s"
    if secs < 3600:
        return f"{secs // 60}m{secs % 60:02d}s"
    if secs < 86400:
        return f"{secs // 3600}h{(secs % 3600) // 60:02d}m"
    return f"{secs // 86400}d{(secs % 86400) // 3600}h"


def load(since_secs):
    try:
        con = connect(readonly=True)
    except FileNotFoundError:
        return []
    try:
        rows = con.execute("SELECT * FROM events WHERE ts >= ? ORDER BY ts, id",
                           (time.time() - since_secs,)).fetchall()
    finally:
        con.close()
    return [dict(r) for r in rows]


SYSTEM_SESSIONS = {"web"}  # events written by the dashboard itself (e.g. PR merges): feed only, not a session


def _bg_count(v):
    return min(max(v, 0), 99) if isinstance(v, int) and not isinstance(v, bool) else 0


def _close_subs(s, ts, bg):
    """Stop: close the session's open subagents, except those Claude Code reported as still running in the
    background (`bg` = the Stop summary's snapshot: by id, else the N most recently started). No snapshot = close all."""
    open_ = [(aid, sb) for aid, sb in s["subagents"].items() if sb["stop"] is None]
    keep = set()
    if isinstance(bg, dict):
        ids = bg.get("ids") if isinstance(bg.get("ids"), list) else []
        keep = {aid for aid, _ in open_ if aid in ids}
        n = _bg_count(bg.get("agent"))
        if not keep and n:  # ids missing or not the hook's agent ids: fall back to the count
            keep = {aid for aid, _ in sorted(open_, key=lambda kv: -kv[1]["start"])[:n]}
    for aid, sb in open_:
        if aid in keep:
            sb["bg"] = True
        else:
            sb["stop"], sb["current"] = ts, None
            s["ran"].add(sb["type"])


def _session_info(summary):
    """SessionStart/UserPromptSubmit summary: JSON {title, model, local, task} (or the older 'local:<model>')."""
    summary = summary or ""
    if summary.startswith("{"):
        try:
            return json.loads(summary)
        except ValueError:
            return {}
    if summary.startswith("local:"):
        return {"local": summary[6:]}
    return {}


# A session "performs a release" when one of its tool calls is one of these (Bash summary = first line of the command,
# redacted, max 120 chars; Skill summary = the skill name). Read-only forms do not count.
_GH_RELEASE = re.compile(r"(?:^|[\s;&|(])gh\s+release\s+(?!(?:list|view|download)\b)\S")
_GIT_TAG = re.compile(r"(?:^|[\s;&|(])git(?:\s+-C\s+\S+)?\s+tag\b([^;&|]*)")
_RELEASE_PLEASE = re.compile(r"(?:^|[\s;&|(/])release-please(?:\s|$|[;&|])")
_TAG_READONLY_LONG = {"--list", "--delete", "--verify", "--contains", "--no-contains", "--merged", "--no-merged", "--points-at"}


def _git_tag_creates(args):
    """True if the arguments after `git tag` name a tag to create: list/delete/verify/filter forms and a bare `git tag` do not."""
    positional = False
    for tok in args.split():
        if tok.startswith("--"):
            if tok.split("=")[0] in _TAG_READONLY_LONG:
                return False
        elif tok.startswith("-") and len(tok) > 1:
            if any(c in tok[1:] for c in "ldvn"):  # -l list, -d delete, -v verify, -n lines (a list option)
                return False
        else:
            positional = True
    return positional


def release_signal(tool, summary):
    """True if one tool call (tool name, summary) is a release action."""
    summary = summary or ""
    if tool == "Skill":
        return summary.strip().rsplit(":", 1)[-1] == "dual-review"
    if tool != "Bash":
        return False
    m = _GIT_TAG.search(summary)
    return bool(_GH_RELEASE.search(summary) or _RELEASE_PLEASE.search(summary) or (m and _git_tag_creates(m.group(1))))


def performs_release(session_events):
    """Pure. True if a session performs a release: any of its PreToolUse rows (dicts with "tool" and "summary") is
    a Bash call whose first command line contains `gh release <subcommand>` (not list/view/download), `git tag <name>`
    (creating; `git tag -l`, `--list`, `-d`, `-v` and a bare `git tag` do not count) or `release-please`, or a Skill call
    to `dual-review`. A heuristic from what the hook store keeps; a release done by other means is not detected."""
    return any(e.get("event", "PreToolUse") == "PreToolUse" and release_signal(e.get("tool"), e.get("summary")) for e in session_events)


def build(events, now):
    sessions = {}
    open_local = {}  # project_dir -> open niu-local tool calls [{sid, ts, tool, query}]
    for e in events:
        sid = e["session_id"] or "?"
        if sid in SYSTEM_SESSIONS:
            continue
        if e["event"] == "PreToolUse" and (e["tool"] or "").startswith("mcp__niu-local__"):
            open_local.setdefault(e["project_dir"] or "", []).append(
                {"sid": sid, "ts": e["ts"], "tool": e["tool"].split("__")[-1], "query": e["summary"] or "", "id": e["tool_use_id"]})
        elif e["event"] == "PostToolUse" and (e["tool"] or "").startswith("mcp__niu-local__"):
            calls = open_local.get(e["project_dir"] or "", [])
            for c in calls:
                if c["sid"] == sid and (not e["tool_use_id"] or c["id"] == e["tool_use_id"]):
                    calls.remove(c)
                    break
        s = sessions.get(sid)
        if s is None:
            s = sessions[sid] = {
                "id": sid, "domain": e["domain"] or "?", "project": e["project"] or "",
                "project_dir": e["project_dir"] or "", "host": e.get("host") or None, "first": e["ts"], "last": e["ts"],
                "state": "idle", "since": e["ts"], "current": None, "edited": False,
                "subagents": {}, "ran": set(), "ended": False, "release": False,
                "tools": [], "waits": [], "pending_spawns": {}, "messages": [],
            }
        s["last"] = e["ts"]
        ev, aid = e["event"], e["agent_id"]
        if ev == "SubagentStop" and aid and not e["agent_type"] and aid not in s["subagents"]:
            # Claude Code's hidden helper agents: a bare stop, never a start or tool call (heuristic). Keep the raw row only.
            continue
        if s.get("dismissed") and ev != "SessionEnd":
            # dismissed from the dashboard, but it was alive after all: show it again
            s["ended"], s["dismissed"], s["state"], s["since"] = False, False, "working", e["ts"]
        sub = s["subagents"].get(aid) if aid else None

        def set_state(st, s=s, e=e):
            if s["state"] != st:
                s["state"], s["since"] = st, e["ts"]

        if ev in ("SessionStart", "UserPromptSubmit", "SessionEnd"):
            s.pop("bg_report", None)  # the re-invocation (or the next Stop) restates what runs in the background
        # a background subagent's own tool calls say nothing about the parent's turn
        bg_sub = bool(sub and sub.get("bg") and sub["stop"] is None)
        if ev in ("SessionStart", "UserPromptSubmit"):
            info = _session_info(e["summary"])
            for k in ("title", "model", "local", "task"):
                if info.get(k):
                    s[k] = info[k]
        if ev == "SessionStart":
            s["ended"] = False
            if s.get("local"):
                # A niu-agent run started while a session had a niu-local tool call open in this project:
                # that session is its caller. A bitbake build prefers an open local_bitbake_start call.
                calls = [c for c in reversed(open_local.get(s["project_dir"], [])) if c["sid"] != sid and e["ts"] >= c["ts"] - 2]
                if s["local"] == "bitbake":
                    calls = [c for c in calls if c["tool"] == "local_bitbake_start"] + calls
                if calls:
                    call = calls[0]
                    s["parent_session"], s["parent_tool"], s["query"] = call["sid"], call["tool"], call["query"]
            set_state("idle")
        elif ev == "UserPromptSubmit":
            set_state("working")
        elif ev == "PreToolUse":
            if aid and sub is None:  # tool call from a subagent we missed the start of
                sub = s["subagents"][aid] = new_sub(e)
            target = sub if sub else s
            if sub:
                sub["last"] = e["ts"]
            if not sub and e["tool"] == "Skill" and "develop" in (e["summary"] or ""):
                s.setdefault("develop_at", e["ts"])
            ticks = target.setdefault("tools", [])
            if len(ticks) < MAX_TICKS:
                ticks.append((e["ts"], e["tool"]))
            if e["tool"] in ("Agent", "Task"):
                stype, _, desc = (e["summary"] or "").partition(": ")
                stype, _, want = stype.rpartition("@") if "@" in stype else (stype, "", "")
                want = want if re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:\[\]-]{0,59}", want or "") else None
                s["pending_spawns"].setdefault(stype or "general-purpose", []).append((desc, aid, want or None))
            elif e["tool"] == "SendMessage":
                s["messages"].append({"ts": e["ts"], "from": aid or sid, "to": (e["summary"] or "").removeprefix("to: ")})
            target["current"] = (e["tool"], e["summary"], e["ts"], e["tool_use_id"])
            if e["tool"] in EDIT_TOOLS:
                s["edited"] = True
            if not s["release"]:
                s["release"] = performs_release([e])
            if s["state"] in ("idle", "waiting") and not bg_sub:
                set_state("working")
        elif ev == "PostToolUse":
            target = sub if sub else s
            if sub:
                sub["last"] = e["ts"]
            cur = target.get("current")
            if cur and (not e["tool_use_id"] or cur[3] == e["tool_use_id"]):
                target["current"] = None
            if s["state"] == "waiting" and not bg_sub:
                set_state("working")
        elif ev == "SubagentStart" and aid:
            sub = s["subagents"][aid] = new_sub(e)
            queue = s["pending_spawns"].get(sub["type"]) or s["pending_spawns"].get("general-purpose") or []
            if queue:
                sub["task"], sub["parent"], sub["model_req"] = queue.pop(0)
            sub["model_ctx"] = s.get("model")  # what an agent that inherits the model runs on
            set_state("working")
        elif ev == "SubagentStop" and aid:
            sub = sub or s["subagents"].setdefault(aid, new_sub(e))
            sub["stop"], sub["current"] = e["ts"], None
            s["ran"].add(sub["type"])
            sub["model"] = _session_info(e["summary"]).get("model") or sub.get("model")
        elif ev == "Notification":
            set_state("waiting")
            s["waits"].append(e["ts"])
            s["note"] = e["summary"]
        elif ev == "Stop":
            set_state("idle")
            info = _session_info(e["summary"])
            s["model"] = info.get("model") or s.get("model")
            s["current"] = None
            bg = info.get("bg") if isinstance(info, dict) else None
            _close_subs(s, e["ts"], bg)
            s.pop("bg_report", None)
            if isinstance(bg, dict):
                shell, other = _bg_count(bg.get("shell")), _bg_count(bg.get("other"))
                if shell or other:
                    s["bg_report"] = {"ts": e["ts"], "shell": shell, "other": other}
        elif ev == "SessionEnd":
            s["ended"] = True
            s["dismissed"] = (e["summary"] or "").startswith("dismissed")
            if s.get("local") == "bitbake":  # niu-agent runs end with Claude Code's exit reason, not an outcome
                s["outcome"] = (e["summary"] or "")[:20] or None
            set_state("ended")
    # Background work of a session whose own turn may have ended: live local runs it started (e.g. an hours-long
    # bitbake build), background subagents still running, and background shells/tasks reported at its last Stop.
    # A session waiting on a live local run or a background subagent is not stale.
    kid_last, kid_n, kid_first = {}, {}, {}
    for s in sessions.values():
        p = s.get("parent_session")
        if p and s.get("local") and not s["ended"] and now - s["last"] <= STALE_SECS:
            kid_last[p] = max(kid_last.get(p, 0), s["last"])
            kid_n[p] = kid_n.get(p, 0) + 1
            kid_first[p] = min(kid_first.get(p, s["first"]), s["first"])
    for s in sessions.values():
        sid = s["id"]
        agents = [sb for sb in s["subagents"].values()
                  if sb.get("bg") and sb["stop"] is None and now - sb.get("last", sb["start"]) <= BG_AGENT_QUIET_SECS]
        rep = s.get("bg_report")
        rep = rep if rep and now - rep["ts"] <= BG_REPORT_CAP_SECS else None
        starts = ([kid_first[sid]] if sid in kid_first else []) + [sb["start"] for sb in agents] + ([rep["ts"]] if rep else [])
        s["bg"] = {"build": kid_n.get(sid, 0), "agent": len(agents), "shell": rep["shell"] if rep else 0,
                   "other": rep["other"] if rep else 0, "since": min(starts) if starts else None,
                   "reported": rep["ts"] if rep else None}
        s["bg_busy"] = bool(starts)
        s["child_busy"] = sid in kid_last
        quiet = now - max([s["last"], kid_last.get(sid, 0)] + [sb.get("last", sb["start"]) for sb in agents])
        if not s["ended"] and s["state"] != "idle" and quiet > (WAITING_STALE_SECS if s["state"] == "waiting" else STALE_SECS):
            s["state"] = "stale"
        s["flagged"] = s["release"] and s["edited"] and s["state"] in ("idle", "ended", "stale") and not all(m in s["ran"] for m in MANDATORY)
    return sessions


def today_stats(sessions, now):
    midnight = datetime.fromtimestamp(now).replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
    today = [s for s in sessions.values() if s["last"] >= midnight]
    runs = {}
    for s in today:
        for sb in s["subagents"].values():
            if sb["start"] >= midnight:
                runs[sb["type"]] = runs.get(sb["type"], 0) + 1
    edited = [s for s in today if s["edited"]]
    reviewed = [s for s in edited if all(m in s["ran"] for m in MANDATORY)]
    flagged = [s for s in today if s["flagged"]]
    return {
        "sessions": len(today), "subagent_runs": sum(runs.values()),
        "runs": sorted(runs.items(), key=lambda kv: -kv[1]),
        "edited": len(edited), "reviewed": len(reviewed), "flagged": [s["id"] for s in flagged],
        "flagged_projects": sorted({f"{s['domain']}/{s['project']}" for s in flagged}),
    }


REVIEWERS = ("security-reviewer", "test-reviewer")
HANDOFF_LABEL = {"designer": "design", "implement": "code changes", "implementer": "code changes", "security-reviewer": "verdict",
                 "test-reviewer": "verdict", "diff": "findings", "search": "findings", "ask": "answer"}


def chain(s, local_kids):
    """Ordered steps a session ran (agents, local agents, its own implement stretches), grouped where they ran in
    parallel, plus hand-offs between consecutive groups. Agents never talk directly: the session passes each
    step's result on to the next; that's what a hand-off shows."""
    steps = [{"id": aid, "kind": "agent", "name": sb["type"], "start": sb["start"], "end": sb["stop"]}
             for aid, sb in s["subagents"].items()]
    steps += [{"id": l["id"], "kind": "local", "name": l.get("task") or "local", "start": l["first"],
               "end": l["last"] if l["ended"] else None} for l in local_kids]
    # the session's own edits between agent steps = "implement" stretches
    bounds = sorted(st["start"] for st in steps)
    edits = [ts for ts, t in s.get("tools", []) if t in EDIT_TOOLS]
    runs = {}
    for ts in edits:
        k = sum(1 for b in bounds if b <= ts)
        runs.setdefault(k, []).append(ts)
    for k, ts_list in runs.items():
        open_ = s["state"] == "working" and k == len(bounds) and s.get("current") and s["current"][0] in EDIT_TOOLS
        steps.append({"id": f"impl:{s['id']}:{k}", "kind": "implement", "name": "implement", "start": min(ts_list),
                      "end": None if open_ else max(ts_list), "edits": len(ts_list)})
    steps.sort(key=lambda st: st["start"])
    groups = []
    for st in steps:
        g = groups[-1] if groups else None
        # parallel if it started before every member of the current group had finished
        if g and any(m["end"] is None or st["start"] < m["end"] for m in g) and st["kind"] != "implement" \
                and all(m["kind"] != "implement" for m in g):
            g.append(st)
        else:
            groups.append([st])
    # a review round = one (parallel) group that ran at least one mandatory reviewer
    rounds = 0
    for g in groups:
        if any(m["name"] in REVIEWERS for m in g):
            rounds += 1
            for m in g:
                if m["name"] in REVIEWERS:
                    m["round"] = rounds
    handoffs = []
    for a, b in zip(groups, groups[1:]):
        if any(m["end"] is None for m in a):
            continue
        # one hand-off per phase boundary: the member whose completion released the next phase -> its first member
        src, dst = max(a, key=lambda m: m["end"]), b[0]
        labels = {HANDOFF_LABEL.get(m["name"], "result") for m in a}
        handoffs.append({"from": src["id"], "to": dst["id"], "label": labels.pop() if len(labels) == 1 else "results",
                         "at": dst["start"]})
    return {"steps": steps, "groups": [[m["id"] for m in g] for g in groups], "handoffs": handoffs,
            "review_rounds": rounds}


def develop_stages(s, ch):
    """Progress of a /develop run (design → approve → implement → local review → review → report), or None."""
    steps = ch["steps"]
    designers = [st for st in steps if st["name"] == "designer"]
    if not designers and not s.get("develop_at"):
        return None
    t0 = min([st["start"] for st in designers] + ([s["develop_at"]] if s.get("develop_at") else []))
    after = lambda t: [st for st in steps if st["start"] >= t]  # noqa: E731
    stages = []

    def add(name, status, at=None):
        stages.append({"stage": name, "status": status, "at": at})

    d_end = None
    if not designers:
        add("design", "active" if s["state"] == "working" else "pending")
    elif any(st["end"] is None for st in designers):
        add("design", "active", designers[0]["start"])
    else:
        d_end = max(st["end"] for st in designers)
        add("design", "done", d_end)
    is_impl = lambda st: st["kind"] == "implement" or st["name"] == "implementer"  # noqa: E731 - own edits or Sonnet workers
    impl = [st for st in after(d_end or t0) if is_impl(st)] if d_end else []
    asked = [ts for ts, t in s.get("tools", []) if t == "AskUserQuestion" and d_end and ts >= d_end]
    if not d_end:
        add("approve", "pending")
    elif impl:
        add("approve", "done", asked[0] if asked else impl[0]["start"])
    else:
        add("approve", "active", asked[0] if asked else d_end)
    i_start = impl[0]["start"] if impl else None
    later = [st for st in after(i_start) if not is_impl(st)] if i_start else []
    if not impl:
        add("implement", "pending")
    else:
        running = any(st["end"] is None for st in impl if st["name"] == "implementer")
        add("implement", "done" if later or (not running and any(st["end"] for st in impl) and s["state"] != "working") else "active", i_start)
    localrev = [st for st in later if st["kind"] == "local" and st["name"] == "diff"]
    revs = [st for st in later if st["name"] in REVIEWERS]
    if localrev:
        add("local review", "active" if any(st["end"] is None for st in localrev) else "done", localrev[0]["start"])
    else:
        add("local review", "skipped" if revs else "pending")
    idle = s["state"] in ("idle", "ended")
    if not revs:
        # reviewers run once per PR (CLAUDE.md §2): a finished build without them is not "pending"
        built = next(st["status"] for st in stages if st["stage"] == "implement") == "done"
        add("review", "skipped" if built and idle else "pending")
    elif any(st["end"] is None for st in revs) or not all(any(r["name"] == n for r in revs) for n in REVIEWERS):
        add("review", "active", revs[0]["start"])
    else:
        add("review", "done", max(st["end"] for st in revs))
    review_done = stages[-1]["status"] in ("done", "skipped")
    add("report", "done" if review_done and idle else "active" if review_done else "pending")
    return stages


def agent_model_for(s, sb):
    """{model, model_src}: actual (from its transcript) > spawn override > agent definition > inherited."""
    if sb.get("model"):
        return {"model": sb["model"], "model_src": "actual"}
    if sb.get("model_req"):
        return {"model": sb["model_req"], "model_src": "requested"}
    m = None if s.get("host") else agent_model(s["project_dir"], sb["type"])  # remote: no local agent files
    if m and m != "inherit":
        return {"model": m, "model_src": "definition"}
    m = sb.get("model_ctx") or s.get("model")
    return {"model": m, "model_src": "inherited"} if m else {"model": None, "model_src": None}


def _host_ok(host_of, host):
    """host filter: None = all hosts; the hub's own label = rows with no host; else that machine."""
    if not host:
        return True
    h = host_of or None
    return h is None if host == host_label() else h == host


def to_json(sessions, events, now, domain=None, show_ended=True, feed_n=60, host=None):
    """JSON-ready state for the web dashboard. Remote sessions (host set) never touch local files."""
    out = []
    kids_of = {}
    for s in sessions.values():
        if s.get("parent_session"):
            kids_of.setdefault(s["parent_session"], []).append(s)
    for s in sorted(sessions.values(), key=lambda s: -s["last"]):
        if domain and s["domain"] != domain:
            continue
        if not _host_ok(s.get("host"), host):
            continue
        remote = bool(s.get("host"))
        if s["ended"] and not show_ended:
            continue
        subs = []
        for aid, sb in sorted(s["subagents"].items(), key=lambda kv: kv[1]["start"]):
            subs.append({
                "id": aid, "type": sb["type"], "source": "remote" if remote else agent_source(s["project_dir"], sb["type"]),
                "start": sb["start"], "stop": sb["stop"], "task": sb.get("task", ""),
                "parent": sb.get("parent") or s["id"],
                "current": list(sb["current"][:3]) if sb["current"] else None,
                "tools": sb.get("tools", []), "bg": bool(sb.get("bg")),
                **agent_model_for(s, sb),
            })
        ran_or_running = s["ran"] | {sb["type"] for sb in s["subagents"].values()}
        pending = [] if s["ended"] or remote else [
            {"type": n, "source": agent_source(s["project_dir"], n)}
            for n in project_agents(s["project_dir"]) if n not in ran_or_running]
        out.append({
            "id": s["id"], "host": s.get("host"), "domain": s["domain"], "project": s["project"], "state": s["state"],
            "since": s["since"], "first": s["first"], "last": s["last"], "ended": s["ended"],
            "current": list(s["current"][:3]) if s["current"] else None, "note": s.get("note"),
            "edited": s["edited"], "release": s["release"], "flagged": s["flagged"], "ran": sorted(s["ran"]),
            "subagents": subs, "pending": pending, "tools": s.get("tools", []),
            "waits": s.get("waits", []), "messages": s.get("messages", []), "local": s.get("local"),
            "title": s.get("title"), "model": s.get("model"), "task": s.get("task"),
            "parent_session": s.get("parent_session"), "parent_tool": s.get("parent_tool"), "query": s.get("query"),
            "outcome": s.get("outcome"), "child_busy": bool(s.get("child_busy")),
            "bg": s.get("bg"), "bg_busy": bool(s.get("bg_busy")),
            **(lambda ch: {"chain": ch, "pipeline": develop_stages(s, ch)})(chain(s, kids_of.get(s["id"], []))),
        })
    feed = []
    for e in reversed(events):
        if domain and e["domain"] != domain:
            continue
        if not _host_ok(e.get("host"), host):
            continue
        if e["event"] == "PreToolUse" and e["tool"] == HEARTBEAT_TOOL:
            continue  # build progress heartbeats would flood the feed
        feed.append({**{k: e[k] for k in ("ts", "event", "session_id", "domain", "project", "agent_id", "agent_type", "tool", "summary")},
                     "host": e.get("host") or None})
        if len(feed) >= feed_n:
            break
    return {"now": now, "sessions": out, "today": today_stats(sessions, now), "feed": feed,
            "domains": sorted({s["domain"] for s in sessions.values()}),
            "hosts": sorted({host_label()} | {s["host"] for s in sessions.values() if s.get("host")})}


# ---------- shared, incremental live state ----------

class LiveState:
    """Keeps the events of one time window in memory and rebuilds the model only when needed.

    Each refresh() reads only rows newer than the last seen id (one indexed query), trims rows that
    fell out of the window, and rebuilds when something changed or every IDLE_REBUILD seconds (for
    stale/idle states). A rebuild that took t seconds delays the next one by at least THROTTLE * t,
    so CPU stays bounded on very large histories no matter how many viewers are connected.
    """
    IDLE_REBUILD = 30.0
    THROTTLE = 10.0

    def __init__(self, since_secs):
        self.since = since_secs
        self.events, self.max_id = [], 0
        self.sessions, self.version, self.built_at, self.cost = {}, 0, 0.0, 0.0
        self.dirty = True
        self.lock = threading.Lock()
        self._json = {}

    def _read_new(self, cutoff):
        try:
            con = connect(readonly=True)
        except FileNotFoundError:
            return []
        try:
            rows = con.execute("SELECT * FROM events WHERE id > ? AND ts >= ? ORDER BY id",
                               (self.max_id, cutoff)).fetchall()
            if not rows:
                # Detect pruning or a reset store (max id went backwards).
                top = con.execute("SELECT max(id) FROM events").fetchone()[0] or 0
                if top < self.max_id:
                    self.events, self.max_id, self.dirty = [], 0, True
                    rows = con.execute("SELECT * FROM events WHERE ts >= ? ORDER BY id", (cutoff,)).fetchall()
        finally:
            con.close()
        return [dict(r) for r in rows]

    def refresh(self, force=False):
        with self.lock:
            now = time.time()
            cutoff = now - self.since
            new = self._read_new(cutoff)
            if new:
                in_order = not self.events or new[0]["ts"] >= self.events[-1]["ts"]
                self.events.extend(new)
                if not in_order or any(new[i]["ts"] > new[i + 1]["ts"] for i in range(len(new) - 1)):
                    self.events.sort(key=lambda e: (e["ts"], e["id"]))
                self.max_id = max(self.max_id, max(e["id"] for e in new))
                self.dirty = True
            drop = 0
            while drop < len(self.events) and self.events[drop]["ts"] < cutoff:
                drop += 1
            if drop:
                del self.events[:drop]
                self.dirty = True
            due = now - self.built_at >= max(1.0, self.THROTTLE * self.cost)
            idle_due = now - self.built_at >= self.IDLE_REBUILD
            if self.version == 0 or force or (due and (self.dirty or idle_due)):
                t0 = time.perf_counter()
                self.sessions = build(self.events, now)
                self.cost = time.perf_counter() - t0
                self.built_at, self.dirty = now, False
                self.version += 1
                self._json = {}
            return self.version

    def json_for(self, domain=None, feed_n=60, host=None):
        """to_json() of the current build, memoized per (domain, feed length, host) until the next rebuild."""
        with self.lock:
            key = (domain or "", feed_n, host or "")
            if key not in self._json:
                self._json[key] = to_json(self.sessions, self.events, self.built_at, domain, feed_n=feed_n, host=host)
            return self._json[key]


_LIVE = {}
_LIVE_LOCK = threading.Lock()


def live(since_secs):
    """Process-wide LiveState per window, shared by every viewer."""
    with _LIVE_LOCK:
        if since_secs not in _LIVE:
            _LIVE[since_secs] = LiveState(since_secs)
        return _LIVE[since_secs]


def mark_dirty():
    """Ask every live window to rebuild on its next refresh (e.g. after the server logs an event)."""
    with _LIVE_LOCK:
        for lv in _LIVE.values():
            lv.dirty = True
            lv.built_at = 0.0  # skip the throttle once so the change shows immediately

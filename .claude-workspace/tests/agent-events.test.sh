#!/usr/bin/env bash
# Tests for hooks/agent-events.py + bin/agents-dash, including a nested project with its own agents.
set -uo pipefail
WS="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/../.." && pwd -P)"
SH="$WS/.claude-workspace"
tmp="$(mktemp -d)"; export NIU_EVENTS_DB="$tmp/events.db"
FIX="$WS/HOBBY/.niu-test-fixture/voxel-mod"     # nested: HOBBY/<group>/<project>
cleanup() { rm -rf "$tmp" "$WS/HOBBY/.niu-test-fixture"; }
trap cleanup EXIT
pass=0 fail=0
ok()   { pass=$((pass+1)); }
bad()  { fail=$((fail+1)); echo "FAIL: $*"; }
has()  { grep -qF -- "$2" <<<"$1" && ok || bad "expected '$2'"; }
hasnt(){ grep -qF -- "$2" <<<"$1" && bad "did not expect '$2'" || ok; }

# Fixture: nested git project with 3 workflow agents of its own
mkdir -p "$FIX/.claude/agents" "$FIX/src"
git -C "$FIX" init -q
for a in asset-pipeline build-runner release-packager; do
  printf -- '---\nname: %s\ndescription: test\nmodel: sonnet\n---\nTest agent.\n' "$a" >"$FIX/.claude/agents/$a.md"
done
[[ -f "$WS/HOBBY/.claude/settings.domain.json" ]] || "$SH/bin/install" --no-user-settings --no-shell >/dev/null
"$SH/bin/claude-init" -q "$FIX" && ok || bad "claude-init on nested project"
[[ -L "$FIX/.claude/agents/security-reviewer.md" && -f "$FIX/.claude/agents/build-runner.md" && ! -L "$FIX/.claude/agents/build-runner.md" ]] \
  && ok || bad "reviewers linked next to project agents"
st="$(git -C "$FIX" status --porcelain --untracked-files=all -- .claude .mcp.json)"
grep -qE 'security-reviewer|test-reviewer|settings.local|skills/|mcp.json' <<<"$st" && bad "links visible to project git: $st" || ok
grep -q 'build-runner.md' <<<"$st" && ok || bad "project's own agents should stay visible to its git"

ev() { # event [agent_id agent_type] [tool] [tool_input-json] [cwd]
  local e="$1" aid="${2:-}" at="${3:-}" tool="${4:-}" ti="${5:-{\}}" cwd="${6:-$FIX/src}"
  jq -nc --arg e "$e" --arg s "${SID:-sess-1111}" --arg c "$cwd" --arg aid "$aid" --arg at "$at" --arg t "$tool" --argjson ti "$ti" \
    '{hook_event_name:$e,session_id:$s,cwd:$c,tool_name:$t,tool_input:$ti,tool_use_id:("tu-"+$t)}
     + (if $aid=="" then {} else {agent_id:$aid,agent_type:$at} end)' | "$SH/hooks/agent-events.py"
}

SID=sess-1111
ev SessionStart; ev UserPromptSubmit
ev PreToolUse "" "" Edit "{\"file_path\":\"$FIX/src/biome.py\"}"; ev PostToolUse "" "" Edit "{}"
ev SubagentStart a1 asset-pipeline
ev PreToolUse a1 asset-pipeline Bash '{"command":"blender -b --python export.py API_KEY=abc123def"}'
ev SubagentStart a2 security-reviewer
ev PreToolUse a2 security-reviewer Bash '{"command":"curl -H \"Authorization: Bearer sk-livesecret123456\" https://u:pw@x.io/h"}'

out="$("$SH/bin/agents-dash" --once)"
has "$out" "HOBBY"
has "$out" ".niu-test-fixture/voxel-mod"
has "$out" "● working"
has "$out" "asset-pipeline"
has "$out" "[project]"
has "$out" "[shared]"
has "$out" "● running"
has "$out" "blender -b --python export.py API_KEY=****"
hasnt "$out" "abc123def"
hasnt "$out" "sk-livesecret"
hasnt "$out" "u:pw@"
has "$out" "build-runner"
has "$out" "○ not yet run"

# Redaction keeps paths readable but masks opaque tokens
r="$(cd "$SH/lib" && python3 -c 'import sys,niu_events as n;print(n.redact(sys.argv[1]))' "/home/u/WORKSPACE/.claude-workspace/bin/agents-dash tok=1 x 9f8e7d6c5b4a39281706f5e4d3c2b1a0ffeeddcc")"
has "$r" ".claude-workspace/bin/agents-dash"
hasnt "$r" "9f8e7d6c5b4a"

# Subagent finishes; session stops without test-reviewer: an edit-only session is NOT flagged (only release sessions are)
ev SubagentStop a1 asset-pipeline; ev SubagentStop a2 security-reviewer; ev Stop
out="$("$SH/bin/agents-dash" --once)"
has "$out" "○ idle"
hasnt "$out" "without both reviewers"
hasnt "$out" "release without reviewers"
json="$("$SH/bin/agents-dash" --json)"
[[ "$(jq -r '.[] | select(.id=="sess-1111") | [.edited, .release, .flagged] | @csv' <<<"$json")" == "true,false,false" ]] && ok || bad "edit-only session is edited but not flagged"

# Same session then tags a release without test-reviewer having run -> flagged
SID=sess-1111
ev PreToolUse "" "" Bash '{"command":"git tag -a v1.2.3 -m \"release\""}'; ev Stop
out="$("$SH/bin/agents-dash" --once)"
has "$out" "release without both reviewers"
has "$out" "1 release without reviewers: HOBBY/.niu-test-fixture/voxel-mod"
json="$("$SH/bin/agents-dash" --json)"
[[ "$(jq -r '.[] | select(.id=="sess-1111") | [.release, .flagged] | @csv' <<<"$json")" == "true,true" ]] && ok || bad "release without reviewers is flagged"

# Second session edits and releases, but runs both reviewers -> a release session, not flagged
SID=sess-2222
ev SessionStart; ev UserPromptSubmit; ev PreToolUse "" "" Write '{"file_path":"x.py"}'
ev PreToolUse "" "" Bash '{"command":"gh release create v2.0.0 --notes x"}'
ev SubagentStart b1 security-reviewer; ev SubagentStart b2 test-reviewer
ev SubagentStop b1 security-reviewer; ev SubagentStop b2 test-reviewer; ev Stop
json="$("$SH/bin/agents-dash" --json)"
[[ "$(jq -r '.[] | select(.id=="sess-2222") | [.release, .flagged] | @csv' <<<"$json")" == "true,false" ]] && ok || bad "released and reviewed session not flagged"
[[ "$(jq -r '.[] | select(.id=="sess-1111") | .flagged' <<<"$json")" == "true" ]] && ok || bad "unreviewed release session stays flagged"

# Listing tags is not a release, and neither is a read-only gh release call: edit + git tag -l, no reviewers -> not flagged
SID=sess-2223
ev SessionStart; ev UserPromptSubmit; ev PreToolUse "" "" Edit '{"file_path":"y.py"}'
ev PreToolUse "" "" Bash '{"command":"git tag -l \"v*\""}'; ev PreToolUse "" "" Bash '{"command":"git tag --list"}'
ev PreToolUse "" "" Bash '{"command":"git tag"}'; ev PreToolUse "" "" Bash '{"command":"gh release list"}'; ev Stop
json="$("$SH/bin/agents-dash" --json)"
[[ "$(jq -r '.[] | select(.id=="sess-2223") | [.edited, .release, .flagged] | @csv' <<<"$json")" == "true,false,false" ]] && ok || bad "git tag -l / gh release list are not releases"

# The release-please command and the dual-review skill also count
SID=sess-2224
ev SessionStart; ev UserPromptSubmit; ev PreToolUse "" "" Edit '{"file_path":"z.py"}'; ev PreToolUse "" "" Skill '{"skill":"dual-review"}'; ev Stop
SID=sess-2225
ev SessionStart; ev UserPromptSubmit; ev PreToolUse "" "" Edit '{"file_path":"z.py"}'; ev PreToolUse "" "" Bash '{"command":"npx release-please release-pr --token=x"}'; ev Stop
json="$("$SH/bin/agents-dash" --json)"
[[ "$(jq -r '.[] | select(.id=="sess-2224" or .id=="sess-2225") | .flagged' <<<"$json" | tr '\n' ' ')" == "true true " ]] && ok || bad "dual-review skill / release-please are release signals"

# performs_release() table
r="$(cd "$SH/lib" && python3 - <<'PY'
import niu_state as n
yes = [("Bash", "gh release create v1 --notes x"), ("Bash", "cd x && git tag v1.0"), ("Bash", "git tag -a v1 -m msg"), ("Bash", "git -C /w tag -s v2"),
       ("Bash", "npx release-please release-pr"), ("Skill", "dual-review"), ("Skill", "workspace:dual-review")]
no = [("Bash", "git tag"), ("Bash", "git tag -l"), ("Bash", "git tag --list 'v*'"), ("Bash", "git tag -d v1"), ("Bash", "git tag -ln"), ("Bash", "gh release list"),
      ("Bash", "gh release view v1"), ("Bash", "git status && ls"), ("Bash", "echo release"), ("Bash", None), ("Skill", "develop"), ("Edit", "git tag v1")]
bad = [t for t in yes if not n.performs_release([{"tool": t[0], "summary": t[1]}])] + [t for t in no if n.performs_release([{"tool": t[0], "summary": t[1]}])]
print("ok" if not bad and not n.performs_release([]) else bad)
PY
)"
[[ "$r" == "ok" ]] && ok || bad "performs_release table: $r"

# Waiting for permission
SID=sess-3333; ev SessionStart; ev UserPromptSubmit
jq -nc --arg c "$FIX" '{hook_event_name:"Notification",session_id:"sess-3333",cwd:$c,notification_type:"permission_prompt",message:"needs permission"}' | "$SH/hooks/agent-events.py"
has "$("$SH/bin/agents-dash" --once)" "◐ waiting for you"

# Outside the workspace: nothing recorded
before="$(python3 -c "import sqlite3,sys;print(sqlite3.connect(sys.argv[1]).execute('select count(*) from events').fetchone()[0])" "$NIU_EVENTS_DB")"
SID=sess-out ev PreToolUse "" "" Bash '{"command":"ls"}' "/tmp"
after="$(python3 -c "import sqlite3,sys;print(sqlite3.connect(sys.argv[1]).execute('select count(*) from events').fetchone()[0])" "$NIU_EVENTS_DB")"
[[ "$before" == "$after" ]] && ok || bad "event outside workspace was recorded"

# Retention: old rows pruned on SessionStart
python3 -c "import sqlite3,sys,time;c=sqlite3.connect(sys.argv[1]);c.execute(\"insert into events(ts,event,session_id) values(?,'Stop','old')\",(time.time()-8*86400,));c.commit()" "$NIU_EVENTS_DB"
SID=sess-4444 ev SessionStart
old="$(python3 -c "import sqlite3,sys;print(sqlite3.connect(sys.argv[1]).execute(\"select count(*) from events where session_id='old'\").fetchone()[0])" "$NIU_EVENTS_DB")"
[[ "$old" == "0" ]] && ok || bad "8-day-old event not pruned"
[[ "$(stat -c %a "$NIU_EVENTS_DB")" == "600" ]] && ok || bad "db mode is not 600"

# Design doc draft snapshots: PostToolUse Write/Edit/MultiEdit of .claude-proposals/*.md only
nsnap() { python3 -c "import sqlite3,sys;print(sqlite3.connect(sys.argv[1]).execute('select count(*) from design_snapshots').fetchone()[0])" "$NIU_EVENTS_DB"; }
mkdir -p "$FIX/.claude-proposals" && printf '# Draft\n\nv1\n' >"$FIX/.claude-proposals/a.md"
SID=sess-5555
ev PostToolUse "" "" Bash '{"command":"cat .claude-proposals/a.md"}'
ev PostToolUse "" "" Read "{\"file_path\":\"$FIX/.claude-proposals/a.md\"}"
ev PreToolUse "" "" Write "{\"file_path\":\"$FIX/.claude-proposals/a.md\"}"
[[ "$(nsnap)" == "0" ]] && ok || bad "snapshot taken for Bash/Read/PreToolUse: $(nsnap)"
ev PostToolUse "" "" Write "{\"file_path\":\"$FIX/.claude-proposals/a.md\"}"
[[ "$(nsnap)" == "1" ]] && ok || bad "Write of a design doc should store 1 snapshot, got $(nsnap)"
ev PostToolUse "" "" Edit "{\"file_path\":\"$FIX/.claude-proposals/a.md\"}"
[[ "$(nsnap)" == "1" ]] && ok || bad "identical content stored twice"
printf '# Draft\n\nv2\n' >"$FIX/.claude-proposals/a.md"
ev PostToolUse a1 designer MultiEdit "{\"file_path\":\"$FIX/.claude-proposals/a.md\"}"
[[ "$(nsnap)" == "2" ]] && ok || bad "changed content should add a snapshot, got $(nsnap)"
row="$(python3 -c "import sqlite3,sys;print(sqlite3.connect(sys.argv[1]).execute('select rel,agent_type,tool,session_id from design_snapshots order by id desc limit 1').fetchone())" "$NIU_EVENTS_DB")"
has "$row" "HOBBY/.niu-test-fixture/voxel-mod/.claude-proposals/a.md"
has "$row" "designer"
has "$row" "MultiEdit"
has "$row" "sess-5555"
printf 'x\n' >"$FIX/.claude-proposals/notes.txt"; mkdir -p "$FIX/.claude-proposals/sub"; printf 'x\n' >"$FIX/.claude-proposals/sub/b.md"
ev PostToolUse "" "" Write "{\"file_path\":\"$FIX/.claude-proposals/notes.txt\"}"
ev PostToolUse "" "" Write "{\"file_path\":\"$FIX/.claude-proposals/sub/b.md\"}"
mkdir -p "$FIX/docs/design" "$FIX/.claude/proposals"; printf 'x\n' >"$FIX/docs/design/a.md"; printf 'x\n' >"$FIX/.claude/proposals/a.md"
ev PostToolUse "" "" Write "{\"file_path\":\"$FIX/docs/design/a.md\"}"
ev PostToolUse "" "" Write "{\"file_path\":\"$FIX/.claude/proposals/a.md\"}"
ev PostToolUse "" "" Write '{"file_path":"/etc/hostname"}'
ev PostToolUse "" "" Write '{"file_path":123}'
ev PostToolUse "" "" Write '{}'
[[ "$(nsnap)" == "2" ]] && ok || bad "non-design paths must not be snapshotted, got $(nsnap)"
NIU_DESIGN_SNAPSHOT_DAYS=0 ev PostToolUse "" "" Write "{\"file_path\":\"$FIX/.claude-proposals/a.md\"}"
printf '# Draft\n\nv3\n' >"$FIX/.claude-proposals/a.md"
NIU_DESIGN_SNAPSHOT_DAYS=0 ev PostToolUse "" "" Write "{\"file_path\":\"$FIX/.claude-proposals/a.md\"}"
[[ "$(nsnap)" == "2" ]] && ok || bad "NIU_DESIGN_SNAPSHOT_DAYS=0 should disable capture, got $(nsnap)"
# a broken snapshot never fails the hook, and the event itself is still recorded
mkfifo "$FIX/.claude-proposals/pipe.md"
jq -nc --arg c "$FIX/src" --arg f "$FIX/.claude-proposals/pipe.md" '{hook_event_name:"PostToolUse",session_id:"sess-5555",cwd:$c,tool_name:"Write",tool_input:{file_path:$f}}' | timeout 10 "$SH/hooks/agent-events.py" && ok || bad "FIFO design doc broke the hook"
[[ "$(nsnap)" == "2" ]] && ok || bad "FIFO was snapshotted"
# 100 non-design events do no snapshot work
t0=$(date +%s%N)
for _ in $(seq 100); do ev PostToolUse "" "" Edit "{\"file_path\":\"$FIX/src/x.py\"}"; done
[[ "$(nsnap)" == "2" ]] && ok || bad "non-design Edits snapshotted"
echo "  (100 non-design events: $(( ($(date +%s%N) - t0) / 1000000 )) ms)"

# Stop with background_tasks: counts per kind + subagent ids only, never command/description text
stopsum() { python3 -c "import sqlite3,sys;r=sqlite3.connect(sys.argv[1]).execute(\"select summary from events where session_id=? and event='Stop' order by id desc limit 1\",(sys.argv[2],)).fetchone();print(r[0] if r else 'NOROW')" "$NIU_EVENTS_DB" "$1"; }
rowall() { python3 -c "import sqlite3,sys;print(sqlite3.connect(sys.argv[1]).execute('select * from events where session_id=?',(sys.argv[2],)).fetchall())" "$NIU_EVENTS_DB" "$1"; }
stopbg() { jq -nc --arg c "$FIX/src" --arg s "$1" --argjson bt "$2" '{hook_event_name:"Stop",session_id:$s,cwd:$c,background_tasks:$bt}' | "$SH/hooks/agent-events.py"; }
stopbg sess-bg1 '[{"id":"b1","type":"shell","status":"running","command":"curl -H '"'"'Authorization: Bearer x'"'"'","description":"secret desc"},{"id":"a1","type":"subagent","status":"running","description":"secret agent work"}]' \
  && ok || bad "Stop with background_tasks exit code"
[[ "$(stopsum sess-bg1)" == '{"bg":{"shell":1,"agent":1,"ids":["a1"]}}' ]] && ok || bad "Stop bg summary: $(stopsum sess-bg1)"
row="$(rowall sess-bg1)"
hasnt "$row" "secret"; hasnt "$row" "curl"; hasnt "$row" "Bearer"
stopbg sess-bg2 '[]'
[[ "$(stopsum sess-bg2)" == '{"bg":{}}' ]] && ok || bad "Stop with empty background_tasks: $(stopsum sess-bg2)"
stopbg sess-bg3 '[{"type":"monitor"},{"type":"teammate"},{"type":"subagent","id":"bad id!"},{"type":5},"junk",null,{"type":"shell"}]'
[[ "$(stopsum sess-bg3)" == '{"bg":{"shell":1,"agent":1,"other":3}}' ]] && ok || bad "Stop bg kinds/bad ids: $(stopsum sess-bg3)"
for bt in '"oops"' '{"type":"shell"}' '42' 'null'; do
  stopbg sess-bg4 "$bt" && ok || bad "malformed background_tasks $bt exit code"
  [[ "$(stopsum sess-bg4)" == "" ]] && ok || bad "malformed background_tasks $bt recorded: $(stopsum sess-bg4)"
done
SID=sess-bg5 ev Stop
[[ "$(stopsum sess-bg5)" == "" ]] && ok || bad "Stop without background_tasks changed: $(stopsum sess-bg5)"
jq -nc --arg c "$FIX/src" '{hook_event_name:"SubagentStop",session_id:"sess-bg6",cwd:$c,agent_id:"a1",agent_type:"x",background_tasks:[{"type":"shell"}]}' | "$SH/hooks/agent-events.py"
[[ "$(python3 -c "import sqlite3,sys;print(sqlite3.connect(sys.argv[1]).execute(\"select summary from events where session_id='sess-bg6'\").fetchone()[0])" "$NIU_EVENTS_DB")" == "" ]] \
  && ok || bad "SubagentStop must not record bg"

# Malformed input never fails
echo 'not json' | "$SH/hooks/agent-events.py" && ok || bad "malformed input exit code"

echo "agent-events: $pass passed, $fail failed"
((fail == 0))

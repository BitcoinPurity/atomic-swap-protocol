#!/usr/bin/env bash
# Usage: ci-timeout.sh SECONDS COMMAND [ARGS...]
# Runs COMMAND with a time limit. On timeout it prints the process tree, asks
# every Node process in the tree for a diagnostic report, interrupts COMMAND so
# a Node test runner prints the files still running, then stops the tree and
# exits 124. Otherwise it exits with COMMAND's status.
set -u
limit=$1
shift
reports=$(mktemp -d "${TMPDIR:-/tmp}/ci-timeout-reports.XXXXXX")
export NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--report-on-signal --report-signal=SIGUSR2 --report-directory=$reports"

"$@" &
pid=$!

descendants() {
  local table queue next found=""
  table=$(ps -A -o pid=,ppid=)
  queue=$1
  while [ -n "$queue" ]; do
    next=""
    for parent in $queue; do
      for child in $(awk -v p="$parent" '$2 == p { print $1 }' <<<"$table"); do
        found="$found $child"
        next="$next $child"
      done
    done
    queue=$next
  done
  echo $found
}

stop() {
  for signal in TERM KILL; do
    for p in "$@"; do kill -"$signal" "$p" 2>/dev/null; done
    sleep 2
  done
}

deadline=$((SECONDS + limit))
while kill -0 "$pid" 2>/dev/null; do
  if [ "$SECONDS" -ge "$deadline" ]; then
    tree="$pid $(descendants "$pid")"
    echo "=== ci-timeout: '$*' timed out after $limit s"
    echo "=== process tree (pid ppid elapsed state cpu rss command)"
    ps -ww -o pid=,ppid=,etime=,stat=,%cpu=,rss=,args= -p "$(echo $tree | tr ' ' ',')"
    nodes=0
    for p in $tree; do
      command=$(ps -ww -o args= -p "$p" 2>/dev/null)
      if [ "$(basename -- "${command%% *}" 2>/dev/null)" = node ]; then
        kill -USR2 "$p" 2>/dev/null && nodes=$((nodes + 1))
      fi
    done
    for _ in $(seq 1 10); do
      [ "$(ls "$reports" | wc -l)" -ge "$nodes" ] && break
      sleep 1
    done
    echo "=== Node.js diagnostic reports: $(ls "$reports" | wc -l) of $nodes Node processes answered (busy or blocked processes cannot)"
    for report in "$reports"/*.json; do
      [ -e "$report" ] || continue
      env -u NODE_OPTIONS node -e '
        const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
        const handles = {};
        for (const h of r.libuv || []) if (h.is_active) handles[h.type] = (handles[h.type] || 0) + 1;
        console.log(`--- Node.js diagnostic report pid ${r.header.processId}: ${r.header.commandLine.join(" ")}`);
        console.log(`active handles: ${JSON.stringify(handles)}`);
        console.log(`javascript stack: ${r.javascriptStack.message}`);
        for (const frame of (r.javascriptStack.stack || []).slice(0, 15)) console.log(`  ${frame}`);
      ' "$report"
    done
    echo "=== interrupting '$*'"
    kill -INT "$pid" 2>/dev/null
    for _ in $(seq 1 60); do
      kill -0 "$pid" 2>/dev/null || break
      sleep 1
    done
    stop "$pid" $(descendants "$pid")
    stop $tree
    wait "$pid" 2>/dev/null
    rm -rf "$reports"
    exit 124
  fi
  sleep 1
done
wait "$pid"
status=$?
rm -rf "$reports"
exit "$status"

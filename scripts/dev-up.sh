#!/usr/bin/env bash
# 本地起服务（API :8788 + Web :5174），脱离父进程存活
# 用法：bash scripts/dev-up.sh
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$ROOT/logs"

kill_port() {
  local port="$1"
  local pids
  pids=$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null)
  if [ -n "$pids" ]; then
    echo "kill :$port → $pids"
    kill $pids 2>/dev/null
    sleep 1
    pids=$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null)
    [ -n "$pids" ] && kill -9 $pids 2>/dev/null
  fi
}

kill_port 8788
kill_port 5174

# 选一个支持 --env-file-if-exists 的 node（系统 node 可能是旧版）
NODE_BIN=""
for cand in $(ls -d "$HOME"/.hermes/tools/node-*/bin/node 2>/dev/null | tail -3) \
            /opt/homebrew/bin/node /usr/local/bin/node "$(command -v node 2>/dev/null)"; do
  [ -x "$cand" ] || continue
  if "$cand" --env-file-if-exists=/dev/null -e '0' >/dev/null 2>&1; then NODE_BIN="$cand"; break; fi
done
if [ -z "$NODE_BIN" ]; then echo "找不到支持 --env-file-if-exists 的 node"; exit 1; fi
echo "node: $NODE_BIN ($("$NODE_BIN" -v))"

cd "$ROOT/apps/api" || exit 1
nohup "$NODE_BIN" --env-file-if-exists=../../.env src/server.ts >> "$ROOT/logs/api.log" 2>&1 &
disown

cd "$ROOT/apps/web" || exit 1
nohup ./node_modules/.bin/vite >> "$ROOT/logs/web.log" 2>&1 &
disown

sleep 6
curl -s -m 5 --noproxy '*' -o /dev/null -w "api:%{http_code} " http://localhost:8788/healthz
curl -s -m 5 --noproxy '*' -o /dev/null -w "web:%{http_code}\n" http://localhost:5174/
echo "日志：$ROOT/logs/api.log  $ROOT/logs/web.log"

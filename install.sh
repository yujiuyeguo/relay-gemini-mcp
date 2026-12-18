#!/usr/bin/env bash
set -eu
umask 077

DRY_RUN=0
usage() {
  cat <<'EOF'
用法: ./install.sh [--dry-run]

用户级 systemd 安装 Relay for Gemini · MCP。
  --dry-run   仅显示将执行的操作，不修改系统
  -h, --help  显示帮助
EOF
}

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "错误：未知参数：$arg" >&2; usage >&2; exit 2 ;;
  esac
done

: "${HOME:?HOME 未设置}"
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
SRC_COMPANION="$SCRIPT_DIR/companion"
APP_DIR="$HOME/.local/share/relay-gemini"
COMPANION_DIR="$APP_DIR/companion"
DATA_ROOT="$HOME/Relay-Gemini"
OUTPUT_DIR="$DATA_ROOT/output"
PAIR_FILE="$DATA_ROOT/pair.json"
UNIT_DIR="$HOME/.config/systemd/user"
UNIT_FILE="$UNIT_DIR/relay-gemini.service"
OLD_UNIT="gemini-mcp-bridge.service"

if [ ! -d "$SRC_COMPANION" ]; then
  echo "错误：未找到 companion 目录：$SRC_COMPANION" >&2
  exit 1
fi
for required in package.json package-lock.json; do
  if [ ! -f "$SRC_COMPANION/$required" ]; then
    echo "错误：缺少 $SRC_COMPANION/$required" >&2
    exit 1
  fi
done

if ! command -v systemctl >/dev/null 2>&1; then
  echo "错误：需要 systemctl（用户级 systemd）" >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "错误：需要 Node.js 24+（未找到 node）" >&2
  exit 1
fi
NODE_BIN="$(readlink -f -- "$(command -v node)")"
case "$NODE_BIN" in
  /*) ;;
  *) echo "错误：无法解析 node 的绝对路径" >&2; exit 1 ;;
esac
NODE_VERSION="$("$NODE_BIN" -v 2>/dev/null || true)"
NODE_MAJOR="${NODE_VERSION#v}"
NODE_MAJOR="${NODE_MAJOR%%.*}"
case "$NODE_MAJOR" in
  ''|*[!0-9]*) echo "错误：无法识别 Node.js 版本：$NODE_VERSION" >&2; exit 1 ;;
esac
if [ "$NODE_MAJOR" -lt 24 ]; then
  echo "错误：需要 Node.js 24+，当前为 $NODE_VERSION" >&2
  exit 1
fi

if ! command -v npm >/dev/null 2>&1; then
  echo "错误：需要 npm（未找到 npm）" >&2
  exit 1
fi
NPM_BIN="$(readlink -f -- "$(command -v npm)")"
if ! "$NPM_BIN" --version >/dev/null 2>&1; then
  echo "错误：npm 不可用：$NPM_BIN" >&2
  exit 1
fi

for item in "$APP_DIR" "$COMPANION_DIR" "$DATA_ROOT" "$PAIR_FILE" "$OUTPUT_DIR" "$UNIT_FILE"; do
  if [ -L "$item" ]; then echo "Refusing symlink: $item" >&2; exit 1; fi
done
if [ -e "$COMPANION_DIR" ] && [ ! -f "$APP_DIR/.relay-installed" ]; then
  echo "Existing installation directory is unmanaged. Choose a clean location." >&2; exit 1
fi
old_state="$(systemctl --user is-active "$OLD_UNIT" 2>/dev/null || true)"
case "$old_state" in
  active|activating|reloading)
    echo "错误：检测到旧服务 $OLD_UNIT 正在运行（状态：$old_state），安装已停止。" >&2
    echo "请先手动停用旧服务，例如：" >&2
    echo "  systemctl --user disable --now $OLD_UNIT" >&2
    echo "确认不再需要后再重新运行本脚本；本脚本不会修改旧服务。" >&2
    exit 1
    ;;
esac

run_cmd() {
  if [ "$DRY_RUN" -eq 1 ]; then
    printf '[dry-run]'
    printf ' %q' "$@"
    printf '\n'
  else
    "$@"
  fi
}

echo "Relay for Gemini · MCP 安装"
echo "  程序目录: $APP_DIR"
echo "  数据目录: $DATA_ROOT"
echo "  Node:     $NODE_BIN ($NODE_VERSION)"

# 1. 准备数据目录、output 子目录与配对文件（已有配对文件保持不变）
if [ -e "$PAIR_FILE" ]; then
  echo "保留现有配对文件：$PAIR_FILE"
else
  if [ "$DRY_RUN" -eq 1 ]; then
    echo "[dry-run] 创建 $DATA_ROOT 与 $OUTPUT_DIR（目录权限 700）"
    echo "[dry-run] 首次生成 $PAIR_FILE（模式 600，JSON secret 为 64 位小写十六进制，不显示内容）"
  else
    (umask 077; mkdir -p -- "$DATA_ROOT" "$OUTPUT_DIR")
    chmod 700 -- "$DATA_ROOT"
    secret="$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"
    case "$secret" in
      ''|*[!0-9a-f]*) echo "错误：生成随机密钥失败" >&2; exit 1 ;;
    esac
    if [ "${#secret}" -ne 64 ]; then
      echo "错误：生成的随机密钥长度异常" >&2
      exit 1
    fi
    tmp_pair="$DATA_ROOT/.pair.json.tmp.$$"
    (umask 077; printf '{"secret":"%s"}\n' "$secret" > "$tmp_pair")
    chmod 600 -- "$tmp_pair"
    mv -f -- "$tmp_pair" "$PAIR_FILE"
    unset secret
    echo "已生成配对文件：$PAIR_FILE"
  fi
fi
if [ -d "$OUTPUT_DIR" ]; then
  :
elif [ "$DRY_RUN" -eq 1 ]; then
  echo "[dry-run] 创建 $OUTPUT_DIR（目录权限 700）"
else
  (umask 077; mkdir -p -- "$OUTPUT_DIR")
fi

# 2. 复制 companion 下的 *.mjs、*.py 与两个包文件（不含 node_modules）
if [ "$DRY_RUN" -eq 1 ]; then
  echo "[dry-run] 停止现有 relay-gemini.service（如正在运行）"
  echo "[dry-run] 准备 $COMPANION_DIR"
  shopt -s nullglob
  for src in "$SRC_COMPANION"/*.mjs "$SRC_COMPANION"/*.py "$SRC_COMPANION/package.json" "$SRC_COMPANION/package-lock.json"; do
    echo "[dry-run] 复制 $(basename -- "$src") -> $COMPANION_DIR/"
  done
  shopt -u nullglob
  echo "[dry-run] 在 $COMPANION_DIR 运行：$NPM_BIN ci --omit=dev --ignore-scripts"
else
  mkdir -p "$APP_DIR"
  stage="$(mktemp -d "$APP_DIR/staging.XXXXXX")"
  trap 'rm -rf -- "$stage"' EXIT
  shopt -s nullglob
  for src in "$SRC_COMPANION"/*.mjs "$SRC_COMPANION"/*.py "$SRC_COMPANION/package.json" "$SRC_COMPANION/package-lock.json"; do
    install -m 0644 -- "$src" "$stage/$(basename -- "$src")"
  done
  shopt -u nullglob
  if ! (cd -- "$stage" && "$NPM_BIN" ci --omit=dev --ignore-scripts); then
    echo "错误：npm ci 失败（目录：$COMPANION_DIR）" >&2
    exit 1
  fi
  if systemctl --user is-active --quiet relay-gemini.service 2>/dev/null; then
    systemctl --user stop relay-gemini.service
  fi
  touch "$APP_DIR/.relay-installed"
  rm -rf -- "$COMPANION_DIR"
  mv -- "$stage" "$COMPANION_DIR"
fi

# 3. 写入用户级 systemd 服务
render_unit() {
  cat <<EOF
[Unit]
Description=Relay for Gemini · MCP Bridge
After=network.target

[Service]
Type=simple
WorkingDirectory=$APP_DIR
Environment="HOME=$HOME"
Environment="GEMINI_MCP_PROJECT_ROOT=$DATA_ROOT"
Environment="XDG_RUNTIME_DIR=/run/user/$(id -u)"
ExecStart="$NODE_BIN" "$COMPANION_DIR/bridge.mjs"
UMask=0077
Restart=on-failure
RestartSec=2

[Install]
WantedBy=default.target
EOF
}

if [ "$DRY_RUN" -eq 1 ]; then
  echo "[dry-run] 写入服务文件 $UNIT_FILE："
  render_unit | sed 's/^/    /'
else
  mkdir -p -- "$UNIT_DIR"
  render_unit > "$UNIT_FILE"
  chmod 0644 -- "$UNIT_FILE"
fi

# 4. 启用、启动并验活
if [ "$DRY_RUN" -eq 1 ]; then
  echo "[dry-run] systemctl --user daemon-reload"
  echo "[dry-run] systemctl --user enable --now relay-gemini.service"
  echo "[dry-run] 检查 relay-gemini.service 状态为 active"
else
  if ! systemctl --user daemon-reload; then
    echo "错误：systemctl --user daemon-reload 失败" >&2
    exit 1
  fi
  if ! systemctl --user enable --now relay-gemini.service; then
    echo "错误：启用或启动 relay-gemini.service 失败" >&2
    exit 1
  fi
  active=0
  attempt=0
  while [ "$attempt" -lt 5 ]; do
    state="$(systemctl --user is-active relay-gemini.service 2>/dev/null || true)"
    if [ "$state" = "active" ]; then
      active=1
      break
    fi
    attempt=$((attempt + 1))
    if [ "$attempt" -lt 5 ]; then
      sleep 1
    fi
  done
  if [ "$active" -ne 1 ]; then
    echo "错误：relay-gemini.service 未处于 active 状态，请检查：" >&2
    echo "  systemctl --user status relay-gemini.service" >&2
    echo "  journalctl --user -u relay-gemini.service" >&2
    systemctl --user status --no-pager relay-gemini.service >&2 || true
    exit 1
  fi
  echo "relay-gemini.service 已启用并处于 active 状态。"
fi

# 5. 输出 MCP 配置示例
cat <<EOF

server.mjs MCP 配置示例：
{
  "mcpServers": {
    "relay-gemini": {
      "command": "$NODE_BIN",
      "args": ["$COMPANION_DIR/server.mjs"],
      "env": {
        "GEMINI_MCP_PROJECT_ROOT": "$DATA_ROOT"
      }
    }
  }
}

项目目录：$DATA_ROOT
输出目录：$OUTPUT_DIR
EOF

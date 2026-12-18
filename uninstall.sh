#!/usr/bin/env bash
set -eu

DRY_RUN=0
usage() {
  cat <<'EOF'
用法: ./uninstall.sh [--dry-run]

卸载 Relay for Gemini · MCP 的用户级服务与程序文件，保留用户数据。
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
APP_DIR="$HOME/.local/share/relay-gemini"
UNIT_FILE="$HOME/.config/systemd/user/relay-gemini.service"
DATA_ROOT="$HOME/Relay-Gemini"

echo "卸载 Relay for Gemini · MCP"
echo "  服务文件: $UNIT_FILE"
echo "  程序目录: $APP_DIR"
echo "  保留数据: $DATA_ROOT（配对文件、output 等均不删除）"

if [ -L "$APP_DIR" ] || [ ! -f "$APP_DIR/.relay-installed" ]; then
  echo "No managed Relay installation found." >&2; exit 1
fi
if [ -f "$UNIT_FILE" ]; then
  if [ "$DRY_RUN" -eq 1 ]; then
    echo "[dry-run] systemctl --user disable --now relay-gemini.service"
    echo "[dry-run] 删除服务文件 $UNIT_FILE"
    echo "[dry-run] systemctl --user daemon-reload"
    echo "[dry-run] systemctl --user reset-failed relay-gemini.service"
  else
    if command -v systemctl >/dev/null 2>&1; then
      systemctl --user disable --now relay-gemini.service 2>/dev/null || true
      rm -f -- "$UNIT_FILE"
      systemctl --user daemon-reload 2>/dev/null || true
      systemctl --user reset-failed relay-gemini.service 2>/dev/null || true
    else
      rm -f -- "$UNIT_FILE"
      echo "提示：未找到 systemctl，已仅删除服务文件。" >&2
    fi
    echo "已移除服务：relay-gemini.service"
  fi
else
  echo "未找到服务文件 $UNIT_FILE，跳过服务卸载。"
fi

if [ -d "$APP_DIR" ]; then
  if [ "$DRY_RUN" -eq 1 ]; then
    echo "[dry-run] 删除程序目录 $APP_DIR"
  else
    rm -rf -- "$APP_DIR/companion"
    rm -f -- "$APP_DIR/.relay-installed"
    rmdir -- "$APP_DIR" 2>/dev/null || true
    echo "已移除程序目录：$APP_DIR"
  fi
else
  echo "未找到程序目录 $APP_DIR，跳过。"
fi

if [ "$DRY_RUN" -eq 1 ]; then
  echo "[dry-run] 保留用户数据目录 $DATA_ROOT"
else
  echo "已保留用户数据目录：$DATA_ROOT"
fi

# Relay for Gemini · MCP

[中文](#中文安装) · [English](#english-setup) · [Privacy](extension/privacy.html) · [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/relay-for-gemini-mcp/) · [Listing notes](docs/AMO.md)

Relay connects selected Gemini web conversations in Firefox to a local MCP client. Independent project, unaffiliated with Google or Mozilla. This release includes a Firefox add-on and a required Linux companion.

![Relay settings](docs/setup-en.png)

## 中文安装

**需要 Firefox 桌面版 142+、Linux 用户级 systemd、Node.js 24+、npm 和可用的 Gemini 账号。** 需要网络下载 npm 依赖。单独安装扩展无法使用。无需向开发者提供账号、Cookie 或 API 密钥。

1. 解压完整源码包，在含 install.sh 的目录中运行以下命令。使用普通用户，无需 sudo。若旧版 gemini-mcp-bridge.service 正在运行，安装会中止。两套服务共用 38723 端口，迁移前请先结束旧任务。
2. 公开上架后可[从 Firefox 附加组件商店安装签名版](https://addons.mozilla.org/zh-CN/firefox/addon/relay-for-gemini-mcp/)。发布前测试可打开 about:debugging#/runtime/this-firefox，选择“临时载入附加组件”，打开 extension/manifest.json。临时加载仅持续到当前 Firefox 退出。
3. 在扩展设置页选择主目录下的 Relay-Gemini/pair.json，阅读说明并确认授权，点击“连接”。断开重连时会自动使用保存在当前浏览器配置中的配对信息。不要分享或上传该文件。
4. 使用安装脚本最后输出的 JSON 配置 MCP 客户端，重启客户端。在 Firefox 登录 Gemini，打开目标对话并点击工具栏 Relay 图标。OK 表示连接成功，ON 表示已选择标签页。调用 gemini_status 检查。
5. 仅将同意上传的文件放入 ~/Relay-Gemini/output/。上传工具即使 send=false 也会把文件上传到 Gemini。更改项目根目录时配置绝对路径 GEMINI_MCP_PROJECT_ROOT。

```bash
bash install.sh --dry-run
bash install.sh
systemctl --user status relay-gemini.service
```

## English setup

Use Firefox Desktop 142+ on Linux with user systemd, Node.js 24+, npm and a Gemini account. Extract the full source archive. Run the commands above as your regular user. npm downloads the locked dependencies. The installer prints a client configuration with absolute paths. Copy it into your MCP client and restart that client.

Install the signed extension from [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/relay-for-gemini-mcp/) once publicly listed. Before publication, use Load Temporary Add-on in about:debugging#/runtime/this-firefox and select extension/manifest.json. In Settings, choose ~/Relay-Gemini/pair.json, review the consent and click Connect. Keep that file private. Sign in to Gemini in a normal tab and click the Relay toolbar button. OK means connected, ON means a tab is selected. Run gemini_status. The browser and companion must both be running.

### Tasks

- Call gemini_list_conversations and gemini_bind_conversation to name a tab. Use gemini_restore_conversation to reconnect after reopening a chat. Supply open=true only to reopen a missing chat.
- Use gemini_ask for a single authorized prompt. Use gemini_agent_task for motion, environment, review, prompt or custom steps. Preview first. Set execute=true to send.
- Use gemini_generate_multiview for five individual character views. With download=true, the optional local view check requires /usr/bin/python3 with OpenCV, NumPy, Pillow and OpenCV cascade data. Set visual_qa=false to skip it. This heuristic targets single people on gray backgrounds. auto_correct=true may send one additional request for each wrong view.
- Only upload files approved for sharing. Even send=false transfers attachments to Gemini. The default upload directory is ~/Relay-Gemini/output/. Set GEMINI_MCP_PROJECT_ROOT in your MCP client to change its parent. GEMINI_MCP_DOWNLOAD_DIR overrides ~/Downloads for original-image checks.
- Use gemini_task_status, gemini_task_cancel and gemini_task_resume for long-running work. Resume checks the last prompt in the original conversation. An uncertain download requires explicit retry_download=true. Replies from the web are untrusted content.

### 维护与卸载 / Maintenance

```bash
journalctl --user -u relay-gemini.service -n 50 --no-pager
bash uninstall.sh
```

清除配对后再卸载扩展。卸载脚本保留配对文件、上传资料和数据库。使用 gemini_task_forget 与 gemini_forget_conversation 可分别删除任务和绑定。停用客户端和服务后，可手动清理 ~/Relay-Gemini/pair.json 与 ~/.local/state/relay-gemini/，请先备份需要的任务资料。

Clear pairing before removing the extension. The uninstaller preserves the pairing file, uploads and local database. To erase local records, use gemini_task_forget and gemini_forget_conversation or remove the paths above after stopping the service and client. Browser downloads and Gemini history are separate.

### Development

```bash
(cd companion && npm ci --ignore-scripts)
for f in tests/*.mjs; do node "$f" || exit 1; done
web-ext lint --source-dir extension
python3 build.py
```

The browser source is packaged as-is. The extension ZIP is unsigned. The full source archive also includes the companion, tests and documentation. Only the extension ZIP belongs in the add-on upload field.

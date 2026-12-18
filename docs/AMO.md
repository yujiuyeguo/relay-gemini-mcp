# Relay for Gemini · MCP

## 中文商店介绍
Relay for Gemini · MCP 让本地 MCP 工具读取 Firefox 142+ 中的 Gemini 对话。依赖 Linux systemd、Node 24、npm、install.sh，通过本机 ~/Relay-Gemini/pair.json 完成用户配对。经授权可读取对话、发送提示与上传资料。隐私政策见 privacy.html。非官方项目。

## English Store Listing
Relay for Gemini · MCP lets local MCP tools read Gemini chats in Firefox 142+. Requires Linux systemd, Node 24, npm, install.sh, and user pairing via local ~/Relay-Gemini/pair.json. With authorization it reads chats, sends prompts and uploads files. Privacy policy: privacy.html. Unofficial project.

## Reviewer notes

The extension ZIP contains the original readable source, without a compilation step. The separate Linux companion is included in the full source distribution. No account or key is provided. Please use your own Gemini test account and a fresh Linux user with Firefox 142+, Node 24, npm and user systemd.

1. Follow README.md to install the companion, then install the add-on. Its settings open on installation. Select ~/Relay-Gemini/pair.json, review the disclosure, grant access and connect. Before consent, there is no bridge connection. The key is created on the reviewer's own machine.
2. The companion listens on loopback only. Storage retains the pairing key. The Gemini host permission allows page interaction and file transfer via a content script injected on demand. No remote code is executed.
3. Open a non-private tab at https://gemini.google.com/app and click Relay. The badge changes from OK to ON. With the supplied MCP configuration, call gemini_status and explicitly send a harmless test prompt with gemini_ask. Use gemini_read to inspect the latest answer. Avoid uploading sensitive files.
4. Clear pairing in Settings. Confirm the connection closes. The extension includes privacy.html in Chinese and English. Removing the extension does not remove local companion records.

## 发布前核对

在上架页面提供真实的配套程序下载网址、隐私说明网址和支持渠道。仅上传扩展 ZIP。请将完整源码包作为配套程序与审核材料提供。扩展使用独立 ID，首次提交选择公开分发。不要附上个人配对文件或数据库。

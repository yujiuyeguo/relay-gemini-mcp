'use strict'

const HEX64 = /^[0-9a-fA-F]{64}$/
const MAX_FILE_CHARS = 8192

const TEXT = {
  zh: {
    pageTitle: 'Relay for Gemini · MCP 设置',
    brandTitle: 'Relay for Gemini · MCP',
    brandSubtitle: '本机配对与授权设置',
    languageLabel: '切换语言',
    statusTitle: '连接状态',
    statusHint: '每 2 秒自动检查一次',
    statusConnectedLabel: '本机 MCP',
    statusSelectedLabel: 'Gemini 标签页',
    statusPairedLabel: '本机配对',
    statusConnectedOn: '已连接',
    statusConnectedOff: '未连接',
    statusSelectedOn: '已选定',
    statusSelectedOff: '未选定',
    statusPairedOn: '已配对',
    statusPairedOff: '未配对',
    stepsTitle: '连接步骤',
    step1Title: '选择本机配对文件',
    step1Desc: '运行 Linux 配套安装脚本后，选择主目录 Relay-Gemini 文件夹里的 pair.json。文件仅在本地读取，不会执行，也不会显示密钥。',
    chooseFile: '选择文件',
    noFile: '尚未选择文件',
    fileHint: '支持旧版 pair.js（兼容换行）与 JSON 格式',
    step2Title: '阅读授权说明并确认',
    step2Desc: '连接后，本机 MCP 服务可以：',
    permRead: '读取你选定的 Gemini 会话内容',
    permSend: '以你的名义代发提示词',
    permUpload: '将你授权的本地文件上传到 Gemini',
    modelWarning: '你的 MCP 客户端可能会将读取到的内容发送给其模型提供商。请只连接你信任的本机电脑，并仅上传你同意共享的文件。',
    consentLabel: '我已阅读并授权：允许本机 MCP 读取会话、代发提示词，并上传我授权的文件到 Gemini；我理解客户端可能将内容发送给模型提供商。',
    step3Title: '连接并开始使用',
    step3Desc: '勾选上方授权并点击“连接”后，配对密钥才会写入扩展的本地存储。点击工具栏图标可选定 Gemini 标签页。',
    connectButton: '连接',
    clearTitle: '清除配对',
    clearDesc: '从当前浏览器中移除已保存的本机配对密钥，并断开连接。',
    clearButton: '清除配对',
    privacyLink: '隐私说明',
    footerNote: '配对信息保存在本机。本页面不加载远程资源。',
    fileReady: '已读取配对文件，请勾选上方授权并点击“连接”。',
    fileInvalid: '文件格式无效。请选择 Relay-Gemini 文件夹中的 pair.json。',
    fileTooLarge: '文件过大，不是有效的配对文件。',
    fileReadError: '无法读取文件，请重试。',
    connectNeedAuth: '请先勾选授权说明。',
    connectNeedFile: '请先选择有效的配对文件。',
    connectSuccess: '已保存配对。扩展将自动尝试连接本机 MCP。',
    connectFailed: '保存失败，请重试。',
    clearSuccess: '已清除本机配对。',
    clearFailed: '清除失败，请重试。'
  },
  en: {
    pageTitle: 'Relay for Gemini · MCP Settings',
    brandTitle: 'Relay for Gemini · MCP',
    brandSubtitle: 'Local pairing & authorization',
    languageLabel: 'Switch language',
    statusTitle: 'Connection status',
    statusHint: 'Checked automatically every 2 seconds',
    statusConnectedLabel: 'Local MCP',
    statusSelectedLabel: 'Gemini tab',
    statusPairedLabel: 'Local pairing',
    statusConnectedOn: 'Connected',
    statusConnectedOff: 'Disconnected',
    statusSelectedOn: 'Selected',
    statusSelectedOff: 'Not selected',
    statusPairedOn: 'Paired',
    statusPairedOff: 'Not paired',
    stepsTitle: 'Connection steps',
    step1Title: 'Choose a local pairing file',
    step1Desc: 'Run the Linux companion installer, then select pair.json in the Relay-Gemini folder in your home directory. The file is read locally only; it is never executed and the key is never displayed.',
    chooseFile: 'Choose file',
    noFile: 'No file selected',
    fileHint: 'Supports legacy pair.js (newline compatible) and JSON format',
    step2Title: 'Read and confirm authorization',
    step2Desc: 'Once connected, the local MCP service can:',
    permRead: 'Read the Gemini conversation you select',
    permSend: 'Send prompts on your behalf',
    permUpload: 'Upload local files you authorize to Gemini',
    modelWarning: 'Your MCP client may send retrieved content to its model provider. Only connect to a local machine you trust, and upload only files you agree to share.',
    consentLabel: 'I have read and authorize: the local MCP may read conversations, send prompts on my behalf, and upload files I authorize to Gemini; I understand the client may send content to its model provider.',
    step3Title: 'Connect and get started',
    step3Desc: 'The pairing key is written to the extension\'s local storage only after you check the authorization above and click Connect. Click the toolbar icon to select a Gemini tab.',
    connectButton: 'Connect',
    clearTitle: 'Clear pairing',
    clearDesc: 'Remove the saved local pairing key from this browser and disconnect.',
    clearButton: 'Clear pairing',
    privacyLink: 'Privacy',
    footerNote: 'Pairing data stays on this computer. This page loads no remote resources.',
    fileReady: 'Pairing file read. Check the authorization above and click Connect.',
    fileInvalid: 'Invalid file format. Choose Relay-Gemini/pair.json.',
    fileTooLarge: 'The file is too large to be a valid pairing file.',
    fileReadError: 'Could not read the file. Please try again.',
    connectNeedAuth: 'Please check the authorization box first.',
    connectNeedFile: 'Please choose a valid pairing file first.',
    connectSuccess: 'Pairing saved. The extension will try to connect to the local MCP automatically.',
    connectFailed: 'Could not save pairing. Please try again.',
    clearSuccess: 'Local pairing cleared.',
    clearFailed: 'Could not clear pairing. Please try again.'
  }
}

const fileInput = document.getElementById('file')
const fileNameEl = document.getElementById('fileName')
const consentInput = document.getElementById('consent')
const connectButton = document.getElementById('connect')
const clearButton = document.getElementById('clear')
const feedbackEl = document.getElementById('feedback')
const langButtons = Array.from(document.querySelectorAll('.lang-btn'))
const statusItems = {
  connected: {
    item: document.getElementById('statusConnectedItem'),
    value: document.getElementById('statusConnectedValue'),
    on: 'statusConnectedOn',
    off: 'statusConnectedOff'
  },
  selected: {
    item: document.getElementById('statusSelectedItem'),
    value: document.getElementById('statusSelectedValue'),
    on: 'statusSelectedOn',
    off: 'statusSelectedOff'
  },
  paired: {
    item: document.getElementById('statusPairedItem'),
    value: document.getElementById('statusPairedValue'),
    on: 'statusPairedOn',
    off: 'statusPairedOff'
  }
}

let language = detectLanguage()
let pendingSecret = null
let fileNameText = ''
let feedbackState = null
let relayState = { connected: false, selected: false, paired: false }
let busy = false
let pollToken = 0
let fileReadToken = 0

function translate(key) {
  const table = TEXT[language] || TEXT.zh
  return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : key
}

function detectLanguage() {
  let locale = ''
  try {
    if (typeof browser !== 'undefined' && browser.i18n && typeof browser.i18n.getUILanguage === 'function') {
      locale = browser.i18n.getUILanguage() || ''
    }
  } catch (_) {}
  if (!locale && typeof navigator !== 'undefined') {
    locale = navigator.language || (navigator.languages && navigator.languages[0]) || ''
  }
  return /^zh(?:-|_|$)/i.test(locale) ? 'zh' : 'en'
}

function applyLanguage() {
  document.documentElement.lang = language === 'zh' ? 'zh-CN' : 'en'
  document.title = translate('pageTitle')
  document.querySelectorAll('[data-i18n]').forEach(element => {
    element.textContent = translate(element.getAttribute('data-i18n'))
  })
  document.querySelectorAll('[data-i18n-aria]').forEach(element => {
    element.setAttribute('aria-label', translate(element.getAttribute('data-i18n-aria')))
  })
  langButtons.forEach(button => {
    button.setAttribute('aria-pressed', String(button.getAttribute('data-lang') === language))
  })
  renderFileName()
  renderFeedback()
  renderStatus()
}

function renderFileName() {
  fileNameEl.textContent = fileNameText || translate('noFile')
  fileNameEl.classList.toggle('has-file', Boolean(fileNameText))
}

function setFeedback(key, kind) {
  feedbackState = key ? { key, kind: kind || 'info' } : null
  renderFeedback()
}

function renderFeedback() {
  if (!feedbackState) {
    feedbackEl.textContent = ''
    feedbackEl.className = 'status-message'
    return
  }
  feedbackEl.textContent = translate(feedbackState.key)
  feedbackEl.className = 'status-message is-' + feedbackState.kind
}

function parsePairText(raw) {
  if (typeof raw !== 'string') return null
  const text = raw.replace(/^\uFEFF/, '').trim()
  if (!text || text.length > MAX_FILE_CHARS) return null
  try {
    const parsed = JSON.parse(text)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) &&
        typeof parsed.secret === 'string' && HEX64.test(parsed.secret)) {
      return parsed.secret
    }
  } catch (_) {}
  const legacy = /^\s*(?:(?:\/\/[^\r\n]*(?:\r?\n|$)|\/\*[\s\S]*?\*\/)\s*)*const\s+secret\s*=\s*(['"])([0-9a-fA-F]{64})\1\s*;?\s*$/.exec(text)
  return legacy ? legacy[2] : null
}

function readFileText(file) {
  if (typeof file.text === 'function') return file.text()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
    reader.onerror = () => reject(reader.error || new Error('read failed'))
    reader.readAsText(file)
  })
}

function updateControls() {
  connectButton.disabled = busy || !pendingSecret || !consentInput.checked
  clearButton.disabled = busy
}

function renderStatus() {
  Object.keys(statusItems).forEach(name => {
    const entry = statusItems[name]
    const on = relayState[name] === true
    entry.item.classList.toggle('is-on', on)
    entry.item.classList.toggle('is-off', !on)
    entry.value.textContent = translate(on ? entry.on : entry.off)
  })
}

async function refreshRelayStatus() {
  const token = ++pollToken
  let next = null
  try {
    const response = await browser.runtime.sendMessage({ type: 'relay-status' })
    if (response && typeof response === 'object') {
      next = {
        connected: response.connected === true,
        selected: response.selected === true,
        paired: response.paired === true
      }
    }
  } catch (_) {}
  if (!next) {
    try {
      const stored = await browser.storage.local.get('secret')
      next = {
        connected: relayState.connected,
        selected: relayState.selected,
        paired: Boolean(stored && stored.secret)
      }
    } catch (_) {
      next = {
        connected: relayState.connected,
        selected: relayState.selected,
        paired: relayState.paired
      }
    }
  }
  if (token !== pollToken) return
  relayState = next
  renderStatus()
}

langButtons.forEach(button => {
  button.addEventListener('click', () => {
    const next = button.getAttribute('data-lang') === 'en' ? 'en' : 'zh'
    if (next === language) return
    language = next
    applyLanguage()
  })
})

consentInput.addEventListener('change', updateControls)

fileInput.addEventListener('change', async () => {
  const token = ++fileReadToken
  const file = fileInput.files && fileInput.files[0]
  pendingSecret = null
  setFeedback(null)
  if (!file) {
    fileNameText = ''
    renderFileName()
    updateControls()
    return
  }
  fileNameText = typeof file.name === 'string' ? file.name : ''
  renderFileName()
  updateControls()

  let text
  try {
    text = await readFileText(file)
  } catch (_) {
    if (token !== fileReadToken) return
    setFeedback('fileReadError', 'error')
    updateControls()
    return
  }
  if (token !== fileReadToken) return
  if (typeof text !== 'string' || text.length > MAX_FILE_CHARS) {
    setFeedback('fileTooLarge', 'error')
    updateControls()
    return
  }
  const secret = parsePairText(text)
  if (!secret) {
    setFeedback('fileInvalid', 'error')
    updateControls()
    return
  }
  pendingSecret = secret
  setFeedback('fileReady', 'info')
  updateControls()
})

connectButton.addEventListener('click', async () => {
  if (!consentInput.checked) {
    setFeedback('connectNeedAuth', 'error')
    return
  }
  if (!pendingSecret) {
    setFeedback('connectNeedFile', 'error')
    return
  }
  const secretToSave = pendingSecret
  busy = true
  updateControls()
  try {
    await browser.storage.local.set({ secret: secretToSave })
    pendingSecret = null
    fileReadToken += 1
    fileNameText = ''
    fileInput.value = ''
    consentInput.checked = false
    setFeedback('connectSuccess', 'success')
    renderFileName()
    await refreshRelayStatus()
  } catch (_) {
    setFeedback('connectFailed', 'error')
  } finally {
    busy = false
    updateControls()
  }
})

clearButton.addEventListener('click', async () => {
  busy = true
  updateControls()
  try {
    await browser.storage.local.remove('secret')
    pendingSecret = null
    fileReadToken += 1
    fileNameText = ''
    fileInput.value = ''
    consentInput.checked = false
    setFeedback('clearSuccess', 'success')
    renderFileName()
    await refreshRelayStatus()
  } catch (_) {
    setFeedback('clearFailed', 'error')
  } finally {
    busy = false
    updateControls()
  }
})

function setupBrandFallback() {
  const brandMark = document.getElementById('brandMark')
  const brandIcon = document.getElementById('brandIcon')
  if (!brandMark || !brandIcon) return
  const showFallback = () => {
    brandIcon.hidden = true
    brandMark.classList.add('is-fallback')
  }
  brandIcon.addEventListener('error', showFallback)
  if (brandIcon.complete && brandIcon.naturalWidth === 0) showFallback()
}

setupBrandFallback()
applyLanguage()
updateControls()
refreshRelayStatus()
setInterval(refreshRelayStatus, 2000)

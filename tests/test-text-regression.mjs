import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import assert from 'node:assert/strict'

const CONTENT_CODE = fs.readFileSync(new URL('../extension/content.js',import.meta.url), 'utf8')
const PASSES = []
const ok = m => { PASSES.push(m); console.log('PASS', m) }

function tn(v) { return { nodeType: 3, nodeValue: v, childNodes: [] } }
function matchesSimpleSelector(e, raw) {
  const part = String(raw || '').trim()
  if (!part) return false
  if (part === ':disabled') return !!e.disabled
  if (part === 'button.send-button') return e.tagName === 'BUTTON' && !!e.sendButton
  let rest = part
  const tagMatch = rest.match(/^[A-Za-z][\w-]*/)
  if (tagMatch) {
    if (e.tagName !== tagMatch[0].toUpperCase()) return false
    rest = rest.slice(tagMatch[0].length)
  }
  for (const cm of rest.matchAll(/\.([A-Za-z0-9_-]+)/g)) {
    const cls = cm[1]
    if (!String(e.className || '').split(/\s+/).includes(cls)) return false
  }
  for (const am of rest.matchAll(/\[([^\]]+)\]/g)) {
    const inside = am[1].trim()
    const m = inside.match(/^([\w-]+)(?:\s*([*^$|~]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s]+)))?(?:\s+([iI]))?$/)
    if (!m) return false
    const name = m[1]
    const op = m[2]
    const expected = m[3] !== undefined ? m[3] : (m[4] !== undefined ? m[4] : m[5])
    const ci = !!m[6]
    if (!op) {
      if (!(e.hasAttribute && e.hasAttribute(name))) return false
      continue
    }
    let actual = name === 'class' ? String(e.className || '') : (e.getAttribute ? e.getAttribute(name) : null)
    if (actual == null) return false
    actual = String(actual); let want = String(expected || '')
    if (ci) { actual = actual.toLowerCase(); want = want.toLowerCase() }
    if (op === '=' && actual !== want) return false
    if (op === '*=' && !actual.includes(want)) return false
    if (op === '^=' && !actual.startsWith(want)) return false
    if (op === '$=' && !actual.endsWith(want)) return false
    if (op === '~=' && !actual.split(/\s+/).includes(want)) return false
  }
  return true
}
function splitSelectorChain(part) {
  const out = []
  let cur = '', depth = 0, quote = ''
  for (const ch of String(part || '')) {
    if (quote) {
      cur += ch
      if (ch === quote) quote = ''
    } else if (ch === '"' || ch === "'") {
      quote = ch; cur += ch
    } else if (ch === '[' || ch === '(') {
      depth++; cur += ch
    } else if (ch === ']' || ch === ')') {
      if (depth > 0) depth--; cur += ch
    } else if (/\s/.test(ch) && depth === 0) {
      if (cur) { out.push(cur); cur = '' }
    } else cur += ch
  }
  if (cur) out.push(cur)
  return out
}
function matchesSelector(e, sel) {
  if (!e || e.nodeType !== 1) return false
  return String(sel || '').split(',').some(rawPart => {
    const chain = splitSelectorChain(rawPart.trim())
    if (!chain.length) return false
    if (!matchesSimpleSelector(e, chain[chain.length - 1])) return false
    let n = e.parentNode
    for (let i = chain.length - 2; i >= 0; i--) {
      while (n && !(n.nodeType === 1 && matchesSimpleSelector(n, chain[i]))) n = n.parentNode
      if (!n) return false
      n = n.parentNode
    }
    return true
  })
}
function descendants(roots, sel) {
  const out = []
  const walk = arr => {
    for (const n of arr) {
      if (!n || n.nodeType !== 1) continue
      if (matchesSelector(n, sel)) out.push(n)
      walk(n.childNodes || [])
    }
  }
  walk(roots)
  return out
}
function el(tag, o = {}) {
  const e = {
    nodeType: 1, tagName: tag.toUpperCase(), childNodes: [], attrs: o.attrs || {},
    innerText: o.innerText || '', title: o.title || '', disabled: !!o.disabled,
    hidden: !!o.hidden, visibility: o.visibility || 'visible', display: o.display || 'block',
    files: o.files || [], matchedSendButton: !!o.sendButton, onclick: o.onclick || null,
    className: o.className || '', parentNode: null, noRects: !!o.noRects,
    complete: !!o.complete, naturalWidth: Number(o.naturalWidth) || 0,
    src: o.src || (o.attrs && o.attrs.src) || '', currentSrc: o.currentSrc || o.src || (o.attrs && o.attrs.src) || '',
    loading: o.loading || (o.attrs && o.attrs.loading) || '',
    fetchPriority: o.fetchPriority || (o.attrs && o.attrs.fetchpriority) || '',
    decodeCalls: 0
  }
  Object.defineProperty(e, 'textContent', { get() { return e.childNodes.map(n => n.nodeType === 3 ? n.nodeValue : (n.textContent || '')).join('') } })
  Object.defineProperty(e, 'innerText', {
    get() { return o.innerText !== undefined ? o.innerText : e.childNodes.map(n => n.nodeType === 3 ? n.nodeValue : (n.innerText !== undefined ? n.innerText : (n.textContent || ''))).join('') },
    set(v) { o.innerText = v }
  })
  e.getAttribute = k => Object.prototype.hasOwnProperty.call(e.attrs, k) ? e.attrs[k] : null
  e.hasAttribute = k => Object.prototype.hasOwnProperty.call(e.attrs, k) || (k === 'disabled' && e.disabled) || (k === 'hidden' && e.hidden)
  e.setAttribute = (k, v) => {
    e.attrs[k] = String(v)
    if (k === 'loading') e.loading = String(v)
    if (k === 'fetchpriority') e.fetchPriority = String(v)
  }
  e.removeAttribute = k => { delete e.attrs[k] }
  e.getClientRects = () => (e.noRects || e.hidden || e.display === 'none' || e.visibility === 'hidden') ? [] : [{ x: 0, y: 0, width: 10, height: 10 }]
  e.matches = sel => sel === 'button.send-button' ? e.matchedSendButton : sel === ':disabled' ? e.disabled : matchesSelector(e, sel)
  e.contains = other => {
    if (other === e) return true
    for (const c of e.childNodes || []) {
      if (c === other) return true
      if (c.nodeType === 1 && c.contains(other)) return true
    }
    return false
  }
  e.querySelector = sel => descendants([e], sel)[0] || null
  e.querySelectorAll = sel => descendants([e], sel)
  e.appendChild = child => {
    child.parentNode = e
    e.childNodes.push(child)
    return child
  }
  e.removeChild = child => {
    const i = e.childNodes.indexOf(child)
    if (i >= 0) { e.childNodes.splice(i, 1); child.parentNode = null }
    return child
  }
  Object.defineProperty(e, 'firstChild', { get() { return e.childNodes[0] || null } })
  e.events = []
  e.dispatchEvent = ev => { e.events.push(ev); return true }
  e.focus = () => { e.focused = true; e.focusCalls = (e.focusCalls || 0) + 1 }
  e.click = () => { e.clicks = (e.clicks || 0) + 1; if (e.onclick) e.onclick() }
  e.decode = o.decode || (() => { e.decodeCalls++; return Promise.resolve() })
  e.classList = { contains: cls => String(e.className || '').split(/\s+/).includes(cls) }
  return e
}
function appendChild(parent, child) {
  child.parentNode = parent
  parent.childNodes.push(child)
  return child
}
function pLine(line) {
  const p = el('p')
  if (line === '') appendChild(p, el('br'))
  else appendChild(p, tn(line))
  return p
}
function boxFromQuill(parts) {
  const b = el('div', { attrs: { contenteditable: 'true' } })
  for (const part of parts) {
    if (typeof part === 'string') appendChild(b, pLine(part))
    else if (part.el) appendChild(b, part.el)
  }
  return b
}
function setBoxText(e, text) {
  e.box.childNodes = []
  for (const line of String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n')) {
    appendChild(e.box, pLine(line))
  }
}
function boxPlainText(box) {
  const walk = n => {
    if (!n) return ''
    if (n.nodeType === 3) return String(n.nodeValue || '')
    if (n.nodeType !== 1) return ''
    if (String(n.tagName || '').toUpperCase() === 'BR') return '\n'
    return (n.childNodes || []).map(walk).join('')
  }
  return walk(box).replace(/\u00a0/g, ' ').trim()
}
function makeEnv(o = {}) {
  let vnow = 0
  const FastDate = class extends Date { static now() { return vnow } }
  const env = {
    listeners: [], answers: [], buttons: [], fileInputs: [], attachments: [], inserts: 0,
    polls: 0, hidden: false, account: o.account !== false, signedOut: !!o.signedOut,
    generating: !!o.generating, enableAfter: o.enableAfter || 0,
    conversation: [], timerDelayMs: 0, docListeners: new Map()
  }
  const box = o.box || boxFromQuill([])
  env.box = box
  const send = el('button', {
    attrs: { 'aria-label': o.sendLabel === undefined ? 'Send message' : o.sendLabel },
    innerText: o.sendText || '', disabled: o.sendDisabled !== false, sendButton: !!o.sendButton
  })
  env.send = send
  env.buttons.push(send)
  const accountEl = el('div', { attrs: { 'aria-label': 'Google Account' } })
  const doc = {
    get hidden() { return env.hidden },
    querySelectorAll(sel) {
      if (sel === 'model-response') return env.answers
      if (sel === 'pending-request' || sel === 'pending-response') return descendants(env.conversation, sel)
      if (sel.includes('model-response') || sel.includes('user-query') || sel.includes('response-container') ||
          sel.includes('model-turn') || sel.includes('response-turn') || sel.includes('data-response-id')) {
        return descendants(env.conversation, sel)
      }
      if (sel.includes('rich-textarea')) return o.noBox ? [] : [box]
      if (sel.includes('Google Account')) return env.account ? [accountEl] : []
      if (sel === 'button,[role=button],a') {
        env.polls++
        if (env.enableAfter && env.polls >= env.enableAfter) send.disabled = false
        const bs = [...env.buttons]
        if (env.generating) bs.push(el('button', { attrs: { 'aria-label': 'Stop response' } }))
        if (env.signedOut) bs.push(el('button', { innerText: 'Sign in' }))
        return bs
      }
      if (sel === 'input[type=file]') return env.fileInputs
      if (sel.includes('uploader-file-preview')) return env.attachments
      return []
    },
    createElement(tag) { return el(tag) },
    createTextNode(val) { return tn(String(val)) },
    addEventListener(type, fn) {
      const arr = env.docListeners.get(type) || []
      arr.push(fn)
      env.docListeners.set(type, arr)
    },
    execCommand(cmd, ui, val) {
      if (cmd !== 'insertText') return false
      env.inserts++
      if (env.onInsert) return env.onInsert(val)
      box.childNodes = []
      for (const line of String(val).replace(/\r\n?/g, '\n').split('\n')) box.childNodes.push(pLine(line.replace(/ /g, '\u00a0')))
      return true
    }
  }
  const ctx = {
    console, Promise, Set, String, Error, Array, Uint8Array, Buffer,
    crypto: { randomUUID: () => '00000000-0000-4000-8000-000000000000' },
    Event: class { constructor(type, opts = {}) { this.type = type; this.bubbles = !!opts.bubbles } },
    location: {
      origin: o.origin || 'https://gemini.google.com',
      href: o.href !== undefined ? o.href : 'https://gemini.google.com/app'
    },
    document: doc,
    getComputedStyle: e => ({ visibility: e.visibility || 'visible', display: e.display || 'block' }),
    Date: FastDate,
    setTimeout: (fn, ms) => { vnow += Math.max(Number(ms) || 0, env.timerDelayMs || 0); return setTimeout(fn, 0) },
    clearTimeout: id => clearTimeout(id),
    atob: b => Buffer.from(String(b), 'base64').toString('binary'),
    browser: { runtime: { onMessage: { addListener(fn) { env.listeners.push(fn) } } } }
  }
  ctx.globalThis = ctx
  ctx.window = ctx
  ctx.window.focus = () => { env.windowFocusCalls = (env.windowFocusCalls || 0) + 1 }
  vm.createContext(ctx)
  vm.runInContext(CONTENT_CODE, ctx, { filename: 'content.js' })
  env.ctx = ctx
  env.addConversation = node => {
    if (node.parentNode == null) env.conversation.push(node)
    return node
  }
  env.addModelResponse = (innerText, tag = 'model-response') => {
    const node = el(tag, { innerText })
    env.answers.push(node)
    env.addConversation(node)
    return node
  }
  env.addAnswer = () => env.addModelResponse('FINAL_ANSWER')
  env.ask = prompt => env.listeners[0]({ op: 'ask', prompt })
  env.askOpts = (prompt, opts = {}) => env.listeners[0]({ op: 'ask', prompt, ...opts })
  env.abort = (sessionId, reason = '目标标签页已重绑定，操作中止。') =>
    env.listeners[0]({ op: 'abort_operation', prompt: JSON.stringify({ sessionId, reason }) })
  env.simulateUserEdit = target => {
    const ev = { type: 'input', target: target || box, bubbles: true }
    for (const fn of env.docListeners.get('input') || []) fn(ev)
  }
  env.status = () => env.listeners[0]({ op: 'status' })
  env.snapshot = (prompt = {}) => env.listeners[0]({ op: 'agent_snapshot', prompt: JSON.stringify(prompt) })
  return env
}
const sleepReal = ms => new Promise(r => setTimeout(r, ms))

async function main() {
  {
    const e = makeEnv({ sendDisabled: true })
    const r = await e.status()
    assert.ok(r.text.includes('已登录') && r.text.includes('draft=false') && r.text.includes('attachment=false') &&
      r.text.includes('generating=false') && r.text.includes('hidden=false') && r.text.includes('send_button=true') && r.text.includes('send_ready=false'))
    ok('status diagnostics')
  }
  {
    const e = makeEnv({ sendDisabled: true, enableAfter: 8 })
    e.send.onclick = () => e.addAnswer()
    const prompt = '第一行\r\n\r\n第三行\u00a0尾 SECRET_PROMPT_XYZ'
    const r = await e.ask(prompt)
    assert.equal(r.text, 'FINAL_ANSWER')
    assert.equal(e.inserts, 1)
    assert.equal(e.send.clicks, 1)
    ok('multiline Quill fill + delayed Send + single click + answer')
  }
  {
    const p = el('p'); p.childNodes.push(tn('A'), el('br'), tn('B'))
    const e = makeEnv({ box: boxFromQuill([{ el: p }]), sendDisabled: false })
    e.send.onclick = () => e.addAnswer()
    const r = await e.ask('A\r\nB ')
    assert.equal(r.text, 'FINAL_ANSWER')
    assert.equal(e.inserts, 0)
    assert.equal(e.send.clicks, 1)
    ok('matching BR draft reused without overwrite')
  }
  {
    const box = boxFromQuill(['one', '', 'two\u00a0x'])
    const e = makeEnv({ box, sendDisabled: false })
    e.send.onclick = () => e.addAnswer()
    assert.equal((await e.ask('one\n\ntwo x')).text, 'FINAL_ANSWER')
    assert.equal(e.inserts, 0)
    const e2 = makeEnv({ box, sendDisabled: false })
    const r2 = await e2.ask('one\n\ntwo  x')
    assert.ok(r2.error && r2.error.includes('已有其他草稿'))
    assert.equal(e2.inserts, 0)
    assert.equal(e2.send.clicks || 0, 0)
    ok('paragraph/blank/NBSP extraction + strict non-exact draft rejection')
  }
  {
    const e = makeEnv({ box: boxFromQuill(['OTHER_DRAFT_SECRET']), sendDisabled: false })
    const r = await e.ask('MY_PROMPT_SECRET')
    assert.ok(r.error && r.error.includes('已有其他草稿'))
    assert.ok(!r.error.includes('OTHER_DRAFT_SECRET') && !r.error.includes('MY_PROMPT_SECRET'))
    assert.equal(e.inserts, 0)
    assert.equal(e.send.clicks || 0, 0)
    ok('nonmatching draft protected; no draft/prompt echo')
  }
  {
    // document.hidden / minimized / inactive tab is allowed; the DOM controls
    // themselves must still be visible and enabled.
    let e = makeEnv({ sendDisabled: false, box: boxFromQuill(['same']) }); e.hidden = true
    e.send.onclick = () => e.addAnswer()
    let r = await e.ask('same')
    assert.equal(r.text, 'FINAL_ANSWER')
    assert.equal(e.send.clicks, 1)
    assert.equal((await e.status()).text.includes('hidden=true'), true)
    e = makeEnv({ sendDisabled: false }); e.send.hidden = true
    r = await e.ask('hello')
    assert.ok(r.error && r.error.includes('发送按钮') && (e.send.clicks || 0) === 0)
    e = makeEnv({ sendDisabled: false }); e.box.hidden = true
    r = await e.ask('hello')
    assert.ok(r.error && r.error.includes('输入框') && (e.send.clicks || 0) === 0)
    e = makeEnv({ sendDisabled: false }); e.attachments.push(el('uploader-file-preview'))
    r = await e.ask('hello')
    assert.ok(r.error && r.error.includes('附件') && (e.send.clicks || 0) === 0 && e.inserts === 0)
    e = makeEnv({ sendDisabled: false }); e.fileInputs.push(el('input', { files: [{}] }))
    r = await e.ask('hello')
    assert.ok(r.error && r.error.includes('附件') && (e.send.clicks || 0) === 0)
    e = makeEnv({ sendDisabled: false }); e.generating = true
    r = await e.ask('hello')
    assert.ok(r.error && r.error.includes('正在生成') && (e.send.clicks || 0) === 0 && e.inserts === 0)
    ok('hidden tab allowed; hidden controls/attachment/generating guards preserved')
  }
  {
    for (const [label, sendButton] of [['Send', false], ['发送消息', false], ['傳送訊息', false], ['提交', false], ['', true]]) {
      const e = makeEnv({ box: boxFromQuill(['same draft']), sendDisabled: false, sendLabel: label, sendButton })
      e.send.onclick = () => e.addAnswer()
      const r = await e.ask('same draft')
      assert.equal(r.text, 'FINAL_ANSWER')
      assert.equal(e.send.clicks, 1)
    }
    ok('send label variants EN/ZH + button.send-button')
  }
  {
    const e = makeEnv({ sendDisabled: true })
    const r = await e.ask('NO_PREVIOUS_DRAFT_SECRET')
    assert.ok(r.error && r.error.includes('发送按钮不可用') && !r.error.includes('NO_PREVIOUS_DRAFT_SECRET') && (e.send.clicks || 0) === 0)
    ok('6s wait disabled reason; no click; no prompt echo')
  }
  {
    let e = makeEnv({ signedOut: true, sendDisabled: false })
    let r = await e.ask('hello')
    assert.ok(r.error && r.error.includes('登录') && (e.send.clicks || 0) === 0 && e.inserts === 0)
    e = makeEnv({ account: false, sendDisabled: false })
    r = await e.ask('hello')
    assert.ok(r.error && r.error.includes('登录') && (e.send.clicks || 0) === 0 && e.inserts === 0)
    ok('login guards')
  }
  {
    const e = makeEnv({ sendDisabled: false, box: boxFromQuill(['hello']) })
    e.send.onclick = () => e.addAnswer()
    const p1 = e.ask('hello')
    const r2 = await e.ask('hello')
    assert.ok(r2.error && (r2.error.includes('并发') || r2.error.includes('进行中')))
    const r1 = await p1
    assert.equal(r1.text, 'FINAL_ANSWER')
    assert.equal(e.send.clicks, 1)
    ok('text ask concurrency protection')
  }
  {
    const e = makeEnv({ sendDisabled: false })
    vm.runInContext(CONTENT_CODE, e.ctx, { filename: 'content.js' })
    assert.equal(e.listeners.length, 1)
    const e2 = makeEnv({ sendDisabled: false })
    assert.equal(e2.listeners.length, 1)
    assert.ok((await e2.status()).text.includes('send_ready=true'))
    ok('dynamic injection duplicate listener guard + new page load')
  }
  {
    // execCommand may return false even though the editor synchronized; verify
    // first and never insert a second time / never run fallback.
    const e = makeEnv({ sendDisabled: false })
    e.hidden = true
    const origExec = e.ctx.document.execCommand
    e.ctx.document.execCommand = (cmd, ui, val) => { origExec(cmd, ui, val); return false }
    e.ctx.document.createElement = () => { throw Error('fallback should not run') }
    e.send.onclick = () => e.addAnswer()
    const r = await e.ask('synced despite false')
    assert.equal(r.text, 'FINAL_ANSWER')
    assert.equal(e.send.clicks, 1)
    assert.equal(e.inserts, 1)
    assert.equal(e.ctx.windowFocusCalls || 0, 0)
    ok('ask: execCommand=false but editor synchronized is verified once without duplicate insert')
  }
  {
    // Hidden background: execCommand fails without focus; fallback inserts safe
    // plain DOM paragraphs/BR + input event only for empty editable target.
    const e = makeEnv({ sendDisabled: false })
    e.hidden = true
    e.ctx.document.execCommand = () => false
    e.send.onclick = () => e.addAnswer()
    const r = await e.ask('第一行\n\n第三行')
    assert.equal(r.text, 'FINAL_ANSWER')
    assert.equal(e.send.clicks, 1)
    assert.equal(e.ctx.windowFocusCalls || 0, 0)
    assert.ok(!e.box.focused, 'hidden tab fallback must not focus element/window')
    assert.ok(e.box.events.some(ev => ev.type === 'input'), 'input event not dispatched')
    assert.equal(e.box.childNodes.length, 3)
    assert.equal((await e.status()).text.includes('draft=true'), true)
    ok('ask: hidden background execCommand failure falls back to plain DOM text + input event, no focus')
  }
  {
    const e = makeEnv({ sendDisabled: false })
    e.ctx.document.execCommand = () => false
    e.box.attrs.contenteditable = 'false'
    const r = await e.ask('hello')
    assert.ok(r.error && r.error.includes('无法填写输入框') && (e.send.clicks || 0) === 0 && e.inserts === 0, JSON.stringify(r))
    ok('fallback refuses non-editable target')
  }
  {
    // Throttled background timers (500 ms wake delayed to 1500 ms) and switching
    // away (document.hidden=true) while awaiting the response must still work.
    const e = makeEnv({ sendDisabled: false })
    e.timerDelayMs = 1500
    e.send.onclick = () => { e.hidden = true; e.addAnswer() }
    const r = await e.ask('background tab prompt')
    assert.equal(r.text, 'FINAL_ANSWER')
    assert.equal(e.hidden, true)
    assert.equal(e.send.clicks, 1)
    assert.equal((await e.status()).text.includes('hidden=true'), true)
    ok('processing switch-away / hidden + throttled timers complete without focus')
  }
  {
    // Background-timer delay must not cause a resend; on timeout return the
    // explicit unknown-state hint to use gemini_read, with exactly one click.
    const e = makeEnv({ sendDisabled: false })
    e.timerDelayMs = 1500
    e.send.onclick = () => {}
    const r = await e.ask('no answer timeout')
    assert.ok(r.text && r.text.includes('状态未知') && r.text.includes('gemini_read'), JSON.stringify(r))
    assert.equal(e.send.clicks, 1)
    assert.equal(e.inserts, 1)
    await new Promise(r => setTimeout(r, 30))
    assert.equal(e.send.clicks, 1)
    ok('reply timeout with delayed timers: one click, unknown state -> gemini_read, no resend')
  }
  {
    const e = makeEnv({ sendDisabled: false })
    e.send.onclick = () => { e.ctx.location.href = 'https://gemini.google.com/app/other'; e.addAnswer() }
    const r = await e.askOpts('switch after click', { sessionId: 'ask-url-switch', sessionUrl: 'https://gemini.google.com/app' })
    assert.ok(r.text && r.text.includes('状态未知') && r.text.includes('gemini_read'), JSON.stringify(r))
    assert.equal(e.send.clicks, 1)
    ok('session URL change after click returns unknown state hint, never auto-resends')
  }
  {
    const e = makeEnv({ sendDisabled: false })
    e.send.onclick = () => e.addAnswer()
    const r = await e.askOpts('wrong session', { sessionId: 'ask-url-pre', sessionUrl: 'https://gemini.google.com/app/old' })
    assert.ok(r.error && r.error.includes('导航') && (e.send.clicks || 0) === 0 && e.inserts === 0, JSON.stringify(r))
    ok('session URL mismatch aborts before fill/click')
  }
  {
    const e = makeEnv({ sendDisabled: true })
    const p = e.askOpts('abort before click', { sessionId: 'ask-abort-before', sessionUrl: 'https://gemini.google.com/app' })
    const ab = await e.abort('ask-abort-before', '目标标签页已重绑定，操作中止。')
    assert.equal(JSON.parse(ab.text).aborted, true)
    const r = await p
    assert.ok(r.error && r.error.includes('重绑定') && (e.send.clicks || 0) === 0, JSON.stringify(r))
    ok('rebind abort prevents pending ask click (no send)')
  }
  {
    const e = makeEnv({ sendDisabled: false })
    e.send.onclick = () => e.addAnswer()
    await e.abort('ask-abort-race', '目标标签页已重绑定，操作中止。')
    const r = await e.askOpts('late ask', { sessionId: 'ask-abort-race' })
    assert.ok(r.error && r.error.includes('重绑定') && (e.send.clicks || 0) === 0 && e.inserts === 0, JSON.stringify(r))
    ok('abort-before-ask race guard prevents late send')
  }
  {
    // Background/minimized tab: model-response has no layout rects (getClientRects=[]).
    const e = makeEnv({ sendDisabled: false })
    e.hidden = true
    const root = el('model-response', { noRects: true })
    const body = el('message-content', { noRects: true, innerText: 'BACKGROUND_READ_OK' })
    appendChild(root, body)
    e.addConversation(root)
    const r = await e.listeners[0]({ op: 'read' })
    assert.equal(r.text, 'BACKGROUND_READ_OK')
    const st = await e.status()
    assert.ok(st.text.includes('hidden=true'))
    assert.ok(st.text.includes('replies=1') && st.text.includes('reply_after_user=1') &&
      st.text.includes('reply_bodies=1') && st.text.includes('reply_nonempty=1') &&
      st.text.includes('reply_last_chars=' + 'BACKGROUND_READ_OK'.length))
    assert.ok(!st.text.includes('BACKGROUND_READ_OK'), 'status must not leak reply body')
    ok('read: hidden/minimized no-rect model body returned; status counts leak no body')
  }
  {
    // Text-only DOM fallback when innerText is empty; preserve <br>/<pre><code> newlines
    // and exclude thoughts, hidden templates and user queries.
    const e = makeEnv({ sendDisabled: false })
    e.hidden = true
    const root = el('model-response', { innerText: '', noRects: true })
    const body = el('message-content', { innerText: '', noRects: true })
    const p = el('p', { innerText: '' })
    appendChild(p, tn('第一行')); appendChild(p, el('br')); appendChild(p, tn('第二行'))
    appendChild(body, p)
    const pre = el('pre', { innerText: '' })
    const code = el('code', { innerText: '' })
    appendChild(code, tn('line1\nline2\nline3'))
    appendChild(pre, code); appendChild(body, pre)
    const thought = el('model-thoughts', { className: 'thoughts', innerText: 'THOUGHT_SECRET' })
    const tpl = el('template')
    appendChild(tpl, el('model-response', { innerText: 'TEMPLATE_SECRET' }))
    const user = el('user-query', { innerText: 'USER_SECRET' })
    const hiddenWrap = el('div', { attrs: { hidden: '' } })
    appendChild(hiddenWrap, el('message-content', { innerText: 'HIDDEN_SECRET' }))
    appendChild(body, thought); appendChild(body, tpl); appendChild(body, user); appendChild(body, hiddenWrap)
    appendChild(root, body)
    e.addConversation(root)
    const r = await e.listeners[0]({ op: 'read' })
    assert.ok(r.text.includes('第一行\n第二行'), JSON.stringify(r))
    assert.ok(r.text.includes('line1\nline2\nline3'), JSON.stringify(r))
    assert.ok(!r.text.includes('THOUGHT_SECRET') && !r.text.includes('TEMPLATE_SECRET') &&
      !r.text.includes('USER_SECRET') && !r.text.includes('HIDDEN_SECRET'), JSON.stringify(r))
    ok('read: innerText-empty DOM fallback preserves BR/code newlines, skips thoughts/templates/users')
  }
  {
    // Multiple explicit model containers + body selectors.
    const variants = [
      ['model-response', { tag: 'message-content', innerText: 'BODY_A' }],
      ['model-response-element', { tag: 'div', className: 'markdown', innerText: 'BODY_B' }],
      ['response-container', { tag: 'div', attrs: { 'data-test-id': 'response-content' }, innerText: 'BODY_C' }],
      ['div', { tag: 'message-content', innerText: 'BODY_D' }, { attrs: { 'data-test-id': 'model-response' } }],
      ['div', { tag: 'div', className: 'model-response-text', innerText: 'BODY_E' }, { className: 'model-response' }],
      ['model-response-container', { tag: 'response-content', innerText: 'BODY_F' }],
      ['model-response', { tag: 'div', className: 'message-content', innerText: 'BODY_G' }]
    ]
    for (const [tag, bodyOpts, rootOpts = {}] of variants) {
      const e = makeEnv({ sendDisabled: false })
      e.hidden = true
      const root = el(tag, { ...rootOpts, noRects: true })
      const body = el(bodyOpts.tag, { ...bodyOpts, noRects: true })
      appendChild(root, body)
      e.addConversation(root)
      const r = await e.listeners[0]({ op: 'read' })
      assert.equal(r.text, bodyOpts.innerText, `${tag}/${bodyOpts.tag}: ${JSON.stringify(r)}`)
    }
    ok('read: alternate explicit model containers and body selectors resolved without layout rects')
  }
  {
    // Mis-read protections: thinking, hidden template/wrapper, other-page markdown,
    // and container whose only content is thinking text.
    const e = makeEnv({ sendDisabled: false })
    const root = el('model-response', { innerText: '', noRects: true })
    const thought = el('model-thoughts', { noRects: true })
    const thoughtBody = el('message-content', { innerText: '', noRects: true })
    appendChild(thoughtBody, tn('THOUGHT_SECRET_FULL'))
    appendChild(thought, thoughtBody)
    appendChild(root, thought)
    e.addConversation(root)
    let r = await e.listeners[0]({ op: 'read' })
    assert.ok(!r.text.includes('THOUGHT_SECRET_FULL') && r.text.includes('最新模型回复内容为空'), JSON.stringify(r))
    const finalBody = el('message-content', { innerText: 'PUBLIC_FINAL_BODY', noRects: true })
    appendChild(root, finalBody)
    r = await e.listeners[0]({ op: 'read' })
    assert.equal(r.text, 'PUBLIC_FINAL_BODY')
    const hiddenWrap = el('div', { attrs: { hidden: '' } })
    const hiddenReply = el('model-response', { noRects: true })
    appendChild(hiddenReply, el('message-content', { innerText: 'HIDDEN_WRAP_SECRET', noRects: true }))
    appendChild(hiddenWrap, hiddenReply); e.addConversation(hiddenWrap)
    const tpl = el('template')
    const tplReply = el('model-response', { noRects: true })
    appendChild(tplReply, el('message-content', { innerText: 'TEMPLATE_REPLY_SECRET', noRects: true }))
    appendChild(tpl, tplReply); e.addConversation(tpl)
    e.addConversation(el('div', { className: 'markdown', innerText: 'OTHER_PAGE_MARKDOWN_SECRET' }))
    r = await e.listeners[0]({ op: 'read' })
    assert.equal(r.text, 'PUBLIC_FINAL_BODY')
    assert.ok(!r.text.includes('HIDDEN_WRAP_SECRET') && !r.text.includes('TEMPLATE_REPLY_SECRET') &&
      !r.text.includes('OTHER_PAGE_MARKDOWN_SECRET'))
    ok('read: skips thinking-only/thoughts, hidden wrappers/templates, and other page content')
  }
  {
    // Latest empty reply or a newer user query must never fall back to an older reply.
    const e = makeEnv({ sendDisabled: false })
    const old = el('model-response')
    appendChild(old, el('message-content', { innerText: 'OLD_REPLY_SECRET' }))
    e.addConversation(old)
    const empty = el('model-response')
    const emptyBody = el('message-content', { innerText: '' })
    appendChild(empty, emptyBody); e.addConversation(empty)
    let r = await e.listeners[0]({ op: 'read' })
    assert.ok(!r.text.includes('OLD_REPLY_SECRET') && r.text.includes('最新模型回复内容为空') &&
      r.text.includes('刷新当前 Gemini 标签页') && r.text.includes('不要新建聊天'), JSON.stringify(r))
    emptyBody.innerText = 'NEW_REPLY'
    r = await e.listeners[0]({ op: 'read' })
    assert.equal(r.text, 'NEW_REPLY')
    const uq = el('user-query')
    appendChild(uq, el('div', { innerText: 'NEW_USER_MSG_SECRET' }))
    e.addConversation(uq)
    r = await e.listeners[0]({ op: 'read' })
    assert.ok(!r.text.includes('NEW_REPLY') && !r.text.includes('OLD_REPLY_SECRET') &&
      !r.text.includes('NEW_USER_MSG_SECRET') && r.text.includes('最新用户消息后尚未渲染'), JSON.stringify(r))
    const st = await e.status()
    assert.ok(st.text.includes('replies=2') && st.text.includes('reply_after_user=0') &&
      st.text.includes('reply_user_after_model=1') && st.text.includes('reply_last_empty=0'))
    assert.ok(!st.text.includes('OLD_REPLY_SECRET') && !st.text.includes('NEW_REPLY') &&
      !st.text.includes('NEW_USER_MSG_SECRET'))
    ok('read: latest empty/new-user state never returns older reply; status diagnostics leak no text')
  }
  {
    // Ask polling shares reply logic: an old reply before a newly sent user query
    // must not be returned; exactly one click and unknown-state hint on timeout.
    const e = makeEnv({ sendDisabled: false })
    const old = el('model-response')
    appendChild(old, el('message-content', { innerText: 'OLD_ASK_REPLY_SECRET' }))
    e.addConversation(old)
    e.send.onclick = () => {
      const uq = el('user-query')
      appendChild(uq, el('div', { innerText: 'new sent prompt' }))
      e.addConversation(uq)
    }
    const r = await e.ask('new prompt')
    assert.ok(r.text.includes('状态未知') && r.text.includes('gemini_read'), JSON.stringify(r))
    assert.ok(!r.text.includes('OLD_ASK_REPLY_SECRET'))
    assert.equal(e.send.clicks, 1)
    const readNow = await e.listeners[0]({ op: 'read' })
    assert.ok(!readNow.text.includes('OLD_ASK_REPLY_SECRET'))
    ok('ask: old reply not reused after new user message; one click, read hint on timeout')
  }
  {
    // Container reuse: same model-response node cleared then filled with new answer.
    const e = makeEnv({ sendDisabled: false })
    const root = el('model-response')
    const body = el('message-content', { innerText: 'OLD_REUSED_SECRET' })
    appendChild(root, body); e.addConversation(root)
    e.send.onclick = () => {
      body.innerText = ''
      e.ctx.setTimeout(() => { body.innerText = 'NEW_REUSED_ANSWER' }, 2000)
    }
    const r = await e.ask('reuse container')
    assert.equal(r.text, 'NEW_REUSED_ANSWER', JSON.stringify(r))
    assert.equal(e.send.clicks, 1)
    ok('ask: reused container cleared/refilled returns new answer, never old text')
  }
  {
    // Missing model containers (e.g. old pre-update tab): tell user to refresh tab,
    // never create a new chat and never read unrelated page/user text.
    const e = makeEnv({ sendDisabled: false })
    e.hidden = true
    const uq = el('user-query')
    appendChild(uq, el('div', { innerText: 'USER_ONLY_SECRET' }))
    e.addConversation(uq)
    e.addConversation(el('div', { innerText: 'PAGE_OTHER_SECRET' }))
    const r = await e.listeners[0]({ op: 'read' })
    assert.ok(r.text.includes('刷新当前 Gemini 标签页') && r.text.includes('不要新建聊天'), JSON.stringify(r))
    assert.ok(!r.text.includes('USER_ONLY_SECRET') && !r.text.includes('PAGE_OTHER_SECRET'))
    ok('read: no model container requests refreshing old tab without new chat/leaking page text')
  }
  {
    // Narrow thinking selectors: a wrapper class containing the substring
    // "thought" (e.g. thoughts-enabled) must not exclude the final body; an
    // explicit .thoughts child is excluded and counted.
    const e = makeEnv({ sendDisabled: false })
    const root = el('model-response')
    const wrapper = el('div', { className: 'thoughts-enabled response-shell' })
    appendChild(wrapper, el('message-content', { innerText: 'NARROW_FINAL_OK' }))
    appendChild(root, wrapper)
    e.addConversation(root)
    let r = await e.listeners[0]({ op: 'read' })
    assert.equal(r.text, 'NARROW_FINAL_OK', JSON.stringify(r))
    let st = await e.status()
    assert.ok(st.text.includes('reply_container_types=model-response:1') &&
      st.text.includes('reply_body_selector_hits=1') &&
      st.text.includes('reply_body_excluded_thinking=0') &&
      st.text.includes('reply_extract_inner=1'), st.text)
    assert.ok(!st.text.includes('NARROW_FINAL_OK'))
    const root2 = el('model-response')
    const thoughts = el('div', { className: 'thoughts' })
    appendChild(thoughts, el('message-content', { innerText: 'EXPLICIT_THOUGHT_SECRET' }))
    appendChild(root2, thoughts)
    appendChild(root2, el('message-content', { innerText: 'FINAL_AFTER_THOUGHTS' }))
    e.addConversation(root2)
    r = await e.listeners[0]({ op: 'read' })
    assert.equal(r.text, 'FINAL_AFTER_THOUGHTS', JSON.stringify(r))
    st = await e.status()
    assert.ok(st.text.includes('reply_container_types=model-response:2') &&
      st.text.includes('reply_body_excluded_thinking=1') &&
      st.text.includes('reply_last_body_tag=message-content') &&
      st.text.includes('reply_last_container=model-response'), st.text)
    assert.ok(!st.text.includes('EXPLICIT_THOUGHT_SECRET') && !st.text.includes('FINAL_AFTER_THOUGHTS'))
    ok('read: narrow thinking selectors keep final body in thoughts-enabled parent; explicit thoughts excluded/counted')
  }
  {
    // Filter-reason diagnostics without body leaks for hidden/thinking containers.
    const e = makeEnv({ sendDisabled: false })
    const hiddenWrap = el('div', { attrs: { hidden: '' } })
    const hiddenRoot = el('model-response')
    appendChild(hiddenRoot, el('message-content', { innerText: 'HIDDEN_CONTAINER_SECRET' }))
    appendChild(hiddenWrap, hiddenRoot)
    const thoughtsWrap = el('div', { className: 'thinking' })
    const thoughtRoot = el('model-response')
    appendChild(thoughtRoot, el('message-content', { innerText: 'THINKING_CONTAINER_SECRET' }))
    appendChild(thoughtsWrap, thoughtRoot)
    e.addConversation(hiddenWrap); e.addConversation(thoughtsWrap)
    const r = await e.listeners[0]({ op: 'read' })
    assert.ok(!r.text.includes('HIDDEN_CONTAINER_SECRET') && !r.text.includes('THINKING_CONTAINER_SECRET'))
    const st = await e.status()
    assert.ok(st.text.includes('reply_raw_nodes=2') &&
      st.text.includes('reply_container_types=none') &&
      st.text.includes('reply_excluded_hidden=1') &&
      st.text.includes('reply_excluded_thinking=1') &&
      st.text.includes('reply_body_fallback=0'), st.text)
    assert.ok(!st.text.includes('HIDDEN_CONTAINER_SECRET') && !st.text.includes('THINKING_CONTAINER_SECRET'))
    ok('status: container types and filter-reason counts locate exclusions without leaking text')
  }
  {
    // Whitespace / pure zero-width placeholders count as empty; valid ZWJ text
    // remains non-empty and is never mistaken for empty.
    const e = makeEnv({ sendDisabled: false })
    setBoxText(e, '\u200b\u200b')
    let st = await e.status()
    assert.ok(st.text.includes('draft=false') && st.text.includes('draft_empty=true') &&
      st.text.includes('draft_owned=false') && st.text.includes('draft_unknown=false'), st.text)
    let r = await e.listeners[0]({ op: 'clear_draft', prompt: JSON.stringify({ confirm: false }) })
    assert.ok(!r.error, JSON.stringify(r))
    const j = JSON.parse(r.text)
    assert.equal(j.cleared, false)
    assert.equal(j.reason, 'empty')
    r = await e.ask('\u200b\u200b')
    assert.ok(r.error && r.error.includes('内容为空') && (e.send.clicks || 0) === 0)
    setBoxText(e, '👨‍👩‍👧')
    st = await e.status()
    assert.ok(st.text.includes('draft=true') && st.text.includes('draft_unknown=true') &&
      st.text.includes('draft_empty=false') && st.text.includes('draft_owned=false'), st.text)
    assert.ok(!st.text.includes('👨‍👩‍👧'))
    r = await e.listeners[0]({ op: 'clear_draft', prompt: JSON.stringify({ confirm: false }) })
    assert.ok(r.error && r.error.includes('confirm=true') && boxPlainText(e.box).includes('👨‍👩‍👧'))
    // Zero-width placeholder in hidden background + execCommand failure must be
    // treated as empty and replaced by safe DOM fallback.
    const e2 = makeEnv({ sendDisabled: false })
    e2.hidden = true
    setBoxText(e2, '\u200b')
    e2.ctx.document.execCommand = () => false
    e2.send.onclick = () => e2.addAnswer()
    const r2 = await e2.ask('CLEAN_OVER_PLACEHOLDER')
    assert.equal(r2.text, 'FINAL_ANSWER', JSON.stringify(r2))
    assert.equal(e2.send.clicks, 1)
    assert.ok(boxPlainText(e2.box).includes('CLEAN_OVER_PLACEHOLDER'))
    ok('draft placeholders: whitespace/zero-width are empty; valid ZWJ body preserved and protected')
  }
  {
    // Handwritten/unknown draft is preserved by default clear_draft; explicit
    // confirm=true clears without returning draft text and leaves attachments.
    const e = makeEnv({ sendDisabled: false })
    setBoxText(e, 'MANUAL_HANDWRITTEN_SECRET')
    e.attachments.push(el('uploader-file-preview', { innerText: 'KEEP_ATTACHMENT.mp4', attrs: { 'aria-label': 'KEEP_ATTACHMENT.mp4' } }))
    let st = await e.status()
    assert.ok(st.text.includes('draft=true') && st.text.includes('draft_owned=false') &&
      st.text.includes('draft_unknown=true') && st.text.includes('attachment=true'), st.text)
    assert.ok(!st.text.includes('MANUAL_HANDWRITTEN_SECRET'))
    let r = await e.listeners[0]({ op: 'clear_draft', prompt: JSON.stringify({ confirm: false }) })
    assert.ok(r.error && r.error.includes('confirm=true') && r.error.includes('未清理'), JSON.stringify(r))
    assert.ok(boxPlainText(e.box).includes('MANUAL_HANDWRITTEN_SECRET'))
    assert.equal(e.attachments.length, 1)
    assert.ok(!JSON.stringify(r).includes('MANUAL_HANDWRITTEN_SECRET'))
    r = await e.listeners[0]({ op: 'clear_draft', prompt: JSON.stringify({ confirm: true }) })
    assert.ok(!r.error, JSON.stringify(r))
    const j = JSON.parse(r.text)
    assert.equal(j.cleared, true)
    assert.equal(j.source, 'confirmed_unknown')
    assert.ok(!JSON.stringify(r).includes('MANUAL_HANDWRITTEN_SECRET'))
    assert.equal(boxPlainText(e.box), '')
    assert.equal(e.attachments.length, 1, 'attachments must be untouched')
    st = await e.status()
    assert.ok(st.text.includes('draft=false') && st.text.includes('draft_empty=true') &&
      st.text.includes('draft_owned=false') && st.text.includes('draft_unknown=false'))
    const e2 = makeEnv({ sendDisabled: false, signedOut: true })
    setBoxText(e2, 'LOGIN_GUARD_SECRET')
    r = await e2.listeners[0]({ op: 'clear_draft', prompt: JSON.stringify({ confirm: true }) })
    assert.ok(r.error && r.error.includes('登录') && boxPlainText(e2.box).includes('LOGIN_GUARD_SECRET'))
    const e3 = makeEnv({ sendDisabled: false })
    setBoxText(e3, 'URL_LOCK_SECRET')
    r = await e3.listeners[0]({ op: 'clear_draft', prompt: JSON.stringify({ confirm: true }), sessionUrl: 'https://gemini.google.com/app/old' })
    assert.ok(r.error && r.error.includes('导航') && boxPlainText(e3.box).includes('URL_LOCK_SECRET'))
    ok('clear_draft: default refuses unknown/handwritten, confirm=true clears via recheck, preserves attachments/login/URL lock, no text leak')
  }
  {
    // Auto cleanup after confirmed pre-click failure; ownership disappears after cleanup.
    const e = makeEnv({ sendDisabled: true })
    const r = await e.ask('AUTO_CLEAN_OWNED_SECRET')
    assert.ok(r.error && r.error.includes('发送按钮'))
    assert.equal(e.send.clicks || 0, 0)
    assert.equal(boxPlainText(e.box), '', 'owned failed-before-click draft should be auto-cleared')
    const st = await e.status()
    assert.ok(st.text.includes('draft=false') && st.text.includes('draft_owned=false') &&
      st.text.includes('draft_empty=true') && !st.text.includes('AUTO_CLEAN_OWNED_SECRET'), st.text)
    assert.ok(!r.error.includes('AUTO_CLEAN_OWNED_SECRET'))
    ok('ask: confirmed pre-click failure auto-cleans extension-owned draft, no leak')
  }
  {
    // User edit/paste/input withdraws ownership; pre-click failure must preserve user text.
    const e = makeEnv({ sendDisabled: true })
    const p = e.ask('EXT_OWNED_TO_REVOKE')
    setBoxText(e, 'USER_EDITED_SECRET')
    e.simulateUserEdit(e.box)
    const r = await p
    assert.ok(r.error)
    assert.ok(boxPlainText(e.box).includes('USER_EDITED_SECRET'))
    assert.ok(!boxPlainText(e.box).includes('EXT_OWNED_TO_REVOKE'))
    const st = await e.status()
    assert.ok(st.text.includes('draft_owned=false') && st.text.includes('draft_unknown=true') &&
      !st.text.includes('USER_EDITED_SECRET'), st.text)
    const cr = await e.listeners[0]({ op: 'clear_draft', prompt: JSON.stringify({ confirm: false }) })
    assert.ok(cr.error && cr.error.includes('confirm=true') && boxPlainText(e.box).includes('USER_EDITED_SECRET'))
    ok('draft ownership: user edit/input revokes ownership; failure cleanup and default clear preserve user text')
  }
  {
    // Navigation/session URL change withdraws ownership and prevents auto-clean.
    const e = makeEnv({ sendDisabled: true })
    const p = e.ask('NAV_BEFORE_CLICK_SECRET')
    e.ctx.location.href = 'https://gemini.google.com/app/other-session'
    const r = await p
    assert.ok(r.error && r.error.includes('导航'))
    assert.ok(boxPlainText(e.box).includes('NAV_BEFORE_CLICK_SECRET'), 'navigation must preserve draft')
    const st = await e.status()
    assert.ok(st.text.includes('draft_owned=false') && st.text.includes('draft_unknown=true') &&
      !st.text.includes('NAV_BEFORE_CLICK_SECRET'), st.text)
    ok('draft ownership: navigation/URL change does not auto-clean old draft')
  }
  {
    // Click attempted with unknown result: never auto-clean or auto-resend.
    const e = makeEnv({ sendDisabled: false })
    e.timerDelayMs = 1500
    e.send.onclick = () => {}
    const r = await e.ask('CLICK_UNKNOWN_DRAFT_SECRET')
    assert.ok(r.text && r.text.includes('状态未知') && r.text.includes('gemini_read'))
    assert.equal(e.send.clicks, 1)
    assert.ok(boxPlainText(e.box).includes('CLICK_UNKNOWN_DRAFT_SECRET'), 'post-click unknown draft must not be auto-cleared')
    const st = await e.status()
    assert.ok(st.text.includes('draft=true') && st.text.includes('draft_owned=false') &&
      st.text.includes('draft_unknown=true') && !st.text.includes('CLICK_UNKNOWN_DRAFT_SECRET'))
    ok('ask: post-click unknown result leaves draft untouched, no auto-clean/retry')
  }
  {
    // Owned draft cleanup failed once; default clear_draft can clear owned draft,
    // and next ask rechecks/cleans owned residue before inserting the new prompt.
    const e = makeEnv({ sendDisabled: true })
    const origRemove = e.box.removeChild.bind(e.box)
    let failOnce = true
    e.box.removeChild = child => {
      if (failOnce) { failOnce = false; throw Error('simulated clear failure') }
      return origRemove(child)
    }
    let r = await e.ask('OWNED_CLEAR_DEFAULT_SECRET')
    assert.ok(r.error)
    let st = await e.status()
    assert.ok(st.text.includes('draft_owned=true') && st.text.includes('draft_unknown=false') &&
      !st.text.includes('OWNED_CLEAR_DEFAULT_SECRET'), st.text)
    r = await e.listeners[0]({ op: 'clear_draft', prompt: JSON.stringify({ confirm: false }) })
    assert.ok(!r.error, JSON.stringify(r))
    let j = JSON.parse(r.text)
    assert.equal(j.cleared, true)
    assert.equal(j.source, 'owned')
    assert.ok(!JSON.stringify(r).includes('OWNED_CLEAR_DEFAULT_SECRET'))
    assert.equal(boxPlainText(e.box), '')
    const e2 = makeEnv({ sendDisabled: true })
    const origRemove2 = e2.box.removeChild.bind(e2.box)
    let failOnce2 = true
    e2.box.removeChild = child => {
      if (failOnce2) { failOnce2 = false; throw Error('simulated clear failure') }
      return origRemove2(child)
    }
    r = await e2.ask('FIRST_OWNED_RESIDUE')
    assert.ok(r.error)
    assert.ok((await e2.status()).text.includes('draft_owned=true'))
    e2.send.disabled = false
    e2.send.onclick = () => e2.addAnswer()
    r = await e2.ask('SECOND_PROMPT_AFTER_RECHECK')
    assert.equal(r.text, 'FINAL_ANSWER', JSON.stringify(r))
    assert.equal(e2.send.clicks, 1)
    const bt = boxPlainText(e2.box)
    assert.ok(bt.includes('SECOND_PROMPT_AFTER_RECHECK') && !bt.includes('FIRST_OWNED_RESIDUE'), bt)
    assert.equal((bt.match(/SECOND_PROMPT_AFTER_RECHECK/g) || []).length, 1)
    ok('draft cleanup: default clear works for owned residue; next ask rechecks/cleans owned residue without duplicates')
  }
  {
    // clear_draft preserves concurrency guard during active ask.
    const e = makeEnv({ sendDisabled: true })
    const p = e.ask('INFLIGHT_CLEAR_GUARD_SECRET')
    const r = await e.listeners[0]({ op: 'clear_draft', prompt: JSON.stringify({ confirm: true }) })
    assert.ok(r.error && r.error.includes('进行中') && !JSON.stringify(r).includes('INFLIGHT_CLEAR_GUARD_SECRET'), JSON.stringify(r))
    assert.ok(boxPlainText(e.box).includes('INFLIGHT_CLEAR_GUARD_SECRET'))
    const done = await p
    assert.ok(done.error)
    ok('clear_draft: concurrent active ask rejects without clearing or leaking')
  }
  {
    // P0-Fix: pending-request/pending-response duplicate user-query and empty
    // placeholder must be excluded on both anchor and reply sides.
    const e = makeEnv({ sendDisabled: false })
    e.hidden = true
    const user = el('user-query'); appendChild(user, el('div', { innerText: 'real prompt' }))
    const model = el('model-response')
    appendChild(model, el('message-content', { innerText: 'PENDING_REAL_OK' }))
    const pending = el('pending-request')
    appendChild(pending, el('user-query', { innerText: 'duplicate prompt' }))
    const pr = el('pending-response'); appendChild(pr, el('response-container'))
    appendChild(pending, pr)
    e.addConversation(user); e.addConversation(model); e.addConversation(pending)
    const r = await e.listeners[0]({ op: 'read' })
    assert.equal(r.text, 'PENDING_REAL_OK', JSON.stringify(r))
    const st = await e.status()
    assert.ok(st.text.includes('pending_request_present=1') && st.text.includes('pending_response_present=1') &&
      st.text.includes('user_excluded_pending=1') && st.text.includes('reply_excluded_pending=1') &&
      st.text.includes('reply_last_container=model-response') && st.text.includes('reply_nonempty=1'), st.text)
    assert.ok(!st.text.includes('PENDING_REAL_OK'))
    ok('read: pending-request duplicate user + pending-response empty container excluded; real model reply returned')
  }
  {
    // Isolated empty response-container placeholder must not override real model-response.
    const e = makeEnv({ sendDisabled: false })
    const user = el('user-query'); appendChild(user, el('div', { innerText: 'prompt' }))
    const model = el('model-response')
    appendChild(model, el('message-content', { innerText: 'REAL_MODEL_FINAL' }))
    const isolated = el('response-container')
    e.addConversation(user); e.addConversation(model); e.addConversation(isolated)
    const r = await e.listeners[0]({ op: 'read' })
    assert.equal(r.text, 'REAL_MODEL_FINAL', JSON.stringify(r))
    const st = await e.status()
    assert.ok(st.text.includes('reply_isolated_container_ignored=1') &&
      st.text.includes('reply_last_container=model-response') && st.text.includes('reply_nonempty=1'), st.text)
    ok('read: isolated empty response-container cannot override real model-response')
  }
  {
    // P0-Fix: hidden stale Stop + completed actions + no busy indicator + stable
    // new reply permits completion via hidden_stable_dom and allows next ask.
    const e = makeEnv({ sendDisabled: false })
    e.hidden = true
    e.generating = true // stale Stop button remains in hidden tab
    const old = el('model-response')
    appendChild(old, el('message-content', { innerText: 'PREVIOUS_DONE' }))
    appendChild(old, el('button', { attrs: { 'aria-label': '复制' } }))
    e.addConversation(old)
    e.send.onclick = () => {
      const uq = el('user-query'); appendChild(uq, el('div', { innerText: 'next hidden prompt' }))
      e.addConversation(uq)
      const mr = el('model-response')
      appendChild(mr, el('message-content', { innerText: 'HIDDEN_GATE_ANSWER' }))
      appendChild(mr, el('button', { attrs: { 'aria-label': '复制' } }))
      e.addConversation(mr)
    }
    const st0 = await e.status()
    assert.ok(st0.text.includes('generating=false') && st0.text.includes('raw_stop_present=true') &&
      st0.text.includes('stop_stale_suspected=true'), st0.text)
    const r = await e.ask('next hidden round')
    assert.equal(r.text, 'HIDDEN_GATE_ANSWER', JSON.stringify(r))
    assert.equal(e.send.clicks, 1)
    const st = await e.status()
    assert.ok(st.text.includes('completion_mode=hidden_stable_dom') &&
      st.text.includes('raw_stop_present=true') && st.text.includes('stop_stale_suspected=true') &&
      st.text.includes('generating=false'), st.text)
    ok('hidden stale Stop: corrected generating, completion_mode=hidden_stable_dom, next-round send works')
  }
  {
    // Without rendered completion action bar or while busy indicator present,
    // hidden stable gate must not prematurely return partial/new text.
    const e = makeEnv({ sendDisabled: false })
    e.hidden = true
    e.generating = true
    const old = el('model-response')
    appendChild(old, el('message-content', { innerText: 'PREVIOUS_DONE_2' }))
    appendChild(old, el('button', { attrs: { 'aria-label': '复制' } }))
    e.addConversation(old)
    e.send.onclick = () => {
      const uq = el('user-query'); appendChild(uq, el('div', { innerText: 'prompt no actions' }))
      e.addConversation(uq)
      const mr = el('model-response')
      appendChild(mr, el('message-content', { innerText: 'PARTIAL_NO_ACTIONS' }))
      const busy = el('thinking-overlay')
      appendChild(busy, tn('thinking running'))
      appendChild(mr, busy)
      e.addConversation(mr)
    }
    const r = await e.ask('hidden no actions')
    assert.ok(r.text && r.text.includes('状态未知') && r.text.includes('gemini_read'), JSON.stringify(r))
    assert.equal(e.send.clicks, 1)
    assert.ok(!r.text.includes('PARTIAL_NO_ACTIONS'))
    ok('hidden completion gate: missing action bar/busy thinking prevents premature answer return')
  }
  {
    // Hidden generated-image delay: only existing imgs in the last model reply
    // are promoted (eager/high) and decoded once; src, focus and visibility are untouched.
    const e = makeEnv({ sendDisabled: false })
    e.hidden = true
    const old = el('model-response')
    appendChild(old, el('message-content', { innerText: 'OLD_IMAGE_REPLY' }))
    const oldWrap = el('generated-image')
    const oldImg = el('img', {
      attrs: { src: 'https://lh3.googleusercontent.com/old-image' },
      src: 'https://lh3.googleusercontent.com/old-image', complete: false, naturalWidth: 0
    })
    appendChild(oldWrap, oldImg); appendChild(old, oldWrap)
    e.addConversation(old)
    const latest = el('model-response')
    appendChild(latest, el('message-content', { innerText: 'LATEST_IMAGE_REPLY' }))
    const wrap = el('generated-image')
    const imgSrc = 'https://lh3.googleusercontent.com/latest-image'
    const img = el('img', { attrs: { src: imgSrc }, src: imgSrc, complete: false, naturalWidth: 0 })
    appendChild(wrap, img); appendChild(latest, wrap)
    e.addConversation(latest)
    const s0 = JSON.parse((await e.snapshot()).text)
    assert.equal(s0.imagePending, true, JSON.stringify(s0))
    assert.equal(s0.hidden, true)
    assert.equal(s0.busy, true)
    assert.equal(s0.images, 0)
    assert.ok(!JSON.stringify(s0).includes('googleusercontent.com'))
    assert.equal(img.loading, 'eager')
    assert.equal(img.getAttribute('loading'), 'eager')
    assert.equal(img.fetchPriority, 'high')
    assert.equal(img.getAttribute('fetchpriority'), 'high')
    assert.equal(img.src, imgSrc)
    assert.equal(img.getAttribute('src'), imgSrc)
    assert.equal(img.decodeCalls, 1)
    assert.equal(e.hidden, true)
    assert.ok(!img.focused && !e.box.focused && !(e.windowFocusCalls > 0))
    assert.equal(oldImg.loading, '')
    assert.equal(oldImg.fetchPriority, '')
    assert.equal(oldImg.decodeCalls, 0)
    await e.snapshot()
    assert.equal(img.decodeCalls, 1, 'decode must be requested only once')
    img.complete = true; img.naturalWidth = 512
    const s1 = JSON.parse((await e.snapshot()).text)
    assert.equal(s1.imagePending, false, JSON.stringify(s1))
    assert.equal(s1.hidden, true)
    assert.equal(s1.busy, false)
    assert.equal(s1.images, 1)
    assert.equal(img.decodeCalls, 1)
    assert.equal(img.src, imgSrc)
    ok('agentSnapshot: hidden generated-image eager/high/decode once, no src/focus/visibility spoof, safe diagnostics')
  }
  {
    // Hidden residual Stop + pending placeholders are stale only when the
    // completion action bar exists, images are loaded, and no real busy.
    const e = makeEnv({ sendDisabled: false })
    e.hidden = true
    e.generating = true
    const model = el('model-response')
    appendChild(model, el('message-content', { innerText: '' }))
    appendChild(model, el('button', { attrs: { 'aria-label': '复制' } }))
    const wrap = el('generated-image')
    const img = el('img', {
      attrs: { src: 'https://lh3.googleusercontent.com/done-image' },
      src: 'https://lh3.googleusercontent.com/done-image', complete: true, naturalWidth: 512
    })
    appendChild(wrap, img); appendChild(model, wrap)
    const pending = el('pending-request')
    appendChild(pending, el('user-query', { innerText: 'duplicate hidden prompt' }))
    const pr = el('pending-response'); appendChild(pending, pr)
    e.addConversation(model); e.addConversation(pending)
    const st = await e.status()
    assert.ok(st.text.includes('generating=false') && st.text.includes('raw_stop_present=true') &&
      st.text.includes('stop_stale_suspected=true') && st.text.includes('image_pending=false') &&
      st.text.includes('image_hidden=true'), st.text)
    const snap = JSON.parse((await e.snapshot()).text)
    assert.equal(snap.busy, false, JSON.stringify(snap))
    assert.equal(snap.imagePending, false)
    assert.equal(snap.hidden, true)
    assert.equal(snap.images, 1)
    ok('hidden stale stop/pending: completed actions + loaded image + no real busy clears busy')
  }
  {
    // Same hidden DOM while the generated image is still pending/busy must
    // not be treated as stale completion or streaming-finished.
    const e = makeEnv({ sendDisabled: false })
    e.hidden = true
    e.generating = true
    const model = el('model-response')
    appendChild(model, el('message-content', { innerText: 'HIDDEN_IMAGE_PENDING' }))
    appendChild(model, el('button', { attrs: { 'aria-label': '复制' } }))
    const wrap = el('generated-image')
    const img = el('img', {
      attrs: { src: 'https://lh3.googleusercontent.com/pending-image' },
      src: 'https://lh3.googleusercontent.com/pending-image', complete: false, naturalWidth: 0
    })
    appendChild(wrap, img); appendChild(model, wrap)
    e.addConversation(model)
    const st = await e.status()
    assert.ok(st.text.includes('generating=true') && st.text.includes('raw_stop_present=true') &&
      st.text.includes('stop_stale_suspected=false') && st.text.includes('image_pending=true') &&
      st.text.includes('image_hidden=true'), st.text)
    const snap = JSON.parse((await e.snapshot()).text)
    assert.equal(snap.busy, true, JSON.stringify(snap))
    assert.equal(snap.imagePending, true)
    assert.equal(snap.images, 0)
    ok('hidden image pending: stop/pending not misjudged stale while image not loaded')
  }
  {
    // Streaming hidden reply with an action bar but pending image must not
    // return partial text as final.
    const e = makeEnv({ sendDisabled: false })
    e.hidden = true
    e.generating = true
    const old = el('model-response')
    appendChild(old, el('message-content', { innerText: 'PREVIOUS_IMAGE_DONE' }))
    appendChild(old, el('button', { attrs: { 'aria-label': '复制' } }))
    e.addConversation(old)
    e.send.onclick = () => {
      const uq = el('user-query'); appendChild(uq, el('div', { innerText: 'prompt pending image' }))
      e.addConversation(uq)
      const mr = el('model-response')
      appendChild(mr, el('message-content', { innerText: 'PARTIAL_IMAGE_STREAM' }))
      appendChild(mr, el('button', { attrs: { 'aria-label': '复制' } }))
      const wrap = el('generated-image')
      const img = el('img', {
        attrs: { src: 'https://lh3.googleusercontent.com/stream-image' },
        src: 'https://lh3.googleusercontent.com/stream-image', complete: false, naturalWidth: 0
      })
      appendChild(wrap, img); appendChild(mr, wrap)
      e.addConversation(mr)
    }
    const r = await e.ask('hidden pending image')
    assert.ok(r.text && r.text.includes('状态未知') && r.text.includes('gemini_read'), JSON.stringify(r))
    assert.ok(!r.text.includes('PARTIAL_IMAGE_STREAM'))
    ok('hidden streaming gate: pending image prevents premature partial answer return')
  }
  console.log(`ALL TEXT REGRESSION TESTS PASS (${PASSES.length} groups)`)
}
main().catch(e => { console.error('TEST FAILED:', e && e.stack ? e.stack : e); process.exit(1) })

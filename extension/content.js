(() => {
  if (globalThis.geminiMcpLoaded) return
  const WAIT_SEND_MS = 6000
  const POLL_MS = 150
  const BOX_SEL = 'rich-textarea [contenteditable=true],[role=textbox][contenteditable=true],.ql-editor[contenteditable=true]'
  const BLOCK_TAGS = new Set(['P', 'DIV', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'PRE', 'BLOCKQUOTE', 'SECTION', 'ARTICLE', 'UL', 'OL', 'TABLE', 'TR'])
  const SEND_RE = /^(send( message| prompt| now| to gemini)?|submit|发送(消息|信息|提示|訊息)?|發送(訊息|消息|提示)?|傳送(訊息|消息|提示)?|提交|送出)(\s*\(.*\))?$/i
  const STOP_RE = /^(stop response|stop generating|stop responding|停止生成|停止回答|停止回复|停止回覆|停止)$/i
  const SIGN_IN_RE = /^(Sign in|登录|登入)$/i
  const UPLOAD_CHUNK_BYTES = 120000
  const MAX_UPLOAD_FILES = 2
  const MAX_VIDEO_BYTES = 50 * 1024 * 1024
  const MAX_TOTAL_BYTES = 80 * 1024 * 1024
  const UPLOAD_WAIT_MS = 30000
  const UPLOAD_SESSION_TIMEOUT_MS = 120000
  const UPLOAD_PREVIEW_SEL = 'uploader-file-preview,attachment-preview,[data-test-id*="attachment" i],[data-test-id*="file-preview" i]'
  const UPLOAD_REMOVE_SEL = '[aria-label*="Remove file" i],[aria-label*="Remove attachment" i],[aria-label*="移除文件"],[aria-label*="移除檔案"]'
  const UPLOADING_SEL = '[role=progressbar],[aria-label*="Uploading" i],[aria-label*="上传中"],[aria-label*="上傳中"]'
  const REPLY_STABLE_MS = 2500
  const MODEL_CONTAINER_SEL = [
    'model-response',
    'model-response-element',
    'model-response-container',
    'response-container',
    'model-turn',
    'response-turn',
    '.model-response',
    '[data-test-id="model-response"]',
    '[data-test-id="model-response-container"]',
    '[data-test-id="model-response-content"]',
    '[data-test-id="response-container"]',
    '[data-response-id]'
  ].join(',')
  const MODEL_BODY_SELS = [
    'message-content',
    '.message-content',
    '[data-test-id="response-content"]',
    '[data-test-id="model-response-content"]',
    '[data-test-id="response-text"]',
    '[data-test-id="message-content"]',
    'response-content',
    '.response-content',
    '.response-container-content',
    '.response-text',
    '.model-response-text',
    '.model-response-content',
    '.markdown-main-panel',
    '.markdown'
  ]
  const USER_QUERY_SEL = [
    'user-query',
    'user-query-content',
    'user-query-element',
    '.user-query',
    '[data-test-id="user-query"]',
    '[data-test-id="user-query-content"]'
  ].join(',')
  const THINKING_SEL = [
    'model-thoughts',
    'thoughts',
    'thoughts-content',
    'thoughts-container',
    'thought-panel',
    'thought-block',
    'thinking',
    'thinking-content',
    'model-thinking',
    'thinking-panel',
    'thinking-block',
    'reasoning',
    'reasoning-content',
    'reasoning-panel',
    'thinking-overlay',
    '[reasoning]',
    '.thoughts',
    '.thoughts-content',
    '.thoughts-container',
    '.thought-panel',
    '.thought-block',
    '.thinking',
    '.thinking-content',
    '.thinking-panel',
    '.thinking-block',
    '.reasoning',
    '.reasoning-content',
    '.reasoning-panel',
    '[data-test-id="thoughts"]',
    '[data-test-id="thoughts-content"]',
    '[data-test-id="thoughts-container"]',
    '[data-test-id="thinking"]',
    '[data-test-id="thinking-content"]',
    '[data-test-id="thinking-panel"]',
    '[data-test-id="reasoning"]',
    '[data-test-id="reasoning-content"]',
    '[data-test-id="model-thoughts"]',
    '[aria-label="thinking" i]',
    '[aria-label="thoughts" i]',
    '[aria-label="reasoning" i]',
    '[aria-label="Show thinking" i]',
    '[aria-label="Hide thinking" i]',
    '[aria-label="Show thoughts" i]',
    '[aria-label="Hide thoughts" i]',
    '[aria-label="思考过程"]',
    '[aria-label="显示思考过程"]',
    '[aria-label="隐藏思考过程"]'
  ].join(',')
  const PENDING_SEL = 'pending-request,pending-response'
  const DOM_SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'CANVAS', 'BUTTON', 'MAT-ICON',
    'THINKING-OVERLAY', 'MESSAGE-ACTIONS', 'ELICITATIONS', 'GEM-POPOVER', 'MAT-MENU'])
  const DOM_BLOCK_TAGS = new Set([...BLOCK_TAGS, 'TD', 'TH', 'DT', 'DD', 'FIGCAPTION', 'HEADER', 'FOOTER', 'MAIN', 'ASIDE', 'NAV'])
  let inFlight = false
  let uploadSession = null
  let activeAsk = null
  const abortMarks = new Map()
  let ownedDraft = null
  let internalEdit = false
  let ownershipListenersBound = false
  const pageUrl = () => String((typeof location !== 'undefined' && location.href) || '')
  const urlMismatch = wantUrl => !!(wantUrl && pageUrl() !== String(wantUrl))

  const visible = e => {
    if (!e || !e.getClientRects) return false
    try {
      if (e.getClientRects().length === 0) return false
      const s = getComputedStyle(e)
      return s.visibility !== 'hidden' && s.display !== 'none'
    } catch (_) {
      return false
    }
  }
  const all = s => Array.from(document.querySelectorAll(s)).filter(visible)
  const sleep = ms => new Promise(r => setTimeout(r, ms))
  const matchesSel = (e, sel) => {
    try { return !!(e && e.matches && e.matches(sel)) } catch (_) { return false }
  }
  const queryAllSafe = (root, sel) => {
    try { return root && root.querySelectorAll ? Array.from(root.querySelectorAll(sel)) : [] } catch (_) { return [] }
  }
  const hasAncestorMatch = (e, sel, stopAt = null) => {
    let n = e ? e.parentNode : null
    while (n && n !== stopAt) {
      if (n.nodeType === 1 && matchesSel(n, sel)) return true
      n = n.parentNode
    }
    return false
  }
  const matchesOrAncestor = (e, sel, stopAt = null) => {
    let n = e
    while (n && n !== stopAt) {
      if (n.nodeType === 1 && matchesSel(n, sel)) return true
      n = n.parentNode
    }
    return false
  }
  const isSemanticHidden = (e, stopAt = null) => {
    let n = e
    while (n && n !== stopAt) {
      if (n.nodeType === 1) {
        const tag = String(n.tagName || '').toUpperCase()
        if (tag === 'TEMPLATE' || tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return true
        if (n.hasAttribute && (n.hasAttribute('hidden') || n.hasAttribute('inert'))) return true
        const aria = n.getAttribute ? n.getAttribute('aria-hidden') : ''
        if (String(aria || '').toLowerCase() === 'true') return true
        try {
          const cs = getComputedStyle(n)
          if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return true
        } catch (_) {}
      }
      n = n.parentNode
    }
    return false
  }
  const isDomExcluded = e => {
    if (!e || e.nodeType !== 1) return false
    const tag = String(e.tagName || '').toUpperCase()
    if (DOM_SKIP_TAGS.has(tag)) return true
    if (e.hasAttribute && (e.hasAttribute('hidden') || e.hasAttribute('inert'))) return true
    const aria = e.getAttribute ? e.getAttribute('aria-hidden') : ''
    if (String(aria || '').toLowerCase() === 'true') return true
    const role = e.getAttribute ? e.getAttribute('role') : ''
    if (String(role || '').toLowerCase() === 'button') return true
    if (matchesSel(e, THINKING_SEL) || matchesSel(e, USER_QUERY_SEL)) return true
    try {
      const cs = getComputedStyle(e)
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return true
    } catch (_) {}
    return false
  }
  const safeDomText = (node, root, atRoot = false) => {
    if (!node) return ''
    if (node.nodeType === 3) return String(node.nodeValue || '').replace(/\u00a0/g, ' ')
    if (node.nodeType !== 1) return ''
    if (!atRoot && isDomExcluded(node)) return ''
    const tag = String(node.tagName || '').toUpperCase()
    if (tag === 'BR') return '\n'
    if (tag === 'PRE') {
      let inner = ''
      for (const ch of Array.from(node.childNodes || [])) inner += safeDomText(ch, root, false)
      return '\n' + inner.replace(/\r\n?/g, '\n') + '\n'
    }
    let out = ''
    for (const ch of Array.from(node.childNodes || [])) out += safeDomText(ch, root, false)
    if (DOM_BLOCK_TAGS.has(tag)) return '\n' + out + '\n'
    return out
  }
  const hasExcludedDescendant = root => {
    const walk = node => {
      for (const ch of Array.from(node.childNodes || [])) {
        if (ch.nodeType !== 1) continue
        if (isDomExcluded(ch) || isSemanticHidden(ch)) return true
        if (walk(ch)) return true
      }
      return false
    }
    return walk(root)
  }
  const extractRenderedText = (el, container, diag) => {
    if (!hasExcludedDescendant(el)) {
      let raw = ''
      try { raw = typeof el.innerText === 'string' ? el.innerText : '' } catch (_) { raw = '' }
      const inner = norm(raw)
      if (inner) {
        diag.extractInner++
        return { text: inner, mode: 'innerText' }
      }
    }
    const s = norm(safeDomText(el, container, true))
    if (s) diag.extractDom++
    else diag.extractEmpty++
    return { text: s, mode: s ? 'dom' : '' }
  }
  const allowedReplyNode = (el, container, diag) => {
    if (!el) return false
    if (isSemanticHidden(el, container)) { diag.bodyExcludedHidden++; return false }
    if (matchesOrAncestor(el, THINKING_SEL, container)) { diag.bodyExcludedThinking++; return false }
    if (matchesOrAncestor(el, USER_QUERY_SEL, container)) { diag.bodyExcludedUser++; return false }
    return true
  }
  const resolveReplyBodies = (container, diag) => {
    for (const sel of MODEL_BODY_SELS) {
      const found = []
      if (matchesSel(container, sel) && allowedReplyNode(container, container, diag)) found.push(container)
      for (const el of queryAllSafe(container, sel)) {
        if (allowedReplyNode(el, container, diag)) found.push(el)
      }
      const uniq = []
      for (const el of found) if (!uniq.includes(el)) uniq.push(el)
      const top = uniq.filter(el => !uniq.some(other => other !== el && other.contains && other.contains(el)))
      if (top.length) {
        diag.bodySelectorHits++
        return { bodies: top, body: top[top.length - 1], source: 'selector' }
      }
    }
    diag.bodyFallback++
    return { bodies: [container], body: container, source: 'container' }
  }
  const collectConversationNodes = diag => {
    const out = []
    const seen = new Set()
    diag.pendingRequestPresent = queryAllSafe(document, 'pending-request').length
    diag.pendingResponsePresent = queryAllSafe(document, 'pending-response').length
    const nodes = queryAllSafe(document, MODEL_CONTAINER_SEL + ',' + USER_QUERY_SEL)
    for (const node of nodes) {
      if (!node || seen.has(node)) continue
      seen.add(node)
      diag.rawNodes++
      const isUser = matchesSel(node, USER_QUERY_SEL)
      const isModel = matchesSel(node, MODEL_CONTAINER_SEL)
      if (!isUser && !isModel) continue
      if (matchesOrAncestor(node, PENDING_SEL)) {
        if (isUser) diag.userExcludedPending++
        else diag.replyExcludedPending++
        continue
      }
      if (isSemanticHidden(node)) { diag.excludedHidden++; continue }
      if (isUser) {
        if (hasAncestorMatch(node, MODEL_CONTAINER_SEL)) { diag.excludedUser++; continue }
        if (hasAncestorMatch(node, USER_QUERY_SEL)) continue
        diag.userQueries++
        out.push({ kind: 'user', node })
        continue
      }
      if (hasAncestorMatch(node, USER_QUERY_SEL)) { diag.excludedUser++; continue }
      if (matchesOrAncestor(node, THINKING_SEL)) { diag.excludedThinking++; continue }
      if (hasAncestorMatch(node, MODEL_CONTAINER_SEL)) { diag.excludedNested++; continue }
      diag.modelContainers++
      const ctag = String(node.tagName || 'unknown').toLowerCase()
      let ctype = ctag
      const dt = node.getAttribute ? node.getAttribute('data-test-id') : null
      if (dt) ctype = ctag + '[' + dt + ']'
      else if (ctag === 'div' || ctag === 'span') {
        const cls = String(node.className || '').trim().split(/\s+/).filter(Boolean)
        if (cls.length) ctype = ctag + '.' + cls.slice(0, 2).join('.')
      }
      diag.containerTypes[ctype] = (diag.containerTypes[ctype] || 0) + 1
      out.push({ kind: 'model', node })
    }
    return out
  }
  const readReplyState = () => {
    const diag = {
      rawNodes: 0, containerTypes: {}, modelContainers: 0, userQueries: 0,
      excludedHidden: 0, excludedThinking: 0, excludedUser: 0, excludedNested: 0,
      pendingRequestPresent: 0, pendingResponsePresent: 0,
      userExcludedPending: 0, replyExcludedPending: 0, isolatedContainerIgnored: 0,
      bodySelectorHits: 0, bodyFallback: 0,
      bodyExcludedHidden: 0, bodyExcludedThinking: 0, bodyExcludedUser: 0,
      extractInner: 0, extractDom: 0, extractEmpty: 0
    }
    const nodes = collectConversationNodes(diag)
    const modelNodes = nodes.filter(x => x.kind === 'model')
    let lastUserPos = -1
    for (let i = 0; i < nodes.length; i++) if (nodes[i].kind === 'user') lastUserPos = i
    const replyNodes = lastUserPos >= 0
      ? nodes.slice(lastUserPos + 1).filter(x => x.kind === 'model')
      : modelNodes
    const records = []
    for (const item of replyNodes) {
      const resolved = resolveReplyBodies(item.node, diag)
      const parts = []
      let mode = ''
      for (const body of resolved.bodies) {
        const ex = extractRenderedText(body, item.node, diag)
        if (ex.text) parts.push(ex.text)
        if (ex.mode) mode = ex.mode
      }
      records.push({
        root: item.node,
        body: resolved.body,
        bodies: resolved.bodies.length,
        source: resolved.source,
        text: parts.join('\n'),
        mode
      })
    }
    let effectiveRecords = records
    const hasRealModelResponse = records.some(r => String(r.root.tagName || '').toUpperCase() === 'MODEL-RESPONSE')
    if (hasRealModelResponse) {
      const filtered = records.filter(r => String(r.root.tagName || '').toUpperCase() !== 'RESPONSE-CONTAINER')
      if (filtered.length) {
        diag.isolatedContainerIgnored += records.length - filtered.length
        effectiveRecords = filtered
      }
    }
    const last = effectiveRecords.length ? effectiveRecords[effectiveRecords.length - 1] : null
    return {
      nodes,
      models: modelNodes.length,
      afterUser: replyNodes.length,
      bodies: effectiveRecords.reduce((sum, r) => sum + r.bodies, 0),
      nonempty: effectiveRecords.filter(r => r.text).length,
      lastRoot: last ? last.root : null,
      lastBody: last ? last.body : null,
      lastText: last ? last.text : '',
      lastEmpty: !!last && !last.text,
      lastSource: last ? last.source : '',
      lastMode: last ? last.mode : '',
      lastContainerTag: last ? String(last.root.tagName || 'unknown').toLowerCase() : '',
      lastBodyTag: last && last.body ? String(last.body.tagName || 'unknown').toLowerCase() : '',
      hasUserAfterModel: nodes.length > 0 && nodes[nodes.length - 1].kind === 'user',
      noModel: modelNodes.length === 0,
      diag,
      records: effectiveRecords
    }
  }

  const norm = s => String(s == null ? '' : s).replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').trim()
  const ZERO_WIDTH_RE = /[\u200B-\u200D\u2060\uFEFF\u180E]/g
  const isDraftEmpty = s => !String(s == null ? '' : s).replace(ZERO_WIDTH_RE, '').trim()
  const draftTextForCompare = s => {
    const t = norm(s)
    return isDraftEmpty(t) ? '' : t
  }

  // Reliable Quill / contenteditable extraction: keep paragraph/block boundaries
  // and <br> line breaks, convert NBSP to normal spaces, and only normalize
  // CRLF + outer whitespace.
  function inlineText(node) {
    if (!node) return ''
    if (node.nodeType === 3) return String(node.nodeValue || '').replace(/\u00a0/g, ' ')
    if (node.nodeType !== 1) return ''
    const tag = node.tagName ? node.tagName.toUpperCase() : ''
    if (tag === 'BR') return '\n'
    if (tag === 'SCRIPT' || tag === 'STYLE') return ''
    let out = ''
    for (const ch of Array.from(node.childNodes || [])) out += inlineText(ch)
    return out
  }
  function serializeBlock(el) {
    const children = Array.from(el.childNodes || [])
    if (children.some(ch => ch.nodeType === 1 && BLOCK_TAGS.has(ch.tagName.toUpperCase()))) {
      return serializeContainer(el)
    }
    let out = ''
    for (const ch of children) out += inlineText(ch)
    if (/^[\n ]*$/.test(out)) return ''
    return out.replace(/\n+$/, '')
  }
  function serializeContainer(el) {
    const blocks = []
    let inline = ''
    for (const ch of Array.from(el.childNodes || [])) {
      if (ch.nodeType === 1 && BLOCK_TAGS.has(ch.tagName.toUpperCase())) {
        if (inline !== '') {
          blocks.push(inline.replace(/\n+$/, ''))
          inline = ''
        }
        blocks.push(serializeBlock(ch))
      } else if (ch.nodeType === 3 || ch.nodeType === 1) {
        inline += inlineText(ch)
      }
    }
    if (inline !== '') blocks.push(inline.replace(/\n+$/, ''))
    return blocks.join('\n')
  }
  const editorText = box => {
    if (!box) return ''
    let raw = ''
    try {
      raw = serializeContainer(box)
    } catch (_) {
      raw = box.innerText || box.textContent || ''
    }
    return norm(raw)
  }
  const isEditableBox = box => {
    if (!box || !box.getAttribute) return false
    if (isDisabled(box)) return false
    const ce = box.getAttribute('contenteditable')
    if (ce !== null) {
      const v = String(ce).toLowerCase()
      return v === '' || v === 'true' || v === 'plaintext-only'
    }
    return !!box.isContentEditable
  }
  const clearBoxChildren = box => {
    if (!box) return false
    if (typeof box.removeChild === 'function') {
      while (box.firstChild) box.removeChild(box.firstChild)
      return true
    }
    if (Array.isArray(box.childNodes)) {
      box.childNodes.length = 0
      return true
    }
    return false
  }
  const insertPlainTextFallback = (box, rawPrompt) => {
    if (!isEditableBox(box)) return false
    if (!isDraftEmpty(editorText(box))) return false
    const doc = box.ownerDocument || document
    if (!doc || typeof doc.createElement !== 'function' || typeof doc.createTextNode !== 'function' ||
        typeof box.appendChild !== 'function') return false
    if (!clearBoxChildren(box)) return false
    const lines = String(rawPrompt == null ? '' : rawPrompt).replace(/\r\n?/g, '\n').split('\n')
    try {
      for (const line of lines) {
        const p = doc.createElement('p')
        if (line === '') p.appendChild(doc.createElement('br'))
        else p.appendChild(doc.createTextNode(line))
        box.appendChild(p)
      }
      try {
        box.dispatchEvent(new Event('input', { bubbles: true }))
      } catch (_) {}
      return true
    } catch (_) {
      try { clearBoxChildren(box) } catch (_) {}
      return false
    }
  }
  const insertPromptText = (box, rawPrompt, want) => {
    if (!box) return { ok: false, reason: 'no_box' }
    if (!isEditableBox(box)) return { ok: false, reason: 'not_editable' }
    const before = draftTextForCompare(editorText(box))
    if (before === want) return { ok: true, mode: 'already', changed: false }
    if (before !== '') return { ok: false, reason: 'draft' }
    try {
      if (!document.hidden && document.activeElement !== box && typeof box.focus === 'function') box.focus()
      if (typeof document.execCommand === 'function') {
        try { document.execCommand('insertText', false, rawPrompt) } catch (_) {}
      }
    } catch (_) {}
    // Always verify real editor state first; execCommand may report false while
    // the editor already synchronized, and must not be inserted twice.
    if (draftTextForCompare(editorText(box)) === want) return { ok: true, mode: 'exec', changed: true }
    if (!isDraftEmpty(editorText(box))) return { ok: false, reason: 'desync' }
    // Fallback only for an empty, editable target; plain DOM paragraphs/BR are
    // compatible with Quill extraction and never rely on focus/window APIs.
    const ok = insertPlainTextFallback(box, rawPrompt)
    if (ok && draftTextForCompare(editorText(box)) === want) return { ok: true, mode: 'dom', changed: true }
    if (!isDraftEmpty(editorText(box))) {
      try { clearBoxChildren(box) } catch (_) {}
    }
    return { ok: false, reason: 'failed' }
  }
  const revokeOwnership = () => { ownedDraft = null }
  const onOwnershipUserEdit = e => {
    if (!ownedDraft || internalEdit) return
    const box = ownedDraft.box
    const target = e && e.target
    if (target === box || (box && box.contains && box.contains(target))) revokeOwnership()
  }
  const bindOwnershipListeners = () => {
    if (ownershipListenersBound || !document || typeof document.addEventListener !== 'function') return
    ownershipListenersBound = true
    for (const type of ['beforeinput', 'input', 'compositionstart', 'paste', 'cut', 'drop', 'keydown']) {
      try { document.addEventListener(type, onOwnershipUserEdit, true) } catch (_) {}
    }
  }
  const registerOwnership = (box, text) => {
    if (!box || !text) return
    ownedDraft = { box, doc: document, url: pageUrl(), text }
    bindOwnershipListeners()
  }
  const inspectOwnership = st => {
    if (!st || !st.box) {
      if (ownedDraft) ownedDraft = null
      return { source: 'empty', owned: false }
    }
    const cur = draftTextForCompare(st.draft)
    if (!cur) {
      if (ownedDraft && (ownedDraft.box === st.box || !ownedDraft.box || ownedDraft.box.isConnected === false)) ownedDraft = null
      return { source: 'empty', owned: false }
    }
    if (!ownedDraft) return { source: 'unknown', owned: false }
    const rec = ownedDraft
    const boxAlive = !('isConnected' in rec.box) || rec.box.isConnected !== false
    if (rec.doc !== document || rec.url !== pageUrl() || urlMismatch(rec.url) ||
        rec.box !== st.box || !boxAlive || cur !== rec.text) {
      ownedDraft = null
      return { source: 'unknown', owned: false }
    }
    return { source: 'owned', owned: true }
  }
  const clearOwnedDraftIfSafe = () => {
    const st = readState()
    const info = inspectOwnership(st)
    if (info.source !== 'owned' || !ownedDraft) return { cleared: false, source: info.source }
    const rec = ownedDraft
    const box = rec.box
    if (rec.doc !== document || rec.url !== pageUrl() || rec.box !== st.box ||
        draftTextForCompare(st.draft) !== rec.text || !isEditableBox(box)) {
      return { cleared: false, source: inspectOwnership(st).source }
    }
    internalEdit = true
    let ok = false
    try {
      if (clearBoxChildren(box)) {
        try { box.dispatchEvent(new Event('input', { bubbles: true })) } catch (_) {}
        ok = isDraftEmpty(editorText(box))
      }
    } catch (_) {
      ok = false
    }
    internalEdit = false
    if (ok) {
      ownedDraft = null
      return { cleared: true, source: 'owned' }
    }
    const after = draftTextForCompare(editorText(box))
    if (after !== rec.text) ownedDraft = null
    return { cleared: false, source: after === rec.text ? 'owned' : 'unknown' }
  }
  const recheckOwnedBeforeOperation = () => {
    const st = readState()
    const info = inspectOwnership(st)
    if (info.source === 'owned') {
      const res = clearOwnedDraftIfSafe()
      return res.cleared ? { source: 'cleared', owned: false } : res
    }
    return info
  }
  async function clearDraft(raw, opts = {}) {
    if (urlMismatch(opts.sessionUrl)) throw Error('目标标签页已导航或会话已切换，未清理草稿。')
    if (inFlight || uploadSession) throw Error('已有发送/上传任务进行中，请稍候清理草稿。')
    let p = {}
    if (raw != null && String(raw).trim() !== '') {
      try { p = JSON.parse(String(raw)) } catch (_) { throw Error('清理请求格式错误。') }
    }
    const confirm = !!(p && p.confirm === true)
    if (location.origin !== 'https://gemini.google.com') throw Error('页面已更改')
    const st = readState()
    if (st.signedOut || !st.signedIn) throw Error('请先确认已登录 Gemini 账号，未清理草稿。')
    if (!st.box) throw Error('未找到输入框，未清理草稿。')
    if (!isEditableBox(st.box)) throw Error('输入框不可编辑，未清理草稿。')
    if (isDraftEmpty(st.draft)) {
      if (ownedDraft) ownedDraft = null
      return JSON.stringify({ ok: true, cleared: false, reason: 'empty', message: '草稿为空，未执行清理。' })
    }
    let info = inspectOwnership(st)
    if (info.source !== 'owned' && !confirm) {
      throw Error('草稿不是本扩展插入或已被修改/来源未知（含手写、粘贴、编辑后或刷新前遗留）。需用户明确授权后设置 confirm=true 才能清空；未清理。')
    }
    const box = st.box
    // Recheck immediately before clearing, including navigation/session lock.
    const check = readState()
    if (urlMismatch(opts.sessionUrl) || check.box !== box) {
      throw Error('目标标签页已导航或会话已切换，未清理草稿。')
    }
    if (isDraftEmpty(check.draft)) {
      return JSON.stringify({ ok: true, cleared: false, reason: 'empty', message: '草稿为空，未执行清理。' })
    }
    const reInfo = inspectOwnership(check)
    if (reInfo.source !== 'owned' && !confirm) {
      throw Error('草稿来源已变化（非本扩展插入/来源未知）。需用户明确授权后设置 confirm=true 才能清空；未清理。')
    }
    const wasOwned = reInfo.source === 'owned'
    internalEdit = true
    let ok = false
    try {
      if (clearBoxChildren(box)) {
        try { box.dispatchEvent(new Event('input', { bubbles: true })) } catch (_) {}
        ok = isDraftEmpty(editorText(box)) && !urlMismatch(opts.sessionUrl)
      }
    } catch (_) {
      ok = false
    }
    internalEdit = false
    if (!ok) throw Error('清空草稿失败或结果未确认，请检查当前输入框。')
    ownedDraft = null
    return JSON.stringify({
      ok: true,
      cleared: true,
      source: wasOwned ? 'owned' : 'confirmed_unknown',
      message: wasOwned ? '已清空本扩展插入的未发送草稿；未发送消息。' : '已按确认清空草稿；未发送消息。'
    })
  }

  const labelOf = e => {
    if (!e) return ''
    return String((e.getAttribute && e.getAttribute('aria-label')) || e.innerText || e.title || '').trim()
  }
  const button = re => all('button,[role=button],a').find(e => re.test(labelOf(e)))
  const stopped = () => button(STOP_RE)
  const signedOut = () => button(SIGN_IN_RE)
  const signedIn = () => all('[aria-label*="Google Account" i],[aria-label*="Google 账号"],[aria-label*="Google 帳戶"],[aria-label*="Google 帐号"],a[href*="SignOutOptions"]').length > 0

  const isSendButton = e => {
    if (!e) return false
    const labels = [
      String((e.getAttribute && e.getAttribute('aria-label')) || '').trim(),
      String(e.innerText || '').trim(),
      String(e.title || '').trim()
    ]
    if (labels.some(x => x && SEND_RE.test(x))) return true
    try {
      if (e.matches && e.matches('button.send-button')) return true
    } catch (_) {}
    return false
  }
  const isDisabled = e => {
    if (!e) return true
    if (e.disabled === true) return true
    if (e.getAttribute && e.getAttribute('aria-disabled') === 'true') return true
    if (e.hasAttribute && e.hasAttribute('disabled')) return true
    try {
      if (e.matches && e.matches(':disabled')) return true
    } catch (_) {}
    return false
  }
  const findSend = () => {
    const candidates = all('button,[role=button],a').filter(isSendButton)
    if (!candidates.length) return null
    return candidates.find(e => !isDisabled(e)) || candidates[0]
  }

  const hasAttachments = () => {
    if (Array.from(document.querySelectorAll('input[type=file]')).some(e => e.files && e.files.length > 0)) return true
    return all('uploader-file-preview,attachment-preview,[aria-label*="Remove file" i],[aria-label*="Remove attachment" i],[aria-label*="移除文件"],[aria-label*="移除檔案"]').length > 0
  }
  let lastCompletionMode = ''
  const ACTION_LABEL_RE = /(复制|答得好|答得不好|重做|copy|good response|bad response|regenerate|thumbs? up|thumbs? down)/i
  const BUSY_SEL = '[role=progressbar],mat-progress-spinner,progress,[aria-busy="true"],[data-test-id*="loading" i]'
  const IMAGE_SEL = 'generated-image img, generated-image-container img, img.image, img[src*="googleusercontent.com"]'
  const decodedImages = new WeakSet()
  const replyImages = root => {
    if (!root) return []
    const raw = queryAllSafe(root, IMAGE_SEL)
    const out = []
    const seen = new Set()
    for (const img of raw) {
      if (!img || seen.has(img)) continue
      if (img.complete && img.naturalWidth > 0 && img.naturalWidth < 256 && !matchesOrAncestor(img, "generated-image,generated-image-container", root)) continue
      if (matchesOrAncestor(img, USER_QUERY_SEL, root)) continue
      if (matchesOrAncestor(img, THINKING_SEL, root)) continue
      if (isSemanticHidden(img, root)) continue
      seen.add(img)
      out.push(img)
    }
    return out
  }
  const imageLoaded = img => !!(img && img.complete && Number(img.naturalWidth) >= 256)
  const replyImageState = root => {
    const imgs = replyImages(root)
    let loaded = 0
    let pending = 0
    for (const img of imgs) {
      if (imageLoaded(img)) loaded++
      else pending++
    }
    return { total: imgs.length, loaded, pending, imagePending: pending > 0, imgs }
  }
  const decodeImageOnce = img => {
    if (!img || decodedImages.has(img) || typeof img.decode !== 'function') return
    decodedImages.add(img)
    try {
      const p = img.decode()
      if (p && typeof p.then === 'function') p.then(() => {}, () => {})
      else if (p && typeof p.catch === 'function') p.catch(() => {})
    } catch (_) {}
  }
  const promotePendingImages = imgs => {
    for (const img of imgs || []) {
      if (imageLoaded(img)) continue
      try { if (typeof img.setAttribute === 'function') img.setAttribute('loading', 'eager') } catch (_) {}
      try { img.loading = 'eager' } catch (_) {}
      try { if (typeof img.setAttribute === 'function') img.setAttribute('fetchpriority', 'high') } catch (_) {}
      try { img.fetchPriority = 'high' } catch (_) {}
      decodeImageOnce(img)
    }
  }
  const textSignature = s => {
    let h = 2166136261
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i)
      h = Math.imul(h, 16777619)
    }
    return s.length + ':' + (h >>> 0).toString(16)
  }
  const hasCompletedActions = root => {
    if (!root) return false
    const custom = queryAllSafe(root, 'copy-button,thumb-up-button,thumb-down-button,regenerate-button')
    if (custom.some(e => !isSemanticHidden(e))) return true
    const banners = queryAllSafe(root, 'message-actions')
    if (banners.some(e => !isSemanticHidden(e) && queryAllSafe(e, 'button,[role=button]').length > 0)) return true
    return queryAllSafe(root, 'button,[role=button]').some(b =>
      !isSemanticHidden(b) && ACTION_LABEL_RE.test(labelOf(b)))
  }
  const hasBusyIndicator = root => {
    if (!root) return false
    if (queryAllSafe(root, BUSY_SEL).some(e => !isSemanticHidden(e))) return true
    const overlays = queryAllSafe(root, 'thinking-overlay')
    return overlays.some(el => !isSemanticHidden(el) &&
      ((el.textContent || '').trim().length > 0 || (el.children && el.children.length > 0)))
  }
  const completionGateInfo = (state, rawStop) => {
    const root = state ? state.lastRoot : null
    const textReady = !!(state && state.lastText) || !!(root && replyImageState(root).loaded)
    const actions = !!(root && textReady && hasCompletedActions(root))
    const busy = !!(root && hasBusyIndicator(root))
    const imagePending = !!(root && replyImageState(root).imagePending)
    const pendingGhost = !!document.hidden || !!(state && state.diag && state.diag.pendingRequestPresent > 0)
    const stopStaleSuspected = !!(rawStop && textReady && actions && !busy && !imagePending && pendingGhost)
    return { rawStop: !!rawStop, textReady, actions, busy, imagePending, pendingGhost, stopStaleSuspected }
  }

  const readState = () => {
    const box = all(BOX_SEL)[0] || null
    const draft = editorText(box)
    const send = findSend()
    const so = !!signedOut()
    const si = signedIn()
    const attachments = hasAttachments()
    const hidden = !!document.hidden
    const rawStopPresent = !!stopped()
    let generating = rawStopPresent
    let stopStaleSuspected = false
    if (rawStopPresent) {
      const reply = readReplyState()
      const gate = completionGateInfo(reply, rawStopPresent)
      stopStaleSuspected = gate.stopStaleSuspected
      if (stopStaleSuspected) generating = false
    }
    return {
      box,
      draft,
      send,
      sendDisabled: send ? isDisabled(send) : true,
      signedOut: so,
      signedIn: si,
      attachments,
      hidden,
      generating,
      rawStopPresent,
      stopStaleSuspected
    }
  }

  const ready = (st, want) => !!(
    st.box && st.signedIn && !st.signedOut && !st.generating && !st.attachments &&
    st.send && !st.sendDisabled && draftTextForCompare(st.draft) === want
  )

  const failReason = (st, want, timedOut) => {
    if (!st.box) return '未找到输入框，未点击发送。'
    if (st.signedOut || !st.signedIn) return '请先确认已登录 Gemini 账号，未点击发送。'
    if (st.generating) return '正在生成回复，未点击发送。'
    if (st.attachments) return '检测到附件，未点击发送。'
    if (!st.send) return '未找到可用的发送按钮，未点击发送。'
    if (st.sendDisabled) return '发送按钮不可用，未点击发送。'
    if (draftTextForCompare(st.draft) !== want) return '输入框文本未与本次内容同步一致，未点击发送。'
    return timedOut ? '等待发送按钮就绪超时，未点击发送。' : '发送条件未满足，未点击发送。'
  }

  // --- Video upload (chunked from local MCP server; bytes buffered only in memory) ---
  const parseUploadPayload = raw => {
    if (typeof raw !== 'string' || raw.length > 280000) throw Error('上传数据格式无效。')
    let p
    try {
      p = JSON.parse(raw)
    } catch (_) {
      throw Error('上传数据格式无效。')
    }
    if (!p || typeof p !== 'object') throw Error('上传数据格式无效。')
    return p
  }
  const validUploadId = id => typeof id === 'string' && /^[A-Za-z0-9_.-]{1,128}$/.test(id)
  const fileTypes={png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',txt:'text/plain',pdf:'application/pdf',mp4:'video/mp4'}
  const mime=name=>fileTypes[name.split('.').pop().toLowerCase()]
  const validateUploadFiles = (files, refs=false) => {
    if (!Array.isArray(files) || files.length < 1 || files.length > (refs ? 8 : MAX_UPLOAD_FILES)) {
      throw Error('一次仅支持上传 1-2 个视频。')
    }
    const out = []
    const seen = new Set()
    let total = 0
    for (const f of files) {
      if (!f || typeof f.name !== 'string' || !f.name || f.name.length > 255 ||
          /[\\/\0]/.test(f.name) || !(refs ? /\.(png|jpe?g|webp|txt|pdf|mp4)$/i : /\.mp4$/i).test(f.name)) {
        throw Error('视频文件信息无效。')
      }
      if (!Number.isInteger(f.size) || f.size <= 0 || f.size > MAX_VIDEO_BYTES) {
        throw Error('视频文件大小超出限制。')
      }
      if (typeof f.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(f.sha256)) {
        throw Error('视频校验信息无效。')
      }
      const key = f.name.toLowerCase()
      if (seen.has(key)) throw Error('视频文件名重复。')
      seen.add(key)
      total += f.size
      if (total > MAX_TOTAL_BYTES) throw Error('视频总大小超出限制。')
      out.push({ name: f.name, size: f.size, sha256: f.sha256 })
    }
    return out
  }
  const clearUploadTimer = session => {
    if (session && session.timer) {
      clearTimeout(session.timer)
      session.timer = null
    }
  }
  const dropUploadSession = session => {
    if (!session) return
    clearUploadTimer(session)
    if (uploadSession === session) uploadSession = null
  }
  const armUploadTimer = session => {
    clearUploadTimer(session)
    session.timer = setTimeout(() => {
      if (uploadSession === session) uploadSession = null
    }, UPLOAD_SESSION_TIMEOUT_MS)
  }
  const uploadAllowed = () => {
    const st = readState()
    if (!st.box) throw Error('未找到输入框，禁止上传。')
    if (st.signedOut || !st.signedIn) throw Error('请先确认已登录 Gemini 账号，禁止上传。')
    if (st.generating) throw Error('正在生成回复，禁止上传。')
    if (st.attachments) throw Error('页面已有附件，禁止上传。')
    if (!isDraftEmpty(st.draft)) throw Error('输入框已有草稿，禁止上传。')
    return st
  }
  const uploadContextError = session => {
    if (!session) return '上传会话不存在或已超时，请重新开始。'
    if (session.cancelReason) return session.cancelReason
    if (urlMismatch(session.sessionUrl)) return '目标标签页已导航或会话已切换，上传已中止。'
    return ''
  }
  const attachmentElements = () => {
    const previews = all(UPLOAD_PREVIEW_SEL)
    if (previews.length) return previews
    return all(UPLOAD_REMOVE_SEL)
  }
  const attachmentText = el => {
    if (!el) return ''
    return String((el.innerText || '') + ' ' + (el.textContent || '') + ' ' +
      ((el.getAttribute && el.getAttribute('aria-label')) || '') + ' ' + (el.title || '')).trim()
  }
  const uploadAttachmentState = names => {
    const count = attachmentElements().length
    if (all(UPLOADING_SEL).length) return { busy: true, exactMatch: false, count, signature: '' }
    const els = attachmentElements()
    const texts = els.map(attachmentText)
    if (els.length !== names.length) {
      return { busy: false, exactMatch: false, count: els.length, signature: texts.join('|') }
    }
    if (texts.some(t => t.length > 0)) {
      const lower = texts.map(t => t.toLowerCase())
      const matched = names.every(name => {
        const n = name.toLowerCase()
        const stem = n.replace(/\.[^.]+$/i, '')
        return lower.some(t => t.includes(n) || (stem.length >= 3 && t.includes(stem)))
      })
      if (!matched) return { busy: false, exactMatch: false, nameMismatch: true, count: els.length, signature: texts.join('|') }
    }
    return { busy: false, exactMatch: true, count: els.length, signature: texts.join('|') }
  }
  const findUploadInput = files => {
    const inputs = Array.from(document.querySelectorAll('input[type=file]'))
    if (!inputs.length) return null
    const score = input => {
      const accept = String((input.getAttribute && input.getAttribute('accept')) || '').toLowerCase()
      let s = 0
      if (files.every(f=>accept.includes(f.type)||accept.includes(f.type.split('/')[0]+'/*')||accept.includes('.'+f.name.split('.').pop().toLowerCase()))) s += 4
      else if (accept === '' || accept === '*/*') s += 1
      if (input.multiple) s += 1
      return s
    }
    inputs.sort((a, b) => score(b) - score(a))
    return inputs[0]
  }
  const setInputFiles = (input, files) => {
    let dt
    try {
      dt = new DataTransfer()
    } catch (_) {
      throw Error('无法设置上传文件。')
    }
    for (const f of files) {
      try { dt.items.add(f) } catch (_) { throw Error('无法设置上传文件。') }
    }
    try {
      input.files = dt.files
    } catch (_) {
      try {
        Object.defineProperty(input, 'files', { value: dt.files, configurable: true })
      } catch (_) {
        throw Error('无法设置上传文件。')
      }
    }
    try { input.dispatchEvent(new Event('input', { bubbles: true })) } catch (_) {}
    try { input.dispatchEvent(new Event('change', { bubbles: true })) } catch (_) {}
  }
  const cleanupFailedUpload = input => {
    if (!input) return
    try {
      const dt = new DataTransfer()
      try {
        input.files = dt.files
      } catch (_) {
        try { Object.defineProperty(input, 'files', { value: dt.files, configurable: true }) } catch (_) {}
      }
    } catch (_) {}
    for (const btn of all(UPLOAD_REMOVE_SEL)) {
      try { btn.click() } catch (_) {}
    }
  }
  const verifyUploadSha = async (bytes, expected) => {
    try {
      if (!globalThis.crypto || !globalThis.crypto.subtle) return
      const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes)
      const hex = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
      if (hex !== expected) throw Error('视频数据校验失败。')
    } catch (e) {
      if (e && e.message === '视频数据校验失败。') throw e
    }
  }
  const waitForUploadsComplete = async (session, names) => {
    const deadline = Date.now() + UPLOAD_WAIT_MS
    let stable = 0
    let lastSig = ''
    let mismatchSince = 0
    while (true) {
      const ctxErr = uploadContextError(session)
      if (ctxErr) throw Error(ctxErr)
      const st = readState()
      if (st.signedOut || !st.signedIn) throw Error('请先确认已登录 Gemini 账号，上传已中止。')
      if (st.generating) throw Error('正在生成回复，上传已中止。')
      const att = uploadAttachmentState(names)
      if (!att.busy && att.exactMatch) {
        mismatchSince = 0
        if (att.signature === lastSig) stable++
        else {
          lastSig = att.signature
          stable = 1
        }
        if (stable >= 2) return att
      } else {
        stable = 0
        if (!att.busy && att.nameMismatch && att.count === names.length) {
          if (!mismatchSince) mismatchSince = Date.now()
          if (Date.now() - mismatchSince > 1500) throw Error('视频附件与本批文件不一致，未发送。')
        } else {
          mismatchSince = 0
        }
      }
      if (Date.now() >= deadline) throw Error('等待视频上传完成超时，未发送。')
      await sleep(POLL_MS)
    }
  }
  const uploadReady = (st, want, att) => !!(
    st.box && st.signedIn && !st.signedOut && !st.generating &&
    st.send && !st.sendDisabled && draftTextForCompare(st.draft) === want && att && att.exactMatch && !att.busy
  )
  const uploadFailReason = (st, want, att, timedOut) => {
    if (!st.box) return '未找到输入框，未发送。'
    if (st.signedOut || !st.signedIn) return '请先确认已登录 Gemini 账号，未发送。'
    if (st.generating) return '正在生成回复，未发送。'
    if (!att || !att.exactMatch) {
      return att && att.nameMismatch
        ? '视频附件与本批文件不一致，未发送。'
        : '视频附件未全部上传完成，未发送。'
    }
    if (draftTextForCompare(st.draft) !== want) return '输入框文本未与本次内容同步一致，未发送。'
    if (!st.send) return '未找到可用的发送按钮，未发送。'
    if (st.sendDisabled) return '发送按钮不可用，未发送。'
    return timedOut ? '等待视频/发送按钮就绪超时，未发送。' : '发送条件未满足，未发送。'
  }

  async function uploadVideoBegin(raw, opts = {}) {
    const p = parseUploadPayload(raw)
    if (!validUploadId(p.uploadId)) throw Error('上传会话标识无效。')
    if (abortMarks.has(p.uploadId)) {
      const reason = abortMarks.get(p.uploadId)
      abortMarks.delete(p.uploadId)
      throw Error(reason)
    }
    const files = validateUploadFiles(p.files,p.refs===true)
    if (uploadSession) throw Error('已有视频上传会话进行中，禁止并发上传。')
    if (urlMismatch(opts.sessionUrl)) throw Error('目标标签页已导航或会话已切换，禁止上传。')
    recheckOwnedBeforeOperation()
    uploadAllowed()
    const session = {
      id: p.uploadId,
      files,
      chunks: files.map(() => []),
      received: files.map(() => 0),
      timer: null,
      state: 'receiving',
      sessionUrl: opts.sessionUrl ? String(opts.sessionUrl) : pageUrl(),
      cancelReason: ''
    }
    uploadSession = session
    armUploadTimer(session)
    return JSON.stringify({
      ok: true,
      uploadId: session.id,
      fileCount: files.length,
      totalBytes: files.reduce((sum, f) => sum + f.size, 0)
    })
  }

  async function uploadVideoChunk(raw) {
    const p = parseUploadPayload(raw)
    const session = uploadSession
    if (!session) throw Error('上传会话不存在或已超时，请重新开始。')
    const ctxErr = uploadContextError(session)
    if (ctxErr) throw Error(ctxErr)
    if (p.uploadId !== session.id) throw Error('上传会话不匹配。')
    if (session.state !== 'receiving') throw Error('上传会话状态异常。')
    if (!Number.isInteger(p.file) || p.file < 0 || p.file >= session.files.length) throw Error('上传分块文件序号无效。')
    if (!Number.isInteger(p.index) || !Number.isInteger(p.total) || p.index < 0) throw Error('上传分块序号无效。')
    const meta = session.files[p.file]
    const total = Math.ceil(meta.size / UPLOAD_CHUNK_BYTES)
    if (p.total !== total) throw Error('上传分块数量不匹配。')
    if (p.index !== session.chunks[p.file].length) throw Error('上传分块顺序错误。')
    if (typeof p.data !== 'string' || p.data.length < 1 || p.data.length > 200000 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(p.data)) {
      throw Error('上传分块数据格式无效。')
    }
    let bin
    try {
      bin = atob(p.data)
    } catch (_) {
      throw Error('上传分块解码失败。')
    }
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    const expected = p.index === total - 1 ? meta.size - p.index * UPLOAD_CHUNK_BYTES : UPLOAD_CHUNK_BYTES
    if (bytes.length !== expected) throw Error('上传分块长度不匹配。')
    if (session.received[p.file] + bytes.length > meta.size) throw Error('视频数据超出声明大小。')
    session.chunks[p.file].push(bytes)
    session.received[p.file] += bytes.length
    armUploadTimer(session)
    return JSON.stringify({
      ok: true,
      uploadId: session.id,
      file: p.file,
      index: p.index,
      bytes: bytes.length,
      received: session.received[p.file]
    })
  }

  async function uploadVideoAbort(raw) {
    const p = parseUploadPayload(raw)
    if (uploadSession) {
      if (p.uploadId && p.uploadId !== uploadSession.id) throw Error('上传会话不匹配。')
      uploadSession.cancelReason = uploadSession.cancelReason || '上传已中止。'
      dropUploadSession(uploadSession)
    }
    return JSON.stringify({ ok: true, aborted: true })
  }

  async function uploadVideoFinish(raw, opts = {}) {
    const p = parseUploadPayload(raw)
    const session = uploadSession
    if (!session) throw Error('上传会话不存在或已超时。')
    if (!validUploadId(p.uploadId) || p.uploadId !== session.id) throw Error('上传会话不匹配。')
    let ctxErr = uploadContextError(session)
    if (ctxErr) throw Error(ctxErr)
    if (urlMismatch(opts.sessionUrl)) throw Error('目标标签页已导航或会话已切换，上传已中止。')
    recheckOwnedBeforeOperation()
    if (session.state !== 'receiving') throw Error('上传会话状态异常。')
    const shouldSend = p.send === true
    if (shouldSend && (typeof p.prompt !== 'string' || !p.prompt.trim() || isDraftEmpty(p.prompt))) {
      throw Error('send=true 时必须提供分析 prompt。')
    }
    if (typeof p.prompt === 'string' && p.prompt.length > 32000) throw Error('prompt 过长。')
    for (let i = 0; i < session.files.length; i++) {
      if (session.received[i] !== session.files[i].size) {
        throw Error('视频分块未完整接收，禁止上传/发送。')
      }
    }
    session.state = 'finalizing'
    armUploadTimer(session)
    let inputRef = null
    let uploadComplete = false
    let ownedThisCall = false
    let clickAttempted = false
    try {
      const files = []
      for (let i = 0; i < session.files.length; i++) {
        const meta = session.files[i]
        const merged = new Uint8Array(meta.size)
        let off = 0
        for (const ch of session.chunks[i]) {
          if (off + ch.length > meta.size) throw Error('视频分块超出声明大小。')
          merged.set(ch, off)
          off += ch.length
        }
        if (off !== meta.size) throw Error('视频分块长度不完整。')
        await verifyUploadSha(merged, meta.sha256)
        let file
        try {
          file = new File([merged], meta.name, { type: mime(meta.name), lastModified: Date.now() })
        } catch (_) {
          throw Error('无法重建视频文件。')
        }
        if (!file || file.name !== meta.name || file.size !== meta.size) throw Error('重建视频文件校验失败。')
        files.push(file)
      }
      ctxErr = uploadContextError(session)
      if (ctxErr) throw Error(ctxErr)
      uploadAllowed()
      const input = findUploadInput(files)
      if (!input) throw Error('未找到文件上传输入框，未上传。')
      inputRef = input
      const names = files.map(f => f.name)
      let batchOk = false
      try {
        setInputFiles(input, files)
        batchOk = true
      } catch (_) {
        batchOk = false
      }
      const assigned = input.files && typeof input.files.length === 'number' ? input.files.length : 0
      if (!batchOk || (files.length > 1 && assigned !== files.length)) {
        if (files.length === 1) throw Error('无法设置上传文件，未上传。')
        for (const f of files) {
          ctxErr = uploadContextError(session)
          if (ctxErr) throw Error(ctxErr)
          setInputFiles(input, [f])
          await sleep(200)
        }
      }
      await waitForUploadsComplete(session, names)
      uploadComplete = true
      if (!shouldSend) {
        if(files.some(f=>mime(f.name)!=='video/mp4'))return '参考资料已上传，未发送消息。'
        return '视频已上传（' + files.length + ' 个 MP4），等待用户确认；未发送消息，也未填写分析 prompt。'
      }
      const prompt = String(p.prompt)
      const want = norm(prompt)
      ctxErr = uploadContextError(session)
      if (ctxErr) throw Error(ctxErr)
      let st = readState()
      if (!st.box) throw Error('未找到输入框，未发送。')
      if (!isDraftEmpty(st.draft)) throw Error('输入框已有草稿，未发送。')
      const filled = insertPromptText(st.box, prompt, want)
      if (!filled.ok) throw Error('无法填写输入框，未发送。')
      if (filled.changed) {
        registerOwnership(st.box, want)
        ownedThisCall = true
      }
      const deadline = Date.now() + WAIT_SEND_MS
      st = readState()
      while (!uploadReady(st, want, uploadAttachmentState(names))) {
        ctxErr = uploadContextError(session)
        if (ctxErr) throw Error(ctxErr)
        const att = uploadAttachmentState(names)
        if (st.signedOut || !st.signedIn || st.generating) {
          throw Error(uploadFailReason(st, want, att, false))
        }
        if (Date.now() >= deadline) throw Error(uploadFailReason(st, want, att, true))
        await sleep(POLL_MS)
        st = readState()
      }
      ctxErr = uploadContextError(session)
      if (ctxErr) throw Error(ctxErr)
      const finalSt = readState()
      const finalAtt = uploadAttachmentState(names)
      if (!uploadReady(finalSt, want, finalAtt)) throw Error(uploadFailReason(finalSt, want, finalAtt, false))
      ctxErr = uploadContextError(session)
      if (ctxErr) throw Error(ctxErr)
      clickAttempted = true
      revokeOwnership()
      ownedThisCall = false
      try {
        finalSt.send.click()
      } catch (_) {
        throw Error('点击发送按钮失败，未确认发送。')
      }
      if(files.some(f=>mime(f.name)!=='video/mp4'))return '参考资料已上传并点击发送一次。'
      return '已上传 ' + files.length + ' 个视频并连同分析 prompt 点击发送一次；请用 gemini_read 获取回复，勿重复发送。'
    } catch (e) {
      if (!clickAttempted && ownedThisCall) {
        clearOwnedDraftIfSafe()
        ownedThisCall = false
      }
      if (!uploadComplete && inputRef) cleanupFailedUpload(inputRef)
      throw e
    } finally {
      abortMarks.delete(session.id)
      dropUploadSession(session)
    }
  }

  async function ask(rawPrompt, opts = {}) {
    if (inFlight) throw Error('已有发送任务进行中，请勿并发或重复发送。')
    inFlight = true
    const askState = {
      id: opts.sessionId ? String(opts.sessionId) : ('ask-' + Date.now() + '-' + Math.random()),
      reason: '',
      sessionUrl: opts.sessionUrl ? String(opts.sessionUrl) : pageUrl()
    }
    if (abortMarks.has(askState.id)) {
      const reason = abortMarks.get(askState.id)
      abortMarks.delete(askState.id)
      inFlight = false
      throw Error(reason)
    }
    activeAsk = askState
    const ctxError = () => askState.reason || (urlMismatch(askState.sessionUrl)
      ? '目标标签页已导航或会话已切换，未点击发送。'
      : '')
    let ownedThisCall = false
    let clickAttempted = false
    try {
      const prompt = String(rawPrompt == null ? '' : rawPrompt)
      const want = norm(prompt)
      if (!want || isDraftEmpty(want)) throw Error('内容为空，未点击发送。')
      let ctxErr = ctxError()
      if (ctxErr) throw Error(ctxErr)
      recheckOwnedBeforeOperation()
      let st = readState()
      if (!st.box) throw Error('未找到输入框，未点击发送。')
      if (st.signedOut || !st.signedIn) throw Error('请先确认已登录 Gemini 账号，未点击发送。')
      if (st.generating) throw Error('正在生成回复，未点击发送。')
      if (st.attachments) throw Error('检测到附件，未点击发送。')

      if (!isDraftEmpty(st.draft)) {
        // Never overwrite an existing draft: only reuse exact normalized match.
        if (draftTextForCompare(st.draft) !== want) throw Error('输入框已有其他草稿，已取消发送以免覆盖。')
      } else {
        ctxErr = ctxError()
        if (ctxErr) throw Error(ctxErr)
        const filled = insertPromptText(st.box, prompt, want)
        if (!filled.ok) throw Error('无法填写输入框，未点击发送。')
        if (filled.changed) {
          registerOwnership(st.box, want)
          ownedThisCall = true
        }
      }

      const deadline = Date.now() + WAIT_SEND_MS
      st = readState()
      while (!ready(st, want)) {
        ctxErr = ctxError()
        if (ctxErr) throw Error(ctxErr)
        if (st.signedOut || !st.signedIn) throw Error(failReason(st, want, false))
        if (st.generating) throw Error(failReason(st, want, false))
        if (st.attachments) throw Error(failReason(st, want, false))
        if (Date.now() >= deadline) throw Error(failReason(st, want, true))
        await sleep(POLL_MS)
        st = readState()
      }

      // Synchronous final recheck immediately before the single click.
      ctxErr = ctxError()
      if (ctxErr) throw Error(ctxErr)
      const finalSt = readState()
      if (!ready(finalSt, want)) throw Error(failReason(finalSt, want, false))
      if (!inFlight) throw Error('并发状态异常，未点击发送。')
      ctxErr = ctxError()
      if (ctxErr) throw Error(ctxErr)
      const beforeReply = readReplyState()
      clickAttempted = true
      revokeOwnership()
      ownedThisCall = false
      try {
        finalSt.send.click()
      } catch (_) {
        throw Error('点击发送按钮失败，未确认发送。')
      }

      if(opts.quick)return '已点击发送一次'
      const unknownAfterClick = '已点击发送一次，随后目标标签页切换或操作中止，完成状态未知。请用 gemini_read 查看，避免重复发送。'
      const timeoutUnknown = '已点击发送，完成状态未知。请用 gemini_read 查看，避免重复发送。'
      lastCompletionMode = ''
      let prevSig = ''
      let since = Date.now()
      const answerDeadline = Date.now() + 44000
      while (Date.now() < answerDeadline) {
        if (ctxError()) return unknownAfterClick
        await sleep(500)
        if (ctxError()) return unknownAfterClick
        const state = readReplyState()
        const rawStop = !!stopped()
        const isNew = state.lastRoot !== beforeReply.lastRoot || state.lastText !== beforeReply.lastText
        if (!state.lastText || !isNew) {
          prevSig = ''
          since = Date.now()
          continue
        }
        const sig = textSignature(state.lastText)
        if (sig !== prevSig) {
          prevSig = sig
          since = Date.now()
        }
        const stableMs = Date.now() - since
        const gate = completionGateInfo(state, rawStop)
        if (rawStop) {
          if (gate.stopStaleSuspected && gate.actions && !gate.busy && stableMs > 3000) {
            lastCompletionMode = 'hidden_stable_dom'
            return state.lastText
          }
        } else if (stableMs > REPLY_STABLE_MS) {
          lastCompletionMode = 'stop_gone'
          return state.lastText
        }
      }
      // A throttled background tab can wake late; do one final non-blocking
      // check, but never treat an unconfirmed partial response as final.
      if (ctxError()) return unknownAfterClick
      const endState = readReplyState()
      const rawStopEnd = !!stopped()
      const isNewEnd = endState.lastRoot !== beforeReply.lastRoot || endState.lastText !== beforeReply.lastText
      const gateEnd = completionGateInfo(endState, rawStopEnd)
      const sigEnd = endState.lastText ? textSignature(endState.lastText) : ''
      if (!stopped()) {
        if (isNewEnd && endState.lastText && sigEnd === prevSig) {
          lastCompletionMode = 'stop_gone'
          return endState.lastText
        }
      } else if (isNewEnd && endState.lastText && gateEnd.stopStaleSuspected &&
          gateEnd.actions && !gateEnd.busy && sigEnd === prevSig && Date.now() - since > 3000) {
        lastCompletionMode = 'hidden_stable_dom'
        return endState.lastText
      }
      return timeoutUnknown
    } catch (e) {
      if (!clickAttempted && ownedThisCall) {
        clearOwnedDraftIfSafe()
        ownedThisCall = false
      }
      throw e
    } finally {
      abortMarks.delete(askState.id)
      if (activeAsk === askState) activeAsk = null
      inFlight = false
    }
  }

  async function abortOperation(raw) {
    let p = {}
    try { p = raw ? JSON.parse(raw) : {} } catch (_) { p = {} }
    const reason = p && typeof p.reason === 'string' && p.reason.trim() ? p.reason.trim() : '操作已中止。'
    const sid = p && p.sessionId ? String(p.sessionId) : ''
    if (sid) {
      abortMarks.set(sid, reason)
      while (abortMarks.size > 32) abortMarks.delete(abortMarks.keys().next().value)
    }
    if (activeAsk && (!sid || activeAsk.id === sid)) {
      activeAsk.reason = activeAsk.reason || reason
    }
    if (uploadSession && (!sid || uploadSession.id === sid)) {
      uploadSession.cancelReason = uploadSession.cancelReason || reason
      if (uploadSession.state === 'receiving') dropUploadSession(uploadSession)
    }
    return JSON.stringify({ ok: true, aborted: true })
  }

  let documentId
  const nodeIds=new WeakMap()
  let seq=0
  const nodeId=n=>{if(!n)return 0;if(!nodeIds.has(n))nodeIds.set(n,++seq);return nodeIds.get(n)}
  const userDigestNorm=s=>String(s==null?'':s)
    .replace(/\r\n?/g,'\n')
    .replace(/\u00a0/g,' ')
    .replace(/[\u200B-\u200D\u2060\uFEFF\u180E]/g,'')
    .replace(/\s+/g,' ')
    .trim()
  const userDigestHash=s=>{
    let h1=2166136261,h2=0x9e3779b9
    for(let i=0;i<s.length;i++){
      const c=s.charCodeAt(i)
      h1=Math.imul(h1^c,16777619)
      h2=Math.imul(h2^c,0x85ebca6b)
    }
    return (h1>>>0).toString(16).padStart(8,'0')+(h2>>>0).toString(16).padStart(8,'0')
  }
  const USER_DIGEST_UI_SEL=[
    UPLOAD_PREVIEW_SEL,
    UPLOAD_REMOVE_SEL,
    'button,[role=button],mat-icon,message-actions,[role=progressbar],.sr-only,.cdk-visually-hidden',
    '[class*="attachment" i],[class*="file-preview" i]',
    '[data-test-id*="attachment" i],[data-test-id*="file-preview" i]'
  ].join(',')
  const userDigestText=node=>{
    if(!node)return ''
    const queryTexts=queryAllSafe(node,'.query-text,query-text').filter(el=>!isSemanticHidden(el,node))
    const queryLines=queryTexts.length?queryTexts.flatMap(q=>queryAllSafe(q,'p.query-text-line'))
      .filter(el=>!isSemanticHidden(el,node)&&!matchesSel(el,USER_DIGEST_UI_SEL)&&!matchesSel(el,THINKING_SEL)):[]
    const roots=queryLines.length?queryLines:queryTexts.length?queryTexts:[node]
    const skipTags=new Set([...DOM_SKIP_TAGS,'IMG','VIDEO','AUDIO','SOURCE','PICTURE','IFRAME','OBJECT','EMBED'])
    const parts=[]
    const walk=(el,root)=>{
      if(!el)return
      if(el.nodeType===3){parts.push(String(el.nodeValue||''));return}
      if(el.nodeType!==1)return
      const tag=String(el.tagName||'').toUpperCase()
      if(el!==root){
        if(skipTags.has(tag)||matchesSel(el,USER_DIGEST_UI_SEL)||matchesSel(el,THINKING_SEL)||isSemanticHidden(el,root))return
        if(tag==='BR'){parts.push(' ');return}
      }
      const block=DOM_BLOCK_TAGS.has(tag)
      if(block)parts.push(' ')
      for(const ch of Array.from(el.childNodes||[]))walk(ch,root)
      if(block)parts.push(' ')
    }
    for(const root of roots)walk(root,root)
    return userDigestNorm(parts.join(''))
  }
  const DOWNLOAD_ATTRS=['title','aria-label','data-test-id','mattooltip','matTooltip','data-tooltip']
  const cleanLabel=v=>String(v==null?'':v).replace(/\s+/g,' ').trim()
  const isDownloadText=v=>{
    const s=cleanLabel(v).toLowerCase()
    if(!s)return false
    if(/(?:下载|下載)(?:原尺寸图片|完整大小的图片|原始尺寸|原图|原圖|大图|大圖|图片|圖片|完整尺寸|原始)/.test(s))return true
    if(/^(?:下载|下載)$/.test(s))return true
    return /(?:^|[^a-z])download(?:[^a-z]|$)/.test(s)
  }
  const isDisabledControl=el=>!el||!!el.disabled||el.getAttribute('aria-disabled')==='true'||el.hasAttribute('disabled')
  const buttonAttrValues=el=>DOWNLOAD_ATTRS.map(a=>el&&el.getAttribute?el.getAttribute(a):null).filter(Boolean)
  const textWithoutIcons=el=>{
    let out=''
    const walk=node=>{
      if(!node)return
      if(node.nodeType===3){out+=String(node.nodeValue||'');return}
      if(node.nodeType!==1)return
      if(String(node.tagName||'').toUpperCase()==='MAT-ICON')return
      for(const ch of Array.from(node.childNodes||[]))walk(ch)
    }
    walk(el)
    return cleanLabel(out)
  }
  const controlNames=el=>{
    const vals=buttonAttrValues(el)
    const txt=textWithoutIcons(el)
    if(txt)vals.push(txt)
    return vals.map(cleanLabel).filter(Boolean)
  }
  const isDownloadButton=b=>{
    if(isDisabledControl(b))return false
    if(buttonAttrValues(b).some(isDownloadText))return true
    return queryAllSafe(b,'mat-icon').some(ic=>{
      const name=cleanLabel(ic.textContent||ic.getAttribute?.('fonticon')||'').toLowerCase()
      return name==='download'||name==='file_download'
    })
  }
  const isUsableControl=el=>!!el&&!isDisabledControl(el)&&!isSemanticHidden(el)&&visible(el)
  const diagShortText=v=>{
    let s=cleanLabel(v).replace(/[a-z][a-z0-9+.-]*:\/\/\S+|www\.\S+/gi,'[地址]')
    return s.length>40?s.slice(0,40)+'…':s
  }
  const TRIGGER_GROUPS=[
    {name:'更多选项',match:v=>{
      const s=cleanLabel(v).toLowerCase()
      return s==='更多选项'||s==='more options'||s==='more-options'||s==='more_options'
    }},
    {name:'显示更多选项',match:v=>{
      const s=cleanLabel(v).toLowerCase()
      return s==='显示更多选项'||s==='show more options'||s==='show-more-options'||s==='show_more_options'
    }}
  ]
  const MENU_SEL='mat-menu,.mat-menu-panel,.mat-mdc-menu-panel,[role=menu],.cdk-overlay-pane,gempopover'
  const MENU_ITEM_SEL='[role=menuitem],button,[role=button],a'
  const menuItems=menu=>queryAllSafe(menu,MENU_ITEM_SEL).filter(el=>!isDisabledControl(el)&&!isSemanticHidden(el)&&visible(el))
  const visibleMenus=()=>{
    const out=[]
    for(const menu of all(MENU_SEL)){
      if(matchesOrAncestor(menu,USER_QUERY_SEL))continue
      if(!visible(menu))continue
      if(!menuItems(menu).length)continue
      if(!out.includes(menu))out.push(menu)
    }
    return out
  }
  const menuSignature=m=>cleanLabel((m&&(m.innerText||m.textContent))||'')
  const menuDiagnostic=menu=>{
    const labels=[]
    for(const item of queryAllSafe(menu,MENU_ITEM_SEL)){
      if(isSemanticHidden(item))continue
      const names=controlNames(item)
      const label=names.find(isDownloadText)||names[0]||''
      if(!label)continue
      const d=diagShortText(label)
      if(d&&!labels.includes(d))labels.push(d)
      if(labels.length>=10)break
    }
    const joined=labels.join('|')
    return joined.length>160?joined.slice(0,160):joined
  }
  const collectGeneratedImages=root=>{
    if(!root)return []
    const raw=queryAllSafe(root,IMAGE_SEL)
    const out=[],seenEl=new Set(),seenKey=new Set()
    for(const img of raw){
      if(!img||seenEl.has(img))continue
      if(matchesOrAncestor(img,USER_QUERY_SEL,root))continue
      if(matchesOrAncestor(img,THINKING_SEL,root))continue
      if(isSemanticHidden(img,root))continue
      const inGenerated=matchesOrAncestor(img,'generated-image, generated-image-container',root)
      const loaded=!!img.complete&&Number(img.naturalWidth)>=256
      if(!inGenerated&&!loaded)continue
      const key=String(img.currentSrc||img.src||(img.getAttribute?img.getAttribute('src'):'')||'').trim()
      if(key&&seenKey.has(key))continue
      seenEl.add(img)
      if(key)seenKey.add(key)
      out.push(img)
    }
    return out
  }
  const findImageRoot=(img,replyRoot)=>{
    let n=img
    while(n&&n.nodeType===1){
      if(n===replyRoot)return replyRoot
      const buttons=queryAllSafe(n,'button,[role=button]')
      if(buttons.some(b=>isUsableControl(b)&&(isDownloadButton(b)||TRIGGER_GROUPS.some(g=>controlNames(b).some(g.match))))){
        return n
      }
      n=n.parentNode
    }
    return replyRoot
  }
  const scrollIntoViewSafe=el=>{
    try{if(typeof el.scrollIntoView==='function')el.scrollIntoView({block:'center',inline:'center'})}
    catch(_){try{if(typeof el.scrollIntoView==='function')el.scrollIntoView()}catch(_){}}
  }
  const hoverElement=async el=>{
    let rect={left:0,top:0,width:0,height:0}
    try{if(typeof el.getBoundingClientRect==='function')rect=el.getBoundingClientRect()||rect}catch(_){}
    const x=Number(rect.left||0)+Number(rect.width||0)/2
    const y=Number(rect.top||0)+Number(rect.height||0)/2
    for(const [type,bubbles] of [['pointerover',true],['pointerenter',false],['mouseover',true],['mouseenter',false],['mousemove',true]]){
      const C=(type.startsWith('pointer')&&typeof globalThis.PointerEvent==='function')?globalThis.PointerEvent:
        (typeof globalThis.MouseEvent==='function'?globalThis.MouseEvent:(typeof globalThis.Event==='function'?globalThis.Event:null))
      if(!C||typeof el.dispatchEvent!=='function')continue
      try{el.dispatchEvent(new C(type,{bubbles,cancelable:true,view:globalThis.window||globalThis,clientX:x,clientY:y,pointerType:'mouse'}))}
      catch(_){try{el.dispatchEvent(new C(type,{bubbles}))}catch(_){}}
    }
    await sleep(320)
  }
  const waitForNewMenu=async before=>{
    const until=Date.now()+1800
    while(Date.now()<until){
      await sleep(100)
      const now=visibleMenus()
      const fresh=now.filter(m=>!before.has(m)||before.get(m)!==menuSignature(m))
      if(fresh.length){
        fresh.sort((a,b)=>menuItems(b).length-menuItems(a).length)
        return fresh[0]
      }
    }
    return null
  }
  const closeOpenMenu=async menu=>{
    const target=(document.activeElement&&document.activeElement!==document.body)?document.activeElement:menu
    for(const t of [menu,target]){
      if(!t||typeof t.dispatchEvent!=='function')continue
      for(const type of ['keydown','keyup']){
        const C=typeof globalThis.KeyboardEvent==='function'?globalThis.KeyboardEvent:
          (typeof globalThis.Event==='function'?globalThis.Event:null)
        if(!C)continue
        try{t.dispatchEvent(new C(type,{key:'Escape',code:'Escape',keyCode:27,which:27,bubbles:true,cancelable:true}))}catch(_){}
      }
    }
    const backdrop=all('.cdk-overlay-backdrop')[0]
    if(backdrop&&typeof backdrop.click==='function')try{backdrop.click()}catch(_){}
    await sleep(180)
  }
  const isDownloadMenuItem=item=>{
    if(!item||isDisabledControl(item)||isSemanticHidden(item)||!visible(item))return false
    return controlNames(item).some(isDownloadText)
  }
  const downloadImage=async(img,replyRoot,clicked,diagParts)=>{
    scrollIntoViewSafe(img)
    await hoverElement(img)
    const imageRoot=findImageRoot(img,replyRoot)
    const direct=queryAllSafe(imageRoot,'button,[role=button]').find(b=>isUsableControl(b)&&isDownloadButton(b))
    if(direct){
      if(clicked.has(direct))return false
      clicked.add(direct)
      try{direct.click()}catch(_){return false}
      return true
    }
    for(const group of TRIGGER_GROUPS){
      let trigger=null
      const scopes=imageRoot===replyRoot?[imageRoot]:[imageRoot,replyRoot]
      for(const scope of scopes){
        const found=queryAllSafe(scope,'button,[role=button]').find(b=>isUsableControl(b)&&controlNames(b).some(group.match))
        if(found){trigger=found;break}
      }
      if(!trigger)continue
      const before=new Map(visibleMenus().map(m=>[m,menuSignature(m)]))
      try{trigger.click()}catch(_){diagParts.push(group.name+':无法点击');continue}
      const menu=await waitForNewMenu(before)
      if(!menu){diagParts.push(group.name+':未打开菜单');continue}
      const item=menuItems(menu).find(isDownloadMenuItem)
      if(item){
        if(clicked.has(item))return false
        clicked.add(item)
        try{item.click()}catch(_){return false}
        return true
      }
      const diag=menuDiagnostic(menu)
      diagParts.push(group.name+':'+(diag||'无可用菜单文字'))
      await closeOpenMenu(menu)
    }
    return false
  }
  function agentSnapshot(){
    const st=readState(), r=readReplyState()
    const user=r.nodes.filter(n=>n.kind==='user').pop()?.node
    const root=r.lastRoot
    const imgInfo=replyImageState(root)
    promotePendingImages(imgInfo.imgs)
    const rootButtons=Array.from(root?.querySelectorAll('button')||[])
    const buttons=rootButtons.filter(isDownloadButton)
    const diagShort=v=>{
      let s=String(v==null?'':v).replace(/\s+/g,' ').trim()
      s=s.replace(/https?:\/\/\S+|www\.\S+/gi,'[地址]')
      return s.length>80?s.slice(0,80):s
    }
    const userQueryTextEls=user?queryAllSafe(user,'.query-text'):[]
    const userQueryLineEls=user?queryAllSafe(user,'.query-text-line'):[]
    const textLength=els=>els.reduce((n,el)=>n+String(el.textContent||'').length,0)
    const diag={
      buttons:rootButtons.map(b=>({
        ariaLabel:diagShort(b.getAttribute('aria-label')),
        dataTestId:diagShort(b.getAttribute('data-test-id')),
        matIcon:diagShort(Array.from(b.querySelectorAll('mat-icon')||[]).map(ic=>String(ic.textContent||'')).join(' '))
      })),
      queryText:{count:userQueryTextEls.length,length:textLength(userQueryTextEls)},
      queryTextLine:{count:userQueryLineEls.length,length:textLength(userQueryLineEls)}
    }
    const text=r.lastText.slice(0,100000)
    const userText=user?userDigestText(user):''
    const userDigest=user?{hash:userDigestHash(userText),length:userText.length}:null
    const imagePending=!!imgInfo.imagePending
    const actions=hasCompletedActions(root)
    const busy=!!st.generating||hasBusyIndicator(root)||imagePending||((!!r.diag.pendingResponsePresent||!!r.diag.pendingRequestPresent)&&!actions&&!buttons.length)
    const state={doc:documentId,user:nodeId(user),reply:nodeId(root),userDigest,busy,
      text,images:imgInfo.loaded,downloads:buttons.length,ready:!!st.box&&!!st.signedIn&&!st.signedOut&&!st.attachments&&isDraftEmpty(st.draft),
      imagePending,hidden:!!document.hidden,diag}
    return {state,buttons,replyState:r}
  }
  async function run({ op, prompt, sessionId, sessionUrl }) {
    if (location.origin !== 'https://gemini.google.com') throw Error('页面已更改')
    if(op==='agent_identity')return documentId ||= crypto.randomUUID()
    if(op.startsWith('agent_')||op==='upload_video_begin'){
      const p=JSON.parse(prompt)
      if(p.doc&&p.doc!==documentId)throw Error('页面已刷新，请重新绑定')
      if(op.startsWith('agent_')){
        documentId ||= crypto.randomUUID()
        const {state,buttons,replyState}=agentSnapshot()
        if(op==='agent_snapshot')return JSON.stringify(state)
        if(state.busy||p.reply!==state.reply||p.user!==state.user)throw Error('对话内容已变化或生成中')
        if(op==='agent_send')return await ask(p.prompt,{sessionId,sessionUrl,quick:true})
        if(op==='agent_download'){
          const rawOffset=p.offset
          const offset=rawOffset==null?0:rawOffset
          if(!Number.isInteger(offset)||offset<0||offset>9)throw Error('offset 必须为 0 到 9 的整数')
          const answers=[]
          for(const item of (replyState.nodes||[])){
            if(!item||item.kind!=='model'||!item.node)continue
            const imgs=collectGeneratedImages(item.node)
            if(imgs.length)answers.push({root:item.node,images:imgs})
          }
          const index=answers.length-1-offset
          if(index<0)throw Error(answers.length?'offset 超出含生成图回答数量':'未找到含生成图的回答')
          const target=answers[index]
          const diagParts=[],clicked=new Set()
          let requested=0
          for(const img of target.images){
            const ok=await downloadImage(img,target.root,clicked,diagParts)
            if(ok)requested++
          }
          if(requested!==target.images.length){
            const diag=diagParts.join('; ').slice(0,300)
            throw Error('未找到明确的图片下载条目'+(diag?'；菜单诊断：'+diag:''))
          }
          return JSON.stringify({requested,verified:false,offset})
        }
      }
    }
    if (op === 'status') {
      const st = readState()
      const reply = readReplyState()
      const ownership = inspectOwnership(st)
      const diag = reply.diag
      const containerTypes = Object.keys(diag.containerTypes).sort()
        .map(k => k + ':' + diag.containerTypes[k]).join(',') || 'none'
      const login = st.signedOut ? '未登录' : st.signedIn ? '已登录' : '登录状态未知'
      const boxMsg = st.box ? '输入框就绪' : '请检查页面'
      return '扩展已连接，' + login + '，' + boxMsg + '；' +
        'box=' + !!st.box +
        ' draft=' + !isDraftEmpty(st.draft) +
        ' draft_owned=' + ownership.owned +
        ' draft_unknown=' + (ownership.source === 'unknown') +
        ' draft_empty=' + (ownership.source === 'empty') +
        ' attachment=' + st.attachments +
        ' generating=' + st.generating +
        ' raw_stop_present=' + st.rawStopPresent +
        ' stop_stale_suspected=' + st.stopStaleSuspected +
        ' completion_mode=' + (lastCompletionMode || 'none') +
        ' hidden=' + st.hidden +
        ' image_pending=' + replyImageState(reply.lastRoot).imagePending +
        ' image_hidden=' + st.hidden +
        ' send_button=' + !!st.send +
        ' send_ready=' + (!!st.send && !st.sendDisabled) +
        ' replies=' + reply.models +
        ' reply_after_user=' + reply.afterUser +
        ' reply_bodies=' + reply.bodies +
        ' reply_nonempty=' + reply.nonempty +
        ' reply_last_chars=' + reply.lastText.length +
        ' reply_last_empty=' + (reply.lastEmpty ? 1 : 0) +
        ' reply_user_after_model=' + (reply.hasUserAfterModel ? 1 : 0) +
        ' reply_last_source=' + reply.lastSource +
        ' reply_last_mode=' + reply.lastMode +
        ' reply_raw_nodes=' + diag.rawNodes +
        ' reply_container_types=' + containerTypes +
        ' reply_excluded_hidden=' + diag.excludedHidden +
        ' reply_excluded_thinking=' + diag.excludedThinking +
        ' reply_excluded_user=' + diag.excludedUser +
        ' reply_excluded_nested=' + diag.excludedNested +
        ' pending_request_present=' + diag.pendingRequestPresent +
        ' pending_response_present=' + diag.pendingResponsePresent +
        ' user_excluded_pending=' + diag.userExcludedPending +
        ' reply_excluded_pending=' + diag.replyExcludedPending +
        ' reply_isolated_container_ignored=' + diag.isolatedContainerIgnored +
        ' reply_body_selector_hits=' + diag.bodySelectorHits +
        ' reply_body_excluded_hidden=' + diag.bodyExcludedHidden +
        ' reply_body_excluded_thinking=' + diag.bodyExcludedThinking +
        ' reply_body_excluded_user=' + diag.bodyExcludedUser +
        ' reply_body_fallback=' + diag.bodyFallback +
        ' reply_extract_inner=' + diag.extractInner +
        ' reply_extract_dom=' + diag.extractDom +
        ' reply_extract_empty=' + diag.extractEmpty +
        ' reply_last_container=' + (reply.lastContainerTag || 'none') +
        ' reply_last_body_tag=' + (reply.lastBodyTag || 'none')
    }
    if (op === 'read') {
      const reply = readReplyState()
      if (reply.lastText) return reply.lastText
      if (reply.hasUserAfterModel) {
        return '没有可见回复。最新用户消息后尚未渲染模型回复；请稍候，或刷新当前 Gemini 标签页（不要新建聊天）后重试。'
      }
      if (reply.noModel) {
        return '没有可见回复。未检测到已渲染的模型回复容器；若这是更新前打开的旧标签页，请刷新当前 Gemini 标签页（不要新建聊天）后重试。'
      }
      if (reply.lastEmpty) {
        return '没有可见回复。最新模型回复内容为空；请稍候，或刷新当前 Gemini 标签页（不要新建聊天）后重试。'
      }
      return '没有可见回复。'
    }
    if (op === 'upload_video_begin') return await uploadVideoBegin(prompt, { sessionId, sessionUrl })
    if (op === 'upload_video_chunk') return await uploadVideoChunk(prompt, { sessionId, sessionUrl })
    if (op === 'upload_video_finish') return await uploadVideoFinish(prompt, { sessionId, sessionUrl })
    if (op === 'upload_video_abort') return await uploadVideoAbort(prompt)
    if (op === 'abort_operation') return await abortOperation(prompt)
    if (op === 'clear_draft') return await clearDraft(prompt, { sessionId, sessionUrl })
    if (op === 'ask') return await ask(prompt, { sessionId, sessionUrl })
    throw Error('不支持的操作。')
  }

  const onMessage = m => run(m).then(
    text => ({ text }),
    e => ({ error: e && e.message ? e.message : '操作失败。' })
  )
  browser.runtime.onMessage.addListener(onMessage)
  globalThis.geminiMcpLoaded = true
})()

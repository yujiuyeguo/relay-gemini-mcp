import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {z} from '../companion/node_modules/zod/index.js'
import {registerAgent} from '../companion/agent.mjs'

const EXPECTED_TOOLS = [
  'gemini_list_conversations',
  'gemini_bind_conversation',
  'gemini_upload_image',
  'gemini_upload_files',
  'gemini_wait_for_completion',
  'gemini_download_images',
  'gemini_generate_multiview',
  'gemini_agent_task',
  'gemini_task_status',
  'gemini_restore_conversation','gemini_forget_conversation','gemini_task_resume','gemini_task_forget','gemini_task_cancel'
]

const makeState = (overrides = {}) => ({
  doc: 1,
  user: 'user-0',
  reply: 'reply-0',
  text: '初始旧回复',
  images: 0,
  busy: false,
  ready: true,
  ...overrides
})

function createHarness({onCall, onUpload, callDelayMs = 1} = {}) {
  const tools = new Map()
  const calls = []
  const uploads = []
  let inFlight = 0
  let maxInFlight = 0

  const server = {
    registerTool(name, meta, handler) {
      assert.equal(typeof handler, 'function', `${name} 缺少 handler`)
      assert.ok(!tools.has(name), `重复注册 ${name}`)
      tools.set(name, {...meta, handler})
    }
  }

  const call = async (op, payload) => {
    inFlight++
    maxInFlight = Math.max(maxInFlight, inFlight)
    const args = JSON.parse(payload)
    calls.push({op, args})
    try {
      if (callDelayMs) await new Promise(resolve => setTimeout(resolve, callDelayMs))
      if (!onCall) throw Error(`测试未预期调用 call(${op})`)
      return await onCall(op, args)
    } finally {
      inFlight--
    }
  }

  const upload = async args => {
    uploads.push(args)
    if (onUpload) return onUpload(args)
    return {
      content: [{
        type: 'text',
        text: 'uploaded:' + args.batch.files.map(f => f.name).join(',')
      }]
    }
  }

  registerAgent(server, call, upload)

  async function callTool(name, rawArgs = {}) {
    const tool = tools.get(name)
    assert.ok(tool, `工具未注册：${name}`)
    const schema = tool.inputSchema && typeof tool.inputSchema.safeParse === 'function'
      ? tool.inputSchema
      : z.object(tool.inputSchema ?? {})
    const parsed = schema.safeParse(rawArgs)
    if (!parsed.success) throw Error(`参数校验失败 ${name}：${parsed.error.message}`)
    return tool.handler(parsed.data)
  }

  return {
    tools,
    calls,
    uploads,
    callTool,
    getMaxInFlight: () => maxInFlight
  }
}

function jsonResult(res) {
  assert.ok(res && Array.isArray(res.content), '工具结果缺少 content')
  assert.ok(!res.isError, `工具意外报错：${res.content[0]?.text}`)
  return JSON.parse(res.content[0].text)
}

function expectToolError(res, pattern) {
  assert.equal(res?.isError, true, `应返回 isError，实际：${JSON.stringify(res)}`)
  assert.match(res.content[0].text, pattern)
}

async function waitUntil(predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw Error('等待测试条件超时')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

async function awaitTask(harness, id, seconds = 30) {
  const job = jsonResult(await harness.callTool('gemini_task_status', {id, seconds}))
  assert.ok(!['starting', 'sending', 'waiting'].includes(job.status),
    `任务仍在运行：${job.status}`)
  return job
}

const tests = []
const test = (name, fn) => tests.push({name, fn})

test('preview 默认零发送、零上传、零桥接调用', async () => {
  const h = createHarness({
    onCall() { throw Error('preview 不应调用 call') }
  })
  assert.deepEqual([...h.tools.keys()].sort(), [...EXPECTED_TOOLS].sort())

  const multi = jsonResult(await h.callTool('gemini_generate_multiview', {
    brief: '银发轻甲剑士，统一比例'
  }))
  assert.equal(multi.preview, true)
  assert.equal(multi.plan.length, 5)
  assert.deepEqual(multi.files, [])
  assert.equal(multi.download, false)
  const views = ['正面全身', '角色自身左侧正侧全身', '背面全身', '角色自身右侧正侧全身', '正面面部特写']
  multi.plan.forEach((prompt, i) => {
    assert.ok(prompt.includes('项目目标：银发轻甲剑士，统一比例'))
    assert.ok(prompt.includes(`第${i + 1}轮：`))
    assert.ok(prompt.includes(views[i]))
  })

  const env = jsonResult(await h.callTool('gemini_agent_task', {
    brief: '雨夜码头',
    mode: 'environment'
  }))
  assert.equal(env.preview, true)
  assert.equal(env.plan.length, 3)
  assert.equal(env.download, false)
  assert.equal(h.calls.length, 0, 'preview 不得调用任何桥接动作')
  assert.equal(h.uploads.length, 0, 'preview 不得触发上传')
})

test('五轮不同视角逐轮串行发送并收集回答', async () => {
  let state = makeState()
  const sends = []
  const snapshotsSinceSend = []
  let snapAfterSend = 0

  const h = createHarness({
    onCall: async (op, args) => {
      if (op === 'agent_snapshot') {
        assert.equal(args.binding, 'role5')
        if (sends.length) {
          snapAfterSend++
          snapshotsSinceSend[sends.length - 1] = snapAfterSend
        }
        return {text: JSON.stringify(state)}
      }
      if (op === 'agent_send') {
        assert.equal(args.binding, 'role5')
        if (sends.length > 0) {
          assert.ok(snapAfterSend >= 3,
            `第 ${sends.length} 轮尚未完成稳定等待就发送下一轮`)
        }
        sends.push(args)
        const round = sends.length
        state = makeState({
          doc: state.doc + 1,
          user: `user-${round}`,
          reply: `reply-${round}`,
          text: `answer-${round}`,
          images: 1
        })
        snapAfterSend = 0
        return {text: '已点击发送'}
      }
      throw Error(`未预期调用：${op}`)
    }
  })

  const start = jsonResult(await h.callTool('gemini_generate_multiview', {
    brief: '五视角角色',
    binding: 'role5',
    execute: true
  }))
  assert.equal(start.rounds, 5)
  assert.equal(start.status, 'starting')
  assert.match(start.id, /^[0-9a-f-]{36}$/i)

  const job = await awaitTask(h, start.id, 30)
  assert.equal(job.status, 'completed')
  assert.equal(job.round, 5)
  assert.equal(sends.length, 5, '应恰好发送五轮')
  assert.equal(job.answers.length, 5)
  assert.equal(h.getMaxInFlight(), 1, '桥接调用必须串行')

  const views = ['正面全身', '角色自身左侧正侧全身', '背面全身', '角色自身右侧正侧全身', '正面面部特写']
  sends.forEach((send, i) => {
    assert.ok(send.prompt.includes('第' + (i + 1) + '轮：'))
    assert.ok(send.prompt.includes(views[i]), `第 ${i + 1} 轮视角不匹配`)
    assert.equal(send.doc, i + 1, '每轮应携带上一轮返回的文档标识')
    assert.equal(job.answers[i].text, `answer-${i + 1}`)
    assert.equal(job.answers[i].images, 1)
    assert.ok((snapshotsSinceSend[i] ?? 0) >= 3)
  })
  assert.equal(h.calls.filter(c => c.op === 'agent_download').length, 0)
})

test('task_cancel 停止后续轮次，不再发送未开始轮次', async () => {
  let state = makeState()
  let sent = false
  const sends = []
  const h = createHarness({
    onCall: async (op, args) => {
      if (op === 'agent_snapshot') {
        return {text: JSON.stringify(state)}
      }
      if (op === 'agent_send') {
        sends.push(args)
        sent = true
        state = makeState({
          doc: 2,
          user: 'user-1',
          reply: 'reply-1',
          text: 'round-1',
          images: 0
        })
        return {text: '已点击发送'}
      }
      throw Error(`未预期调用：${op}`)
    }
  })

  const start = jsonResult(await h.callTool('gemini_agent_task', {
    brief: '停止测试',
    binding: 'role-stop',
    execute: true,
    mode: 'custom',
    steps: ['第一轮', '第二轮', '第三轮']
  }))
  assert.equal(start.rounds, 3)
  await waitUntil(() => sent)
  assert.equal(sends.length, 1)

  const cancel = jsonResult(await h.callTool('gemini_task_cancel', {id: start.id}))
  assert.equal(cancel.stopFutureRounds, true)
  const job = await awaitTask(h, start.id, 6)
  assert.equal(job.status, 'cancelled')
  assert.equal(sends.length, 1, '停止后不得发送下一轮')
  assert.ok(job.answers.length <= 1)
  assert.equal(h.calls.filter(c => c.op === 'agent_send').length, 1)
})

test('旧回复不推进等待，只接受稳定后的新用户/新回复，并发出下载请求', async () => {
  const initial = makeState({
    doc: 1,
    user: 'user-old',
    reply: 'reply-old',
    text: '旧回复',
    images: 0
  })
  let sent = false
  let snapshotsAfterSend = 0
  const downloads = []
  const sends = []

  const h = createHarness({
    onCall: async (op, args) => {
      if (op === 'agent_snapshot') {
        if (!sent) return {text: JSON.stringify(initial)}
        snapshotsAfterSend++
        if (snapshotsAfterSend <= 2) return {text: JSON.stringify(initial)}
        return {
          text: JSON.stringify(makeState({
            doc: 2,
            user: 'user-new',
            reply: 'reply-new',
            text: '新回复',
            images: 1
          }))
        }
      }
      if (op === 'agent_send') {
        assert.equal(sent, false)
        assert.equal(args.doc, 1)
        sent = true
        sends.push(args)
        return {text: '已点击发送'}
      }
      if (op === 'agent_download') {
        downloads.push(args)
        return {text: JSON.stringify({requests: [{kind: 'image', index: 0}]})}
      }
      throw Error(`未预期调用：${op}`)
    }
  })

  const start = jsonResult(await h.callTool('gemini_agent_task', {
    brief: '旧回复测试',
    binding: 'role-old',
    execute: true,
    download: true,
    mode: 'custom',
    steps: ['审查现有资料']
  }))
  const job = await awaitTask(h, start.id, 20)
  assert.equal(job.status, 'completed')
  assert.equal(sends.length, 1)
  assert.ok(snapshotsAfterSend >= 5, '必须跨过旧回复并等待新回复稳定')
  assert.equal(job.answers.length, 1)
  assert.equal(job.answers[0].text, '新回复')
  assert.equal(job.answers[0].images, 1)
  assert.deepEqual(job.answers[0].download, {requests: [{kind: 'image', index: 0}]})
  assert.equal(downloads.length, 1)
  assert.deepEqual(downloads[0], {
    binding: 'role-old',
    doc: 2,
    user: 'user-new',
    reply: 'reply-new'
  })
})

test('下载工具只返回下载请求并固定当前回复标识', async () => {
  const state = makeState({
    doc: 7,
    user: 'user-7',
    reply: 'reply-7',
    text: '含图片的回答',
    images: 2
  })
  const downloads = []
  const ops = []
  const h = createHarness({
    onCall: async (op, args) => {
      ops.push(op)
      if (op === 'agent_snapshot') return {text: JSON.stringify(state)}
      if (op === 'agent_download') {
        downloads.push(args)
        return {text: JSON.stringify({requests: [{name: 'a.png'}, {name: 'b.png'}]})}
      }
      throw Error(`未预期调用：${op}`)
    }
  })

  const result = jsonResult(await h.callTool('gemini_download_images', {binding: 'dl'}))
  assert.deepEqual(result, {requests: [{name: 'a.png'}, {name: 'b.png'}]})
  assert.deepEqual(ops, ['agent_snapshot', 'agent_download'])
  assert.equal(downloads.length, 1)
  assert.deepEqual(downloads[0], {
    binding: 'dl',
    doc: 7,
    user: 'user-7',
    reply: 'reply-7'
  })
})

test('临时项目内校验上传目录与格式', async () => {
  const previousRoot = process.env.GEMINI_MCP_PROJECT_ROOT
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gemini-agent-test-'))
  try {
    const project = path.join(tmp, 'project')
    const output = path.join(project, 'output')
    fs.mkdirSync(output, {recursive: true})
    fs.writeFileSync(path.join(project, 'agent.md'), '# 临时测试项目\n')
    const realOutput = fs.realpathSync(output)

    const okPng = path.join(realOutput, 'ok.png')
    const noteTxt = path.join(realOutput, 'note.txt')
    const fakePng = path.join(realOutput, 'fake.png')
    const outsidePng = path.join(tmp, 'outside.png')
    fs.writeFileSync(okPng, Buffer.from('89504e470d0a1a0a', 'hex'))
    fs.writeFileSync(noteTxt, '参考说明：UTF-8 文本', 'utf8')
    fs.writeFileSync(fakePng, '这不是 PNG')
    fs.writeFileSync(outsidePng, Buffer.from('89504e470d0a1a0a', 'hex'))
    process.env.GEMINI_MCP_PROJECT_ROOT = project

    const h = createHarness({
      onCall() { throw Error('上传校验不应调用桥接 call') }
    })

    const filesRes = await h.callTool('gemini_upload_files', {
      binding: 'up',
      files: [okPng, noteTxt]
    })
    assert.equal(jsonResult(filesRes), 'uploaded:ok.png,note.txt')
    assert.equal(h.uploads.length, 1)
    assert.equal(h.uploads[0].send, false, 'send 默认应为 false')
    assert.deepEqual(h.uploads[0].batch.files.map(f => f.name), ['ok.png', 'note.txt'])
    assert.equal(h.uploads[0].batch.files[0].sha256.length, 64)

    const imageRes = await h.callTool('gemini_upload_image', {
      binding: 'up',
      image: okPng
    })
    assert.equal(jsonResult(imageRes), 'uploaded:ok.png')
    assert.equal(h.uploads.length, 2)
    assert.deepEqual(h.uploads[1].batch.files.map(f => f.name), ['ok.png'])

    const beforeInvalid = h.uploads.length
    expectToolError(
      await h.callTool('gemini_upload_image', {binding: 'up', image: noteTxt}),
      /需要 PNG\/JPEG\/WebP 图片/
    )
    expectToolError(
      await h.callTool('gemini_upload_files', {binding: 'up', files: [fakePng]}),
      /格式或文件签名不支持/
    )
    expectToolError(
      await h.callTool('gemini_upload_files', {binding: 'up', files: [outsidePng]}),
      /仅允许项目 output\/ 内无链接的常规文件/
    )
    expectToolError(
      await h.callTool('gemini_upload_image', {binding: 'up', image: 'output/ok.png'}),
      /仅允许项目 output\/ 内无链接的常规文件/
    )
    expectToolError(
      await h.callTool('gemini_upload_files', {
        binding: 'up',
        files: [path.join(project, 'agent.md')]
      }),
      /仅允许项目 output\/ 内无链接的常规文件/
    )

    const linkPng = path.join(realOutput, 'link.png')
    let madeLink = false
    try {
      fs.symlinkSync(outsidePng, linkPng)
      madeLink = true
    } catch (_) {}
    if (madeLink) {
      expectToolError(
        await h.callTool('gemini_upload_files', {binding: 'up', files: [linkPng]}),
        /仅允许项目 output\/ 内无链接的常规文件/
      )
    }
    assert.equal(h.uploads.length, beforeInvalid, '校验失败不得调用上传')
  } finally {
    if (previousRoot === undefined) delete process.env.GEMINI_MCP_PROJECT_ROOT
    else process.env.GEMINI_MCP_PROJECT_ROOT = previousRoot
    fs.rmSync(tmp, {recursive: true, force: true})
  }
})

let failed = 0
for (const item of tests) {
  const started = Date.now()
  try {
    await item.fn()
    console.log(`✓ ${item.name} (${Date.now() - started}ms)`)
  } catch (error) {
    failed++
    console.error(`✗ ${item.name}`)
    console.error(error?.stack || error)
  }
}
if (failed) {
  console.error(`\n${failed}/${tests.length} 项失败`)
  process.exitCode = 1
} else {
  console.log(`\n全部 ${tests.length} 项通过`)
}

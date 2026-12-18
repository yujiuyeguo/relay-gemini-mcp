import fs from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'

export const MAX_UPLOAD_FILES = 2
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024
export const MAX_TOTAL_BYTES = 80 * 1024 * 1024
export const UPLOAD_CHUNK_BYTES = 120000

const MP4_BRAND_RE = /^[A-Za-z0-9 _.-]{4}$/
const MP4_TOP_BOX_LIMIT = 10000

export function findProjectRoot({env = process.env, cwd = process.cwd()} = {}) {
  const root=env.GEMINI_MCP_PROJECT_ROOT || path.join(env.HOME || cwd,'Relay-Gemini')
  if(!path.isAbsolute(root))throw Error('GEMINI_MCP_PROJECT_ROOT must be absolute')
  return root
}

export function resolveOutputRoot({env = process.env, cwd = process.cwd(), projectRoot} = {}) {
  const root = projectRoot ? path.resolve(projectRoot) : findProjectRoot({env, cwd})
  const output = path.join(root, 'output')
  let st
  try {
    st = fs.lstatSync(output)
  } catch (_) {
    throw Error('指定目录缺少 output/ 目录。')
  }
  if (st.isSymbolicLink() || !st.isDirectory()) throw Error('指定目录 output/ 必须为真实目录。')
  return fs.realpathSync(output)
}

function isInside(root, target) {
  const rel = path.relative(root, target)
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)
}

export function validateMp4Buffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) throw Error('文件不是有效的 MP4 视频。')
  if (buf.toString('ascii', 4, 8) !== 'ftyp') throw Error('文件类型签名不是 MP4。')
  const ftypSize = buf.readUInt32BE(0)
  if (ftypSize < 12 || ftypSize > buf.length) throw Error('MP4 ftyp 盒子无效。')
  const brand = buf.toString('ascii', 8, 12)
  if (!MP4_BRAND_RE.test(brand)) throw Error('MP4 品牌标识无效。')
  let pos = 0
  let boxes = 0
  let hasMoov = false
  let hasMdat = false
  while (pos + 8 <= buf.length && boxes < MP4_TOP_BOX_LIMIT) {
    let size = buf.readUInt32BE(pos)
    let header = 8
    if (size === 1) {
      if (pos + 16 > buf.length) throw Error('MP4 盒子结构不完整。')
      const hi = buf.readUInt32BE(pos + 8)
      const lo = buf.readUInt32BE(pos + 12)
      size = hi * 4294967296 + lo
      header = 16
    } else if (size === 0) {
      size = buf.length - pos
    }
    if (size < header || size > buf.length - pos) throw Error('MP4 盒子结构无效。')
    const type = buf.toString('ascii', pos + 4, pos + 8)
    if (type === 'moov') hasMoov = true
    else if (type === 'mdat') hasMdat = true
    pos += size
    boxes++
  }
  if (!hasMoov || !hasMdat) throw Error('MP4 缺少 moov/mdat 视频数据。')
}

export function prepareVideoBatch(videos, {projectRoot, env = process.env, cwd = process.cwd()} = {}) {
  if (!Array.isArray(videos) || videos.length < 1 || videos.length > MAX_UPLOAD_FILES) {
    throw Error('必须提供 1-2 个本地 MP4 视频路径。')
  }
  const outputRoot = resolveOutputRoot({env, cwd, projectRoot})
  const files = []
  let totalBytes = 0
  const seenReal = new Set()
  for (const raw of videos) {
    if (typeof raw !== 'string' || raw.trim() === '' || raw.includes('\0')) {
      throw Error('视频路径格式无效。')
    }
    if (!path.isAbsolute(raw)) throw Error('视频路径必须是绝对路径。')
    const lexical = path.resolve(raw)
    if (!isInside(outputRoot, lexical)) throw Error('视频路径必须位于指定目录 output/ 内。')
    if (path.extname(raw).toLowerCase() !== '.mp4') throw Error('只支持 .mp4 视频文件。')
    let lst
    try {
      lst = fs.lstatSync(lexical)
    } catch (_) {
      throw Error('视频文件不存在或不可访问。')
    }
    if (lst.isSymbolicLink()) throw Error('不允许使用符号链接视频文件。')
    if (!lst.isFile()) throw Error('视频路径必须是常规文件。')
    let real
    try {
      real = fs.realpathSync(lexical)
    } catch (_) {
      throw Error('视频路径无法解析。')
    }
    if (!isInside(outputRoot, real)) throw Error('视频路径经链接解析后逃逸出 output/。')
    if (path.extname(real).toLowerCase() !== '.mp4') throw Error('只支持 .mp4 视频文件。')
    if (seenReal.has(real)) throw Error('视频文件重复。')
    let fd
    try {
      const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0)
      fd = fs.openSync(real, flags)
    } catch (_) {
      throw Error('视频文件无法安全读取。')
    }
    let data
    try {
      const fst = fs.fstatSync(fd)
      if (!fst.isFile()) throw Error('视频路径必须是常规文件。')
      if (fst.size <= 0) throw Error('视频文件为空。')
      if (fst.size > MAX_VIDEO_BYTES) throw Error(`单个视频不能超过 ${MAX_VIDEO_BYTES / (1024 * 1024)} MiB。`)
      if (totalBytes + fst.size > MAX_TOTAL_BYTES) throw Error(`视频总大小不能超过 ${MAX_TOTAL_BYTES / (1024 * 1024)} MiB。`)
      data = Buffer.allocUnsafe(fst.size)
      let off = 0
      while (off < data.length) {
        const n = fs.readSync(fd, data, off, data.length - off, null)
        if (n <= 0) throw Error('读取视频文件失败。')
        off += n
      }
    } finally {
      try { fs.closeSync(fd) } catch (_) {}
    }
    validateMp4Buffer(data)
    const name = path.basename(real)
    if (!name || name.length > 255 || /[\\/\0]/.test(name)) throw Error('视频文件名无效。')
    const sha256 = createHash('sha256').update(data).digest('hex')
    files.push({name, size: data.length, sha256, data})
    totalBytes += data.length
    seenReal.add(real)
  }
  return {outputRoot, files, totalBytes}
}

import fs from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {resolveOutputRoot,validateMp4Buffer,MAX_TOTAL_BYTES,MAX_VIDEO_BYTES} from './upload-validation.mjs'

export function prepareRefs(paths,imageOnly=false){
 const root=resolveOutputRoot()
 const names=new Set()
 let total=0
 return {files:paths.map(raw=>{
  const full=path.resolve(raw), name=path.basename(full), ext=path.extname(name).toLowerCase()
  if(!path.isAbsolute(raw)||!full.startsWith(root+path.sep)||fs.realpathSync(full)!==full||
     !fs.lstatSync(full).isFile()||name.length>255||/[\\\x00-\x1f]/.test(name))throw Error('仅允许项目 output/ 内无链接的常规文件')
  if(names.has(name.toLowerCase()))throw Error('文件名重复')
  names.add(name.toLowerCase())
  const fd=fs.openSync(full,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW)
  let data
  try{
   const stat=fs.fstatSync(fd)
   if(!stat.isFile()||stat.size<1||stat.size>MAX_VIDEO_BYTES||(total+=stat.size)>MAX_TOTAL_BYTES)throw Error('文件为空或超过单件 50 MiB / 合计 80 MiB')
   data=Buffer.alloc(stat.size)
   if(fs.readSync(fd,data)!==data.length)throw Error('读取不完整')
  }finally{fs.closeSync(fd)}
  const head=data.subarray(0,12).toString('hex')
  const image=(ext==='.png'&&head.startsWith('89504e470d0a1a0a'))||
   (['.jpg','.jpeg'].includes(ext)&&head.startsWith('ffd8ff'))||
   (ext==='.webp'&&head.startsWith('52494646')&&head.endsWith('57454250'))
  if(!image){
   if(imageOnly)throw Error('需要 PNG/JPEG/WebP 图片')
   if(ext==='.mp4')validateMp4Buffer(data)
   else if(ext==='.txt'&&!data.includes(0))new TextDecoder('utf8',{fatal:true}).decode(data)
   else if(ext!=='.pdf'||!head.startsWith('255044462d'))throw Error('格式或文件签名不支持')
  }
  return {name,size:data.length,data,sha256:createHash('sha256').update(data).digest('hex')}
 })}
}

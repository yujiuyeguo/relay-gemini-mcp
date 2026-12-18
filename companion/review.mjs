import fs from 'node:fs'
import path from 'node:path'
import {homedir} from 'node:os'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {fileURLToPath} from 'node:url'
import {setTimeout as sleep} from 'node:timers/promises'
import {createHash} from 'node:crypto'

const auditScript=fileURLToPath(new URL('./visual_qa.py',import.meta.url))
export const directions=['front','facing_left','back','facing_right','face']
export const cues=['正面直视镜头，两眼左右对称，全身入画','鼻尖与双脚靴尖都指向画面左边，后脑位于画面右侧，严格90度侧面','背对镜头，完整后脑与背部，不露脸，全身入画','鼻尖与双脚靴尖都指向画面右边，后脑位于画面左侧，严格90度侧面','正面脸部近景，完整五官占画面主体，不要全身照']
export async function classify(file){
 const {stdout}=await promisify(execFile)('/usr/bin/python3',[auditScript,file],{timeout:20000,env:{...process.env,OPENBLAS_NUM_THREADS:'1',OMP_NUM_THREADS:'1'}})
 const qa=JSON.parse(stdout)
 if(!Number.isFinite(qa.confidence)||!directions.concat('unknown').includes(qa.view))throw Error('视角审核输出无效')
 return qa
}
export function decision(qa,round,canCorrect){
 const expected=directions[round-1]
 if(!expected||qa.view==='unknown'||!(qa.confidence>=0.70))return 'review'
 if(expected===qa.view)return 'accept'
 return canCorrect?'correct':'review'
}

const folder=process.env.GEMINI_MCP_DOWNLOAD_DIR||path.join(homedir(),'Downloads')
const list=dir=>fs.readdirSync(dir,{withFileTypes:true}).filter(f=>f.isFile()&&/^Gemini_Generated_Image_.*\.(png|jpe?g|webp)$/i.test(f.name)).map(f=>f.name)
let inUse=false
export async function reviewDownload(request,cancelled,dir=folder){
 if(inUse)throw Error('另一个视角审核正在等待下载，已停止以避免误认文件')
 inUse=true
 try{
  const before=new Set(list(dir))
  const result=await request()
  if(result.requested!==1)throw Error('未确认单张原图下载')
  const end=Date.now()+90000
  let stable=''
  while(Date.now()<end){
   if(cancelled())throw Error('任务已取消')
   await sleep(800)
   const files=list(dir).filter(f=>!before.has(f))
   if(files.length>1)throw Error('出现多份原图，无法唯一归属，请人工核对')
   if(!files.length)continue
   const file=path.join(dir,files[0])
   const st=fs.lstatSync(file)
   if(!st.isFile()||st.size>80*1024*1024)throw Error('图片不是普通文件或超出大小上限')
   const sig=[file,st.ino,st.size,st.mtimeMs].join(':')
   if(!st.size||sig!==stable||fs.existsSync(file+'.part')){stable=sig;continue}
   const qa=await classify(file)
   if(!qa.pixels)throw Error("文件未通过完整解码，请核对下载")
   if(list(dir).filter(f=>!before.has(f)).length!==1||fs.statSync(file).mtimeMs!==st.mtimeMs)throw Error('下载文件发生变化，请人工核对')
   return {...result,verified:true,file,sha256:createHash('sha256').update(fs.readFileSync(file)).digest('hex'),qa}
  }
  throw Error('未发现已完成的 Gemini 原图，请检查 Firefox 下载目录或保存对话框')
 }finally{inUse=false}
}

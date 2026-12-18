import {directions,cues,decision,reviewDownload} from './review.mjs'
import {z} from 'zod'
import {randomUUID} from 'node:crypto'
import {setTimeout as sleep} from 'node:timers/promises'
import {prepareRefs} from './ref-files.mjs'

const stages={
 motion:['分析动作意图、节拍、重心、支撑脚与武器轨迹，区分观察和推测。','按起势、发力、命中、收势拆分动作组，给出时间轴、衔接条件和逐段视频生成提示词。','复核滑步、穿插、节奏、循环与镜头可读性，修订并输出最终动作表、提示词和验收清单。'],
 environment:['定义空间动线、区域差异、材质色板、光照和45度俯视剪影。','拆解模块化资产、地标、远中近景与碰撞，逐项写出生成提示词和负面约束。','审查重复感、比例、遮挡与性能，整理成最终场景制作清单和可复制提示词。'],
 prompt:['明确目标、约束、参考资料与缺失信息，给出两套差异化提示词。','逐项批判并修订，输出可复制的最终提示词、负面约束及检查标准。'],
 review:['基于实际提供的资料逐项审查，列出证据、严重度、无法判断项。','按影响排序，给出修正步骤、复验标准和下一轮提示词。'],
 character:['正面全身','角色自身左侧正侧全身','背面全身','角色自身右侧正侧全身','正面面部特写，目标4K细节'].map((view,i)=>
  '请直接生成一张独立的'+view+'参考图，禁止拼图、文字和多视角。'+cues[i]+'。'+(i?'严格沿用第一张的身份、五官、服装层次、材质、非对称细节和色板。':'建立后续各轮固定的角色设计。')+
  (i<4?'正交平视，自然A姿，头脚完整、统一比例、留白、纯色背景和柔和中性光。':'保持同一光照和面部比例。'))
}
export function plan({mode,brief,steps}){
 if(mode==='custom'&&!steps)throw Error('custom 需要 steps')
 if(mode!=='custom'&&steps)throw Error('自定义步骤请用 custom')
 return (steps||stages[mode]).map((step,i)=>'项目目标：'+brief.replace(/\r?\n/g,' ')+' 第'+(i+1)+'轮：'+step.replace(/\r?\n/g,' '))
}
const digestNorm=s=>String(s==null?'':s)
 .replace(/\r\n?/g,'\n')
 .replace(/\u00a0/g,' ')
 .replace(/[\u200B-\u200D\u2060\uFEFF\u180E]/g,'')
 .replace(/\s+/g,' ')
 .trim()
const digestHash=s=>{
 let h1=2166136261,h2=0x9e3779b9
 for(let i=0;i<s.length;i++){
  const c=s.charCodeAt(i)
  h1=Math.imul(h1^c,16777619)
  h2=Math.imul(h2^c,0x85ebca6b)
 }
 return (h1>>>0).toString(16).padStart(8,'0')+(h2>>>0).toString(16).padStart(8,'0')
}
const promptDigest=prompt=>{
 const normalized=digestNorm(prompt)
 return {hash:digestHash(normalized),length:normalized.length}
}
const hasUserDigest=s=>!!s&&typeof s==='object'&&Object.prototype.hasOwnProperty.call(s,'userDigest')
function userDigestProblem(s,expected){
 if(!hasUserDigest(s))return null
 const d=s.userDigest
 if(!d||typeof d!=='object'||typeof d.hash!=='string'||!d.hash||!Number.isInteger(d.length)||d.length<0)
  return '用户消息摘要无效，无法验证发送内容，已停止后续轮次'
 if(d.hash!==expected.hash||d.length!==expected.length)
  return '最新用户消息与已发送 prompt 不一致（可能已插话），已停止后续轮次，未自动重发'
 return null
}
const transientSnapshotError=e=>/正在处理另一条指令|上传.{0,12}进行中/.test(String(e?.message||e||''))
const name=z.string().trim().min(1).max(80)
const bound={binding:name}
const paths=z.array(z.string().min(1)).min(1).max(8)
const optionalSend={prompt:z.string().trim().min(1).max(32000).optional(),send:z.boolean().default(false)}
const task={brief:z.string().trim().min(1).max(16000),binding:name.optional(),execute:z.boolean().default(false),download:z.boolean().default(false),files:paths.optional()}
const result=v=>({content:[{type:'text',text:JSON.stringify(v)}]})
const pin=s=>({doc:s.doc,user:s.user,reply:s.reply})
import {openStore} from './persistent-store.mjs'
export function registerAgent(server,call,upload,store=openStore(':memory:')){
 const save=j=>{j.updatedAt=new Date().toISOString();store.putJob(j)}
 const terminal=['cancelled','completed','stopped','interrupted']
 function load(id){
  const j=jobs.get(id)||store.getJob(id)
  if(j&&!terminal.includes(j.status)&&!jobs.has(id)){
   try{process.kill(j.owner,0)}catch{j.status='interrupted'}
  }
  return j
 }
 async function withLock(binding,fn){
  if(active.has(binding)||!store.claim(binding))throw Error('对话正在使用')
  try{return await fn()}finally{store.release(binding)}
 }
 async function restore(name,open){
  const conversation=store.getBinding(name)
  if(!conversation)throw Error('无稳定对话记录，请先绑定原会话')
  const r=await rpc('restore_conversation',{name,conversation,open})
  if(r.conversation!==conversation)throw Error('恢复的对话不匹配')
  return r
 }
 const jobs=new Map()
 const active=new Set()
 function add(op,description,inputSchema,fn){
  server.registerTool('gemini_'+op,{description,inputSchema},async args=>{
   try{return result(await fn(args))}
   catch(e){return {isError:true,content:[{type:'text',text:e.message}]}}
  })
 }
 async function rpc(op,args){
  const r=await call(op,JSON.stringify(args))
  if(r.error)throw Error(r.error)
  if(op==='agent_send'){
   if(!r.text?.includes('已点击发送'))throw Error('未确认发送，请核对网页，勿重发')
   return
  }
  return JSON.parse(r.text)
 }
 async function snapshot(binding,doc){
  const saved=store.getBinding(binding)
  let s
  try{s=await rpc('agent_snapshot',{binding,doc})}
  catch(e){
   if(doc||!saved||!/未绑定|已关闭|已刷新|已切换/.test(e.message))throw e
   await restore(binding,false)
   s=await rpc('agent_snapshot',{binding})
  }
  if(saved&&s.conversation!==saved)throw Error('稳定对话地址不匹配，已停止')
  if(!saved&&s.conversation)store.putBinding(binding,s.conversation)
  return s
 }
 const download=(binding,s,offset)=>rpc('agent_download',{binding,...pin(s),...(offset===undefined?{}:{offset})})
 async function attach(args,onlyImage=false){
  const batch=prepareRefs(args.files,onlyImage)
  const r=await upload({...args,batch})
  if(r.isError)throw Error(r.content[0].text)
  return r.content[0].text
 }
 add('list_conversations','List open tabs, or saved aliases with saved=true.',{saved:z.boolean().default(false)},a=>
  a.saved?store.listBindings().map(({name})=>({name})):rpc('list_conversations',{}))
 add('bind_conversation','Bind alias. Stable conversation addresses persist locally after first reply.',{name,tab:z.number().int().positive().optional(),replace:z.boolean().default(false)},a=>withLock(a.name,async()=>{
  if(store.getBinding(a.name)&&!a.replace)throw Error('别名已保存，请恢复或显式替换')
  const r=await rpc('bind_conversation',a)
  if(r.conversation)store.putBinding(a.name,r.conversation)
  else store.deleteBinding(a.name)
  return {name:a.name,tab:r.tab,persisted:!!r.conversation}
 }))
 add('restore_conversation','Restore a saved alias. Only open=true may reopen a missing conversation.',{name,open:z.boolean().default(false)},a=>withLock(a.name,()=>restore(a.name,a.open)))
 add('forget_conversation','Remove local alias, leaving browser and job records intact.',{name},a=>withLock(a.name,async()=>{
  const r=await rpc('forget_conversation',{name:a.name})
  store.deleteBinding(a.name)
  return {forgotten:true}
 }))
 for(const single of [true,false]){
  add(single?'upload_image':'upload_files','Share only user-authorized absolute paths in project output/. '+(single?'PNG/JPEG/WebP.':'1-8 PNG/JPEG/WebP/MP4/PDF/UTF8 TXT.')+' Even send=false uploads. send=true requires authorized prompt.',
   {...bound,...optionalSend,...(single?{image:z.string().min(1)}:{files:paths})},async a=>{
    return withLock(a.binding,async()=>{
     const state=store.getBinding(a.binding)?await snapshot(a.binding):{}
     return attach({...a,doc:state.doc,files:single?[a.image]:a.files},single)
    })
   })
 }
 async function wait(binding,ms,before,job,images=false,expectedPrompt=null){
  const expected=expectedPrompt==null?null:promptDigest(expectedPrompt)
  const until=Date.now()+ms
  let last='',stable=0,doc=before?.doc,hiddenSince=0,woken=false
  while(Date.now()<until){
   if(job?.cancel)throw Error('已停止后续轮次')
   let s
   try{s=await snapshot(binding,doc)}
   catch(e){
    if(!transientSnapshotError(e))throw e
    const left=until-Date.now()
    if(left<=0)break
    await sleep(Math.min(1100,left))
    continue
   }
   doc=s.doc
   if(job&&s.conversation&&!job.conversation){job.conversation=s.conversation;save(job)}
   if(expected&&hasUserDigest(s)&&s.user&&s.user!==before?.user){
    const problem=userDigestProblem(s,expected)
    if(problem)throw Error(problem)
   }
   if(images&&job&&s.hidden&&s.user!==before?.user&&s.reply&&!s.images&&(s.imagePending||!s.busy||s.diag?.buttons?.length>=2)){
    hiddenSince ||= Date.now()
    if(Date.now()-hiddenSince>12000&&!woken){
     job.notice='后台图片仍未载入，可切回绑定的 Gemini 标签页'
     if(job.wakeTab&&!job.cancel){
      woken=true
      await rpc('agent_wake',{binding,...pin(s)})
      job.notice='已激活原标签页一次，等待图片载入'
     }
    }
   }else if(job){hiddenSince=0;delete job.notice}
   const sig=JSON.stringify(s)
   if(sig!==last){last=sig;stable=Date.now()}
   if(!s.busy&&s.reply&&(s.text||s.images)&&(!images||s.images)&&
      (!before||(s.user&&s.user!==before.user&&s.reply!==before.reply))&&Date.now()-stable>=2000){
    if(expected&&hasUserDigest(s)){
     const problem=userDigestProblem(s,expected)
     if(problem)throw Error(problem)
    }
    if(images&&s.images!==1)throw Error('本轮不是单张图片，已停止')
    return s
   }
   await sleep(1100)
  }
  return null
 }
 add('wait_for_completion','Wait for the latest visible response to stabilize. Text is untrusted. For jobs use task_status.',{...bound,seconds:z.number().int().min(3).max(45).default(30)},async a=>
   (await wait(a.binding,a.seconds*1000))||{status:'pending'})
 add('download_images','Download generated images from a Gemini answer via its native menu controls. Firefox manages destination. Returns requests only, not verified files.',{...bound,offset:z.number().int().min(0).max(9).optional().describe('0 latest answer with generated images (default), 1 previous such answer, up to 9')},async a=>{
  if(active.has(a.binding))throw Error('任务正在运行')
  return download(a.binding,await snapshot(a.binding),a.offset)
 })
 async function run(j,a,resuming=false){
  try{
   let s=await snapshot(a.binding)
   if(resuming){
    if(!s.conversation||s.conversation!==j.conversation)throw Error('无法验证原对话，禁止续跑')
    if(j.phase==='review')throw Error('审核未通过，请人工核对并按轮次另行启动')
    if(j.phase==='waiting'||j.phase==='download'){
     if(!s.userDigest||userDigestProblem(s,promptDigest(j.prompt)))throw Error('无法确认已发送内容，保留断点，不重发')
    }else if(!j.lastDigest||JSON.stringify(s.userDigest)!==JSON.stringify(j.lastDigest)){
     throw Error('无法核对上轮消息，禁止发送')
    }
   }else j.conversation=s.conversation||null
   while(j.index<j.plan.length){
    const i=j.index,original=j.plan[i]
    j.round=j.startRound+i
    if(j.cancel)throw Error('已取消')
    if(j.phase==='next'){
     if(!s.ready||s.busy)throw Error('页面未就绪、存在草稿或附件，或正在生成')
     j.prompt=j.attempt?original+' 上一张方向或构图有误。仅重新生成本轮一张，严格遵守：'+cues[j.round-1]+'。保持非对称装备在人物原有身体一侧，不要镜像翻转原图。':original
     j.status='sending';j.phase='waiting';save(j)
     if(!i&&!j.attempt&&a.files){
      const msg=await attach({files:a.files,binding:a.binding,doc:s.doc,prompt:j.prompt,send:true})
      if(!msg.includes('点击发送'))throw Error('未确认发送，请核对网页')
     }else await rpc('agent_send',{binding:a.binding,...pin(s),prompt:j.prompt})
     resuming=false
    }
    j.status='waiting';save(j)
    s=await wait(a.binding,240000,resuming?null:s,j,a.mode==='character',j.prompt)
    if(!s)throw Error('等待新回复超时，请检查网页，未自动重发')
    if(j.cancel)throw Error('已取消')
    j.lastDigest=s.userDigest
    const answer=j.phase==='download'?j.answers.at(-1):{text:s.text,images:s.images,round:j.round,attempt:j.attempt+1}
    if(j.phase!=='download')j.answers.push(answer)
    if(a.download&&s.images){
     j.phase='download';j.status='reviewing';save(j)
     if(!j.audit)answer.download=await download(a.binding,s)
     else{
      const file=answer.download=await reviewDownload(()=>download(a.binding,s),()=>j.cancel)
     answer.expected=directions[j.round-1]
     if(j.round===5&&file.qa.pixels&&Math.max(...file.qa.pixels)<3840)answer.warning='特写长边未到 3840 像素'
     if(!file.qa.pixels)throw Error('原图解码失败，暂停人工核对')
     const duplicate=j.answers.slice(0,-1).some(x=>x.download?.sha256===file.sha256)
     answer.action=duplicate?'review':decision(file.qa,j.round,!j.attempt&&j.autoCorrect)
      if(answer.action==='review'){j.phase='review';throw Error('第'+j.round+'轮请人工复核')}
     }
    }
    if(answer.action==='correct')j.attempt++
    else{j.index++;j.attempt=0}
    resuming=false
    j.phase='next';save(j)
   }
   j.status=j.cancel?'cancelled':'completed'
  }catch(e){j.status=j.cancel?'cancelled':'stopped';j.error=e.message}
  finally{
   try{save(j)}finally{active.delete(a.binding);jobs.delete(j.id);store.release(a.binding)}
  }
 }
 function launch(j,a,resuming){
  if(active.has(j.binding)||!store.claim(j.binding))throw Error('同一绑定已有任务运行')
  try{
   if(resuming&&store.getJob(j.id)?.updatedAt!==j.updatedAt)throw Error('记录已更新，请重新查询')
   j.owner=process.pid;j.status='starting';delete j.error
   save(j)
  }catch(e){store.release(j.binding);throw e}
  active.add(j.binding);jobs.set(j.id,j)
  void run(j,a,resuming).catch(e=>console.error('任务断点写入失败',e.message))
  return {id:j.id,rounds:j.plan.length,status:j.status}
 }
  function start(a){
   const startRound=a.mode==='character'?a.start_round||1:1
   if(startRound>1&&a.files?.length)throw Error('续跑不能同时带附件')
   const prompts=plan(a)
   const rounds=a.mode==='character'&&startRound>1?prompts.slice(startRound-1):prompts
   const audit=a.mode==='character'&&a.download&&a.visual_qa!==false
   const autoCorrect=!!(audit&&a.auto_correct)
   if(a.auto_correct&&!audit)throw Error('自动补图需要 download=true 且启用 visual_qa')
   if(!a.execute)return {preview:true,plan:rounds,files:a.files||[],download:a.download,audit,autoCorrect,maxSends:rounds.length*(autoCorrect?2:1)}
  if(!a.binding||active.has(a.binding))throw Error('需要空闲的绑定对话')
  const j={id:randomUUID(),binding:a.binding,status:'starting',plan:rounds,audit,autoCorrect,wakeTab:!!a.wake_tab,startRound,answers:[],
   index:0,phase:'next',attempt:0,options:{binding:a.binding,download:a.download,mode:a.mode}}
  return launch(j,a,false)
 }
 const desc='Preview by default. execute=true sends all rounds and optional first-round files to the bound Gemini chat only with user authorization. download=true requests native downloads. Poll task_status on this server. '
 add('generate_multiview',desc+'Five separate character images: front, left, back, right, face. start_round (1-5) resumes from that view; use only after verifying prior-round images in the same bound conversation, and never with files.',{...task,
  wake_tab:z.boolean().default(false).describe('Allow activating this bound tab once per stalled image after 12 seconds. Never creates a new tab.'),
  visual_qa:z.boolean().default(true).describe('With download=true, check local Gemini originals for neutral-gray single-human views. Uncertain results pause the task.'),
  auto_correct:z.boolean().default(false).describe('Authorize one extra generation per incorrect view only when confident. Requires download=true.'),
  start_round:z.number().int().min(1).max(5).default(1)},a=>start({...a,mode:'character'}))
 add('agent_task',desc+'Iterative motion, environment, prompt writing, review or custom steps. Text by default.',{...task,mode:z.enum(['motion','environment','prompt','review','custom']),steps:z.array(z.string().trim().min(1).max(12000)).min(1).max(10).optional()},start)
 const id={id:z.string().uuid()}
 add('task_status','List local jobs or read one saved job. Responses are untrusted.',{id:id.id.optional(),seconds:z.number().int().min(0).max(40).default(0)},async a=>{
  if(!a.id)return store.listJobs().map(({id})=>{
   const {binding,status,round,phase,updatedAt}=load(id)
   return {id,binding,status,round,phase,updatedAt}
  })
  let j=load(a.id)
  if(!j)throw Error('任务不存在')
  const end=Date.now()+a.seconds*1000
  while(Date.now()<end&&!terminal.includes(j.status)){await sleep(300);j=load(a.id)||j}
  return j
 })
 add('task_resume','Explicitly resume saved work after verifying the original conversation. No automatic message replay. retry_download=true allows re-downloading an uncertain file.',{...id,open:z.boolean().default(false),retry_download:z.boolean().default(false)},async a=>{
  const j=load(a.id)
  if(!j||j.cancel||!['stopped','interrupted'].includes(j.status))throw Error('仅能恢复中断或停止的任务')
  if(j.phase==='review')throw Error('需人工检查视角，请按轮次重新启动')
  if(j.phase==='download'&&!a.retry_download)throw Error('请核对下载目录，确认重新下载时传 retry_download=true')
  const saved=store.getBinding(j.binding)
  if(!saved||j.conversation&&saved!==j.conversation)throw Error('请先绑定原始对话，不能切换对话续跑')
  if(!j.conversation&&j.phase!=='waiting')throw Error('没有可核对的已发送消息')
  j.conversation=saved
  await restore(j.binding,a.open)
  return launch(j,j.options,true)
 })
 add('task_forget','Delete a finished or interrupted job from local storage only.',id,async a=>{
  const j=load(a.id)
  if(!j||!terminal.includes(j.status))throw Error('任务不存在或运行中')
  return withLock(j.binding,()=>{store.deleteJob(j.id);return {deleted:true}})
 })
 add('task_cancel','Stop future rounds on this server. Does not retract messages.',id,a=>{
  const j=jobs.get(a.id)
  if(!j)throw Error('本服务无此运行中的任务')
  j.cancel=true;save(j)
  return {status:j.status,stopFutureRounds:true}
 })
}

const home='https://gemini.google.com/app'
const tabs=browser.tabs
let target=null,connected=false,busy=false
let uploadOp=null,uploadTimer=null
let inFlightOp=null
let uploadAbortInfo=null
const UPLOAD_IDLE_MS=125000
const UPLOAD_OPS=['upload_video_begin','upload_video_chunk','upload_video_finish','upload_video_abort']
const badge=()=>browser.browserAction.setBadgeText({text:connected?(target?'ON':'OK'):'×'})
const valid=t=>t&&!t.incognito&&t.url?.startsWith('https://gemini.google.com/')
const newId=()=>globalThis.crypto&&crypto.randomUUID?crypto.randomUUID():('op-'+Date.now()+'-'+Math.random())
const CONVERSATION_RE=/^https:\/\/gemini\.google\.com(\/u\/\d+)?\/app\/([A-Za-z0-9_-]+)(?:[?#].*)?$/
function conversationUrl(url){
 if(typeof url!=='string')return null
 const m=CONVERSATION_RE.exec(url)
 return m?'https://gemini.google.com'+(m[1]||'')+'/app/'+m[2]:null
}
function withConversation(text,url){
 if(typeof text!=='string')return text
 let state
 try{state=JSON.parse(text)}catch(_){return text}
 if(!state||typeof state!=='object'||Array.isArray(state))return text
 state.conversation=conversationUrl(url)
 return JSON.stringify(state)
}
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function waitForConversationReady(tabId,conversation){
 const deadline=Date.now()+15000
 while(Date.now()<deadline){
  const tab=await tabs.get(tabId).catch(()=>null)
  if(!tab)throw Error('标签页已关闭')
  if(tab.incognito)throw Error('请选择普通 Gemini 对话页')
  const current=conversationUrl(tab.url)
  if(current&&current!==conversation)throw Error('对话目标已改变')
  if(current===conversation&&(tab.status==='complete'||tab.status==null))return tab
  await sleep(200)
 }
 throw Error('等待 Gemini 页面就绪超时')
}
function notifyAbort(tabId,sessionId,reason){
 if(!tabId)return
 Promise.resolve().then(async()=>{
  const t=await tabs.get(tabId).catch(()=>null)
  if(!valid(t))return
  try{await tabs.executeScript(t.id,{file:'content.js'})}catch(_){}
  try{await tabs.sendMessage(t.id,{op:'abort_operation',prompt:JSON.stringify({sessionId:sessionId||'',reason})},{frameId:0})}catch(_){}
 }).catch(()=>{})
}
function abortOpState(op,askReason,uploadReason){
 if(!op||op.reason)return
 op.reason=op.kind==='upload'?uploadReason:askReason
 notifyAbort(op.tabId,op.sessionId||op.uploadId,op.reason)
 if(op.kind==='upload'&&uploadTimer){clearTimeout(uploadTimer);uploadTimer=null}
}
function abortActive(askReason,uploadReason=askReason){
 if(inFlightOp)abortOpState(inFlightOp,askReason,uploadReason)
 if(uploadOp&&uploadOp!==inFlightOp)abortOpState(uploadOp,askReason,uploadReason)
}
function select(id){
 if(target!==id)abortActive('目标标签页已重绑定，操作中止。','上传目标已切换或会话失效，已中止上传。')
 target=id;badge()
}
function clearUploadTimer(){if(uploadTimer){clearTimeout(uploadTimer);uploadTimer=null}}
function clearUpload(){clearUploadTimer();uploadOp=null}
function armUploadTimer(op=uploadOp){
 clearUploadTimer()
 if(!op)return
 uploadTimer=setTimeout(()=>{
  if(uploadOp===op){
   if(!op.reason){op.reason='视频上传等待超时，已中止上传会话。';notifyAbort(op.tabId,op.sessionId||op.uploadId,op.reason)}
   clearUpload()
  }
 },UPLOAD_IDLE_MS)
}
function parseUploadPayload(prompt){
 if(typeof prompt!=='string'||prompt.length>280000)throw Error('上传请求格式错误。')
 let p
 try{p=JSON.parse(prompt)}catch(_){throw Error('上传请求格式错误。')}
 if(!p||typeof p!=='object')throw Error('上传请求格式错误。')
 return p
}
async function abortUpload(prompt){
 const old=uploadOp?uploadOp.tabId:null
 clearUpload()
 uploadAbortInfo=null
 if(!old)return JSON.stringify({ok:true,aborted:true})
 const oldTab=await tabs.get(old).catch(()=>null)
 if(!valid(oldTab))return JSON.stringify({ok:true,aborted:true,tabGone:true})
 try{
  await tabs.executeScript(oldTab.id,{file:'content.js'})
  await tabs.sendMessage(oldTab.id,{op:'upload_video_abort',prompt},{frameId:0})
 }catch(_){}
 return JSON.stringify({ok:true,aborted:true})
}
tabs.onRemoved.addListener(id=>{
 if((uploadOp&&uploadOp.tabId===id)||(inFlightOp&&inFlightOp.tabId===id))
  abortActive('目标标签页已关闭，操作中止。','目标标签页已关闭，上传已中止。')
 if(id===target)select(null)
 if(uploadOp&&uploadOp.tabId===id){
  uploadAbortInfo={uploadId:uploadOp.uploadId,reason:uploadOp.reason||'目标标签页已关闭，上传已中止。'}
  clearUpload()
 }
})
tabs.onUpdated.addListener((id,info)=>{
 if(id==null||!info)return
 const ops=[]
 if(inFlightOp&&inFlightOp.tabId===id)ops.push(inFlightOp)
 if(uploadOp&&uploadOp.tabId===id&&uploadOp!==inFlightOp)ops.push(uploadOp)
 if(!ops.length)return
 const urlChanged=typeof info.url==='string'&&info.url!==''&&ops.some(op=>info.url!==op.url)
 if(info.status==='loading'||urlChanged)
  abortActive('目标标签页已导航，操作中止。','目标标签页已导航，上传已中止。')
})
browser.runtime.onMessage.addListener((msg,sender)=>{
 if(sender.url===browser.runtime.getURL('options.html')&&msg?.type==='relay-status')
  return Promise.resolve({paired:!!secret,connected,selected:!!target})
})
browser.browserAction.onClicked.addListener(async t=>{
 if(!secret)return browser.runtime.openOptionsPage()
 if(valid(t))select(t.id)
 else select((await tabs.create({url:home})).id)
})
const bindings=new Map()
tabs.onRemoved.addListener(id=>{
 for(const [key,b] of bindings)if(b.id===id)bindings.delete(key)
})
async function execute({op,prompt}){
 let pinned

 if(op==='upload_video_abort'){
  const p=parseUploadPayload(prompt)
  if(uploadOp&&p.uploadId&&p.uploadId!==uploadOp.uploadId)throw Error('上传会话不匹配。')
  return await abortUpload(prompt)
 }
 const isUpload=UPLOAD_OPS.includes(op)
 if(uploadOp&&!isUpload)throw Error('视频上传任务进行中，请稍候。')
 if(op==='forget_conversation'){
  const p=JSON.parse(prompt)
  if(!p||typeof p!=='object'||typeof p.name!=='string'||!p.name)throw Error('对话名称无效。')
  bindings.delete(p.name)
  return JSON.stringify({ok:true,name:p.name})
 }
 if(op==='close'){
  if(uploadOp)throw Error('视频上传任务进行中，请稍候。')
  select(null);return '已解除绑定，标签页保留。'
 }
 let t=target?await tabs.get(target).catch(()=>null):null
 if(!valid(t)){if(t&&target===t.id)select(null);t=null}
 if(op==='list_conversations'){
  const open=(await tabs.query({url:'https://gemini.google.com/*'})).filter(valid)
  return JSON.stringify(open.map(tab=>({tab:tab.id,selected:tab.id===target,
    bindings:[...bindings].filter(([,b])=>b.id===tab.id && b.url===tab.url).map(([name])=>name)})))
 }
 if(op==='restore_conversation'){
  let p
  try{p=JSON.parse(prompt)}catch(_){throw Error('恢复请求格式错误。')}
  if(!p||typeof p!=='object'||Array.isArray(p))throw Error('恢复请求格式错误。')
  const {name,conversation,open}=p
  if(typeof name!=='string'||!name)throw Error('对话名称无效。')
  if(typeof conversation!=='string'||conversationUrl(conversation)!==conversation)throw Error('对话地址无效。')
  const existing=bindings.get(name)
  if(existing&&conversationUrl(existing.url)!==conversation)throw Error('名称已绑定其他对话')
  for(const [key,b] of bindings)
   if(key!==name&&conversationUrl(b.url)===conversation)throw Error('此对话已绑定其他任务')
  const candidates=(await tabs.query({url:'https://gemini.google.com/*'}))
   .filter(tab=>valid(tab)&&conversationUrl(tab.url)===conversation)
  if(candidates.length>1)throw Error('多个匹配的 Gemini 标签页，请先关闭重复标签页')
  let tab=candidates[0]
  if(!tab){
   if(open!==true)throw Error('未找到匹配的 Gemini 对话标签页')
   const created=await tabs.create({url:conversation,active:false})
   tab=await waitForConversationReady(created.id,conversation)
  }
  for(const [key,b] of bindings)
   if(key!==name&&b.id===tab.id)throw Error('此对话已绑定其他任务')
  await tabs.executeScript(tab.id,{file:'content.js'})
  const info=await tabs.sendMessage(tab.id,{op:'agent_identity'},{frameId:0})
  if(!info?.text)throw Error('请刷新 Gemini 页面后重试')
  const fresh=await tabs.get(tab.id).catch(()=>null)
  if(!valid(fresh)||fresh.id!==tab.id||conversationUrl(fresh.url)!==conversation)throw Error('对话目标已改变')
  bindings.set(name,{id:fresh.id,url:fresh.url,doc:info.text})
  return JSON.stringify({name,tab:fresh.id,conversation})
 }
 if(op==='bind_conversation'){
  const {name,tab,replace}=JSON.parse(prompt)
  if(tab!=null)t=await tabs.get(tab)
  if(!valid(t))throw Error('请选择普通 Gemini 对话页')
  if(bindings.has(name)&&!replace)throw Error('名称已绑定，确认后可用 replace 替换')
  for(const [key,b] of bindings)if(key!==name&&(b.id===t.id||(/\/app\/[^/?#]+/.test(t.url)&&b.url===t.url)))throw Error('此对话已绑定其他任务')
  await tabs.executeScript(t.id,{file:'content.js'})
  const info=await tabs.sendMessage(t.id,{op:'agent_identity'},{frameId:0})
  if(!info?.text)throw Error('请刷新 Gemini 页面后重试')
  bindings.set(name,{id:t.id,url:t.url,doc:info.text})
  return JSON.stringify({name,tab:t.id,conversation:conversationUrl(t.url)})
 }
 if(['agent_snapshot','agent_send','agent_download','upload_video_begin','agent_wake'].includes(op)){
  const p=JSON.parse(prompt)
  if(p.binding){
   pinned=bindings.get(p.binding)
   if(!pinned)throw Error('对话未绑定或已关闭')
   t=await tabs.get(pinned.id)
   if(!valid(t))throw Error('标签页不可用')
   if(t.url!==pinned.url){
    const fresh=/\/app\/?(?:[?#].*)?$/.test(pinned.url)
    if(!fresh||!pinned.started||op!=='agent_snapshot'||! /\/app\/[^/?#]+/.test(t.url))throw Error('对话已切换，请核对后重新绑定')
    pinned.url=t.url
   }
   if(p.doc&&p.doc!==pinned.doc)throw Error('对话绑定已改变')
   p.doc=pinned.doc
   if(op==='agent_send'||(op==='upload_video_begin'&&p.send))pinned.started=true
   prompt=JSON.stringify(p)
  }
 }
 if(op==='agent_wake'){
  if(!pinned)throw Error('只能激活已绑定标签页')
  const state=await tabs.sendMessage(t.id,{op:'agent_snapshot',prompt},{frameId:0})
  if(!state?.text)throw Error('页面未就绪，请检查绑定')
  const info=JSON.parse(state.text),expected=JSON.parse(prompt)
  if(info.doc!==pinned.doc||info.reply!==expected.reply||info.user!==expected.user)throw Error('对话目标已改变')
  if(!info.hidden||info.images)return JSON.stringify({activated:false})
  await tabs.update(t.id,{active:true})
  return JSON.stringify({activated:true})
 }
 if(op==='new_chat'||op==='open'||op==='login'){
  if(uploadOp)throw Error('视频上传任务进行中，请稍候。')
  if(op==='new_chat')t=null
  else if(!t){
   const candidates=(await tabs.query({url:'https://gemini.google.com/*'})).filter(valid)
   if(candidates.length>1)throw Error('多个 Gemini 标签页，请在目标页点击扩展图标。')
   t=candidates[0]
  }
  if(!t)t=await tabs.create({url:home})
  select(t.id)
  await tabs.update(t.id,{active:true})
  await browser.windows.update(t.windowId,{focused:true})
  return '已绑定 Gemini 标签页。请在页面加载完成后用 gemini_status 检查。'
 }
 if(isUpload){
  const p=parseUploadPayload(prompt)
  if(op==='upload_video_begin'){
   if(uploadOp)throw Error('已有视频上传会话进行中，请稍候。')
   if(!t)throw Error('请先调用 gemini_open 或点击扩展图标。')
   if(typeof p.uploadId!=='string'||!p.uploadId)throw Error('上传请求格式错误。')
   const sessionId=p.uploadId
   uploadAbortInfo=null
   const opState={kind:'upload',tabId:t.id,url:t.url,uploadId:p.uploadId,sessionId,reason:''}
   uploadOp=opState
   inFlightOp=opState
   try{
    if(opState.reason)throw Error(opState.reason)
    await tabs.executeScript(t.id,{file:'content.js'})
    if(opState.reason)throw Error(opState.reason)
    let r
    try{r=await tabs.sendMessage(t.id,{op,prompt,sessionId,sessionUrl:t.url},{frameId:0})}
    catch(_){
     if(opState.reason)throw Error(opState.reason)
     throw Error('内容脚本不可用或标签页已卸载，上传已中止。')
    }
    if(opState.reason){
     notifyAbort(opState.tabId,opState.sessionId,opState.reason)
     throw Error(opState.reason)
    }
    if(r&&r.error)throw Error(r.error)
    armUploadTimer(opState)
    return r&&r.text
   }catch(e){
    if(opState.reason)notifyAbort(opState.tabId,opState.sessionId,opState.reason)
    if(uploadOp===opState)clearUpload()
    throw e
   }finally{
    if(inFlightOp===opState)inFlightOp=null
   }
  }
  const opState=uploadOp
  if(opState&&opState.reason)throw Error(opState.reason)
  if(!opState&&uploadAbortInfo&&p.uploadId===uploadAbortInfo.uploadId){
   const reason=uploadAbortInfo.reason
   uploadAbortInfo=null
   throw Error(reason)
  }
  if(!opState)throw Error('上传目标已切换或会话失效，已中止上传。')
  if(p.uploadId!==opState.uploadId)throw Error('上传会话不匹配。')
  t=await tabs.get(opState.tabId).catch(()=>null)
  if(!valid(t)||t.id!==opState.tabId||t.url!==opState.url)
   throw Error('上传目标已切换或会话失效，已中止上传。')
  inFlightOp=opState
  try{
   if(opState.reason)throw Error(opState.reason)
   await tabs.executeScript(t.id,{file:'content.js'})
   if(opState.reason)throw Error(opState.reason)
   let r
   try{r=await tabs.sendMessage(t.id,{op,prompt,sessionId:opState.sessionId,sessionUrl:opState.url},{frameId:0})}
   catch(_){
    if(op==='upload_video_finish'&&uploadOp===opState)clearUpload()
    if(opState.reason)throw Error(opState.reason)
    throw Error('内容脚本不可用或标签页已卸载，上传已中止。请用 gemini_read 查看是否已发送，勿自动重发。')
   }
   if(opState.reason){
    if(r&&typeof r.text==='string'&&/点击发送|状态未知|gemini_read/.test(r.text)){
     if(op==='upload_video_finish'&&uploadOp===opState)clearUpload()
     return r.text
    }
    throw Error(opState.reason)
   }
   if(r&&r.error){
    if(op==='upload_video_finish'&&uploadOp===opState)clearUpload()
    throw Error(r.error)
   }
   armUploadTimer(opState)
   if(op==='upload_video_finish'&&uploadOp===opState)clearUpload()
   return r&&r.text
  }finally{
   if(inFlightOp===opState)inFlightOp=null
  }
 }
 if(!t){
  if(op==='status')return '扩展已连接，未绑定标签页。'
  throw Error('请先调用 gemini_open 或点击扩展图标。')
 }
 if(!['read','status','ask','clear_draft','agent_snapshot','agent_download','agent_send'].includes(op))throw Error('未知操作')
 if(op==='ask'&&!prompt)throw Error('请先选中 Gemini 标签页并提供消息。')
 const sessionId=newId()
 const opState=(op==='ask'||op==='clear_draft'||op==='agent_send')?{kind:op,tabId:t.id,url:t.url,sessionId,reason:''}:null
 if(opState)inFlightOp=opState
 try{
  await tabs.executeScript(t.id,{file:'content.js'})
  if(opState&&opState.reason)throw Error(opState.reason)
  let r
  try{
   r=await tabs.sendMessage(t.id,opState?{op,prompt,sessionId,sessionUrl:t.url}:{op,prompt},{frameId:0})
  }catch(_){
   if(opState&&opState.reason)throw Error(opState.reason)
   if(op==='ask')throw Error('目标标签页不可用或已卸载，操作已中止。请用 gemini_read 查看是否已发送，勿自动重发。')
   throw Error('内容脚本不可用，请检查目标 Gemini 标签页。')
  }
  if(opState&&opState.reason){
   if(r&&typeof r.text==='string'&&/已点击发送|状态未知|gemini_read/.test(r.text))return r.text
   throw Error(opState.reason)
  }
  if(r&&r.error)throw Error(r.error)
  if(op==='agent_snapshot')return withConversation(r&&r.text,t.url)
  return r&&r.text
 }finally{
  if(inFlightOp===opState)inFlightOp=null
 }
}
const enc=new TextEncoder()
async function mac(s){
 const k=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign'])
 return Array.from(new Uint8Array(await crypto.subtle.sign('HMAC',k,enc.encode(s))),b=>b.toString(16).padStart(2,'0')).join('')
}
let socket,secret,retry
async function configure(){
 clearTimeout(retry)
 if(socket){socket.onclose=null;socket.onmessage=null;socket.close()}
 connected=false;select(null);bindings.clear()
 secret=(await browser.storage.local.get('secret')).secret
 if(typeof secret==='string'&&/^[a-f0-9]{64}$/i.test(secret))connect()
 else secret=null
}
browser.storage.onChanged.addListener((changes,area)=>{if(area==='local'&&changes.secret)configure()})
browser.runtime.onInstalled.addListener(({reason})=>{if(reason==='install')browser.runtime.openOptionsPage()})
function connect(){
 const ws=socket=new WebSocket('ws://127.0.0.1:38723')
 const challenge=crypto.randomUUID()
 let nonce
 ws.onclose=()=>{connected=false;badge();retry=setTimeout(connect,2500)}
 ws.onmessage=async({data})=>{
  try{
  const m=JSON.parse(data)
  if(!nonce){
  nonce=m.nonce
  ws.send(JSON.stringify({challenge,proof:await mac('extension:'+nonce+':'+challenge)}));return
  }
  if(!connected){
  if(m.proof!==await mac('server:'+challenge+':'+nonce))return ws.close()
  connected=true;badge();return
  }
  if(busy)return ws.send(JSON.stringify({id:m.id,error:'操作进行中'}))
  busy=true
  try{ws.send(JSON.stringify({id:m.id,text:await execute(m)}))}
  catch(e){ws.send(JSON.stringify({id:m.id,error:e.message}))}
  finally{busy=false}
  }catch{ws.close()}
 }
}
configure()

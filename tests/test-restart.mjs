import {registerAgent} from '../companion/agent.mjs'
import {openStore} from '../companion/persistent-store.mjs'
import {fork} from 'node:child_process'
import {once} from 'node:events'
import {fileURLToPath} from 'node:url'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'
const digest=s=>{
 let a=2166136261,b=0x9e3779b9
 for(const c of s){a=Math.imul(a^c.charCodeAt(0),16777619);b=Math.imul(b^c.charCodeAt(0),0x85ebca6b)}
 return {hash:[a,b].map(h=>(h>>>0).toString(16).padStart(8,'0')).join(''),length:s.length}
}
const conversation='https://gemini.google.com/app/abc'
const tools={}
const wrap=v=>({text:JSON.stringify(v)})
const server={registerTool(n,m,h){tools[n.slice(7)]=async args=>{const r=await h(args);if(r.isError)throw Error(r.content[0].text);return JSON.parse(r.content[0].text)}}}
if(process.send){
 const store=openStore(process.argv[2])
 registerAgent(server,async(op,payload)=>{
  if(op==='bind_conversation')return wrap({tab:1,conversation})
  if(op==='agent_snapshot')return wrap({user:0,reply:0,ready:true,doc:'old',conversation})
  if(op==='agent_send'){
   process.send(JSON.parse(payload).prompt)
   return new Promise(()=>setInterval(()=>{},10000))
  }
  throw Error(op)
 },null,store)
 await tools.bind_conversation({name:'test',tab:1})
 await tools.agent_task({binding:'test',mode:'custom',steps:['first','second'],brief:'test',execute:true})
}else{
 const dir=mkdtempSync(tmpdir()+'/gemini-restart-')
 const child=fork(fileURLToPath(import.meta.url),[dir])
 const [first]=await once(child,'message')
 child.kill('SIGKILL')
 await once(child,'exit')
 const store=openStore(dir)
 let prompt='unrelated',sends=0
 registerAgent(server,async(op,payload)=>{
  if(op==='restore_conversation')return wrap({name:'test',tab:101,conversation})
  if(op==='agent_snapshot')return wrap({doc:'new',user:sends+2,reply:sends+5,userDigest:digest(prompt),text:'answer '+sends,ready:true,conversation})
  if(op==='agent_send'){
   prompt=JSON.parse(payload).prompt
   assert.ok(prompt.endsWith('second'));sends++
   return {text:'已点击发送一次'}
  }
  throw Error(op)
 },null,store)
 const [job]=await tools.task_status({})
 assert.equal(job.status,'interrupted')
 assert.equal(store.getBinding('test'),conversation)
 await tools.task_resume({id:job.id})
 let j=await tools.task_status({id:job.id,seconds:5})
 assert.equal(j.status,'stopped');assert.equal(sends,0)
 prompt=first
 await tools.task_resume({id:job.id})
 j=await tools.task_status({id:job.id,seconds:12})
 assert.equal(j.status,'completed',j.error);assert.equal(sends,1);assert.equal(j.answers.length,2)
 await tools.task_forget({id:job.id});assert.equal(store.listJobs().length,0)
 store.close();rmSync(dir,{recursive:true,force:true})
 console.log('PASS real process interruption; alias persisted; unrelated message blocked; only second step sent; job deletion')
}

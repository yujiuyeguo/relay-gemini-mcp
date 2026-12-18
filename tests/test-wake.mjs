import {registerAgent} from '../companion/agent.mjs'
import assert from 'node:assert/strict'
const handlers={}
let calls=0,sent=false
registerAgent({registerTool:(n,m,h)=>handlers[n]=async a=>JSON.parse((await h(a)).content[0].text)},async(op,data)=>{
 const p=JSON.parse(data)
 if(op==='agent_snapshot')return {text:JSON.stringify({doc:'test',user:Number(sent),reply:Number(sent),hidden:!calls,busy:sent&&!calls,imagePending:sent&&!calls,ready:true,images:calls})}
 if(op==='agent_send'){assert.equal(sent,false);sent=true;return {text:'已点击发送'}}
 assert.equal(op,'agent_wake');assert.equal(p.binding,'test');assert.equal(++calls,1)
 return {text:'{"activated":true}'}
})
const j=await handlers.gemini_generate_multiview({binding:'test',brief:'qa',start_round:5,execute:true,wake_tab:true})
const r=await handlers.gemini_task_status({id:j.id,seconds:25})
assert.equal(r.status,'completed');assert.equal(calls,1)
console.log('PASS one activation on stalled hidden image; one send')

import {WebSocketServer} from 'ws'
import {randomUUID,createHmac} from 'node:crypto'
import {readFileSync,rmSync} from 'node:fs'
import net from 'node:net'
process.umask(0o077)
const key=JSON.parse(readFileSync(process.env.HOME+'/Relay-Gemini/pair.json','utf8')).secret
if(!/^[a-f0-9]{64}$/.test(key))throw Error('Invalid pairing configuration')
if(!process.env.XDG_RUNTIME_DIR)throw Error('XDG_RUNTIME_DIR is required')
const mac=s=>createHmac('sha256',key).update(s).digest('hex')
const ws=new WebSocketServer({host:'127.0.0.1',port:38723,maxPayload:2000000,verifyClient:({origin})=>/^moz-extension:\/\/[a-f0-9-]+$/i.test(origin)})
let peer,pending
function done(data){
 if(!pending)return
 clearTimeout(pending.timer)
 pending.socket.end(JSON.stringify(data))
 pending=null
}
ws.on('connection',c=>{
 const nonce=randomUUID()
 const timer=setTimeout(()=>c.terminate(),4000)
 c.on('error',()=>c.terminate())
 c.on('close',()=>{clearTimeout(timer);if(peer===c){peer=null;done({error:'扩展断开，请先检查网页，避免重复发送。'})}})
 c.send(JSON.stringify({nonce}))
 c.on('message',raw=>{
 try{
 const m=JSON.parse(raw)
 if(c!==peer){
 if(peer||m.proof!==mac('extension:'+nonce+':'+m.challenge))return c.close()
 peer=c;clearTimeout(timer);c.send(JSON.stringify({proof:mac('server:'+m.challenge+':'+nonce)}));return
 }
 if(pending&&m.id===pending.id)done(m)
 }catch{c.close()}
 })
})
const path=process.env.XDG_RUNTIME_DIR+'/relay-gemini.sock'
rmSync(path,{force:true})
net.createServer(socket=>{
 socket.on('error',()=>{})
 let data=''
 socket.setEncoding('utf8')
 socket.on('data',chunk=>{
 data+=chunk
 if(data.length>300000)return socket.destroy()
 if(!data.endsWith('\n'))return
 socket.pause()
 const fail=error=>socket.end(JSON.stringify({error}))
 if(!peer||peer.readyState!==1)return fail('Open Firefox and pair Relay in extension preferences. 请打开 Firefox，在 Relay 设置页配对。')
 if(pending)return fail('正在处理另一条指令。')
 try{
 const {op,prompt}=JSON.parse(data)
 const id=randomUUID()
 pending={socket,id,timer:setTimeout(()=>done({error:'等待超时，请先检查网页。'}),53000)}
 peer.send(JSON.stringify({id,op,prompt}))
 }catch{fail('请求格式错误')}
 })
}).listen(path)

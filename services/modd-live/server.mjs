import http from 'node:http';
import {readFileSync} from 'node:fs';
import {randomBytes,createHash,timingSafeEqual} from 'node:crypto';
import {WebSocketServer,WebSocket} from 'ws';
import {parse,BYTES} from './protocol.mjs';
const secret=process.env.MODD_LIVE_ADMIN_TOKEN;
if(!secret||secret.length<32)throw Error('Set MODD_LIVE_ADMIN_TOKEN (32+ characters)');
const origin=process.env.MODD_LIVE_ORIGIN||'http://localhost:8787';
const hash=s=>createHash('sha256').update(s).digest('hex');
const token=()=>randomBytes(32).toString('hex');
const rooms=new Map(), peers=new Set();
function end(r){rooms.delete(r.id);for(const s of r.sockets)s.close(4000,'Room ended')}
const server=http.createServer((req,res)=>{
 res.setHeader('Cache-Control','no-store');res.setHeader('Content-Type','application/json');
 const reply=(code,data)=>{res.writeHead(code);res.end(JSON.stringify(data))};
 if(req.url==='/health'&&req.method==='GET')return reply(200,{ok:true});
 const assets={'/':'index.html','/browser.mjs':'browser.mjs','/drift.mjs':'drift.mjs','/protocol.mjs':'protocol.mjs','/capture-worklet.js':'capture-worklet.js','/playback-worklet.js':'playback-worklet.js'};
 if(req.method==='GET'&&Object.hasOwn(assets,req.url)){
 res.setHeader('Content-Type',req.url==='/'?'text/html; charset=utf-8':'text/javascript; charset=utf-8');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Content-Type-Options','nosniff');res.end(readFileSync(new URL(assets[req.url],import.meta.url)));return;
 }
 if(req.headers.origin!==origin&&!(req.method==='GET'&&!req.headers.origin&&req.headers['sec-fetch-site']==='same-origin'))return reply(403,{error:'origin'});
 const auth=req.headers.authorization||'';
 if(!timingSafeEqual(Buffer.from(hash(auth)),Buffer.from(hash('Bearer '+secret))))return reply(401,{error:'auth'});
 if(req.method==='GET'&&req.url==='/api/live/sessions')return reply(200,{sessions:[...rooms.values()].map(r=>({id:r.id,expires:r.expires,listeners:[...r.sockets].filter(s=>s!==r.pub).length,publisherConnected:!!r.pub,frames:r.frames||0,bytes:r.bytes||0,lastAudio:r.lastAudio||null}))});
 if(req.method==='POST'&&req.url==='/api/live/sessions'){
 if(rooms.size>=16)return reply(429,{error:'room limit'});
 const id=token(),publisher=token(),listener=token();
 rooms.set(id,{id,publisher:hash(publisher),listener:hash(listener),expires:Date.now()+7200000,sockets:new Set(),pub:null});
 return reply(201,{id,publisher,listener,expiresIn:7200});
 }
 const rotate=/^\/api\/live\/sessions\/([a-f0-9]{64})\/rotate$/.exec(req.url);
 if(req.method==='POST'&&rotate&&rooms.has(rotate[1])){const r=rooms.get(rotate[1]);const listener=token();r.listener=hash(listener);for(const s of r.sockets)if(s!==r.pub)s.close(4000,'Invitation revoked');return reply(200,{listener})}
 const match=/^\/api\/live\/sessions\/([a-f0-9]{64})\/end$/.exec(req.url);
 if(req.method==='POST'&&match&&rooms.has(match[1])){end(rooms.get(match[1]));return reply(200,{ended:true})}
 reply(404,{error:'not found'});
});
const wss=new WebSocketServer({noServer:true,maxPayload:BYTES,perMessageDeflate:false});
server.on('upgrade',(req,socket,head)=>{
 if(req.url!=='/stream'||req.headers.origin!==origin||peers.size>=192){socket.destroy();return}
 wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws));
});
wss.on('connection',ws=>{
 peers.add(ws);let room,role,last,alive=true,windowStart=Date.now(),count=0;
 const deadline=setTimeout(()=>ws.terminate(),5000);
 ws.on('pong',()=>alive=true);
 const heartbeat=setInterval(()=>{if(!alive)return ws.terminate();alive=false;ws.ping()},15000);
 ws.on('error',()=>ws.terminate());
 ws.on('close',()=>{clearTimeout(deadline);clearInterval(heartbeat);peers.delete(ws);if(room){room.sockets.delete(ws);if(room.pub===ws){room.pub=null;if(rooms.has(room.id))for(const s of room.sockets)s.close(4001,'Publisher disconnected')}}});
 ws.on('message',(data,binary)=>{
 if(!room){
 if(binary||data.length>512)return ws.close(1008);
 try{const a=JSON.parse(data.toString());const r=rooms.get(a.id);
 if(!r||r.expires<=Date.now()||!['publisher','listener'].includes(a.role)||typeof a.token!=='string'||hash(a.token)!==r[a.role]||r.sockets.size>=9||(a.role==='listener'&&[...r.sockets].filter(s=>s!==r.pub).length>=8)||(a.role==='publisher'&&r.pub))return ws.close(1008);
 room=r;role=a.role;r.sockets.add(ws);if(role==='publisher')r.pub=ws;clearTimeout(deadline);ws.send(JSON.stringify({type:'ready',role}));}catch{ws.close(1008)}return;
 }
 if(role!=='publisher'||!binary||!rooms.has(room.id)||room.expires<=Date.now())return ws.close(1008);
 if(Date.now()-windowStart>=1000){windowStart=Date.now();count=0}if(++count>100)return ws.close(1008);
 try{const f=parse(data);if(last&&(f.seq!==((last.seq+1)>>>0)||f.index!==last.index+960n))throw Error('discontinuity');last=f;room.frames=(room.frames||0)+1;room.bytes=(room.bytes||0)+data.byteLength;room.lastAudio=Date.now();
 for(const s of room.sockets){if(s===ws||s.readyState!==WebSocket.OPEN)continue;if(s.bufferedAmount>BYTES*25)s.terminate();else s.send(data,{binary:true})}
 }catch{ws.close(1008)}
 });
});
setInterval(()=>{for(const r of rooms.values())if(r.expires<=Date.now())end(r)},1000).unref();
server.listen(Number(process.env.PORT||8787),process.env.MODD_LIVE_BIND||'127.0.0.1');

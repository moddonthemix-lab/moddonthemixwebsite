import {schema as crmSchema} from './acquisition.js';
const ddl=[
"CREATE TABLE IF NOT EXISTS discovery_queue (id TEXT PRIMARY KEY,name TEXT NOT NULL,source TEXT NOT NULL,source_url TEXT NOT NULL,genre TEXT NOT NULL DEFAULT '',location TEXT NOT NULL DEFAULT '',instagram TEXT NOT NULL DEFAULT '',spotify TEXT NOT NULL DEFAULT '',listeners INTEGER,last_release TEXT NOT NULL DEFAULT '',notes TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'research',lead_id TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP, UNIQUE(source,source_url))",
"CREATE TABLE IF NOT EXISTS discovery_rate (id TEXT PRIMARY KEY, last_ms INTEGER NOT NULL)"
];
export async function onRequest({request,env}){
 const reply=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
 if(!env.DB||!env.ADMIN_TOKEN||env.ADMIN_TOKEN.length<32)return reply({error:'Not configured'},503);
 const digest=async s=>new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s)));const a=await digest(request.headers.get('Authorization')||''),b=await digest('Bearer '+env.ADMIN_TOKEN);let diff=0;for(let i=0;i<a.length;i++)diff|=a[i]^b[i];if(diff)return reply({error:'Unauthorized'},401);
 const db=env.DB,u=new URL(request.url),action=u.searchParams.get('action')||'list',txt=(v,n=300)=>String(v??'').trim().slice(0,n);
 const safeUrl=v=>{try{const x=new URL(v);if(x.protocol!=='https:'||x.username||x.password)return '';x.hash='';return x.href}catch{return ''}};
 const identity=v=>{const s=safeUrl(v);if(!s)return '';const x=new URL(s);x.search='';return x.href.replace(/\/$/,'')};
 const ig=v=>txt(v).replace(/^@/,'').toLowerCase();
 try{
 await db.batch([...crmSchema,...ddl].map(s=>db.prepare(s)));
 if(request.method==='GET'&&action==='list'){const q=await db.prepare('SELECT * FROM discovery_queue ORDER BY created_at DESC LIMIT 500').all();return reply({queue:q.results,catalog:env.MUSICBRAINZ_COMMERCIAL_ENABLED==='true',telegram:!!(env.TELEGRAM_BOT_TOKEN&&env.TELEGRAM_CHAT_ID)})}
 if(request.method==='GET'&&action==='search'){
 if(env.MUSICBRAINZ_COMMERCIAL_ENABLED!=='true')return reply({error:'Catalog integration requires commercial authorization. Use research links or manual entry meanwhile.'},403);
 const term=txt(u.searchParams.get('q'),100),genre=txt(u.searchParams.get('genre'),80),country=txt(u.searchParams.get('country'),2).toUpperCase();if(!term&&!genre)return reply({error:'Enter an artist name or genre'},400);
 const now=Date.now(),gate=await db.prepare("INSERT INTO discovery_rate(id,last_ms) VALUES('musicbrainz',?) ON CONFLICT(id) DO UPDATE SET last_ms=excluded.last_ms WHERE discovery_rate.last_ms<=excluded.last_ms-1100").bind(now).run();if(!gate.meta.changes)return reply({error:'Catalog rate limit: retry shortly'},429);
 const quote=s=>'"'+s.replace(/["\\]/g,'\\$&')+'"';const query=[term?'artist:'+quote(term):'',genre?'tag:'+quote(genre):'',/^[A-Z]{2}$/.test(country)?'country:'+country:''].filter(Boolean).join(' AND ');
 const p=new URLSearchParams({query,fmt:'json',limit:'25'});const r=await fetch('https://musicbrainz.org/ws/2/artist/?'+p,{headers:{'User-Agent':'ModdonthemixDiscovery/1.0 (https://moddonthemix.com/)','Accept':'application/json'}});if(!r.ok)return reply({error:'MusicBrainz catalog unavailable ('+r.status+')'},502);const d=await r.json();
 return reply({artists:(d.artists||[]).filter(x=>x.id&&x.name).map(x=>({name:x.name,source:'MusicBrainz',source_url:'https://musicbrainz.org/artist/'+x.id,genre:genre,location:[x.area?.name,x.country].filter(Boolean).join(', '),notes:x.disambiguation||''}))});
 }
 if(request.method!=='POST')return reply({error:'Unsupported operation'},405);const d=await request.json();
 if(action==='save'){
 const name=txt(d.name,200),source=txt(d.source,80),url=identity(d.source_url),spotify=identity(d.spotify),handle=ig(d.instagram),listeners=d.listeners==null||d.listeners===''?null:Number(d.listeners),last=txt(d.last_release,10);
 if(!name||!source||!url||d.spotify&&!spotify||handle&&!/^[a-z0-9_.]{1,30}$/.test(handle)||listeners!==null&&(!Number.isSafeInteger(listeners)||listeners<0||listeners>10000000000)||last&&!/^\d{4}-\d{2}-\d{2}$/.test(last))return reply({error:'Invalid artist details or source URL'},400);
 const id=txt(d.id)||crypto.randomUUID(),old=await db.prepare('SELECT * FROM discovery_queue WHERE id=?').bind(id).first();if(old?.lead_id)return reply({error:'Already imported; edit the CRM profile instead'},409);
 const duplicate=await db.prepare("SELECT id FROM discovery_queue WHERE id!=? AND (source_url=? OR (?!='' AND spotify=?) OR (?!='' AND lower(ltrim(instagram,'@'))=?)) LIMIT 1").bind(id,url,spotify,spotify,handle,handle).first();if(duplicate)return reply({error:'Artist already exists in discovery queue'},409);
 await db.prepare("INSERT INTO discovery_queue(id,name,source,source_url,genre,location,instagram,spotify,listeners,last_release,notes) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,source=excluded.source,source_url=excluded.source_url,genre=excluded.genre,location=excluded.location,instagram=excluded.instagram,spotify=excluded.spotify,listeners=excluded.listeners,last_release=excluded.last_release,notes=excluded.notes WHERE discovery_queue.lead_id IS NULL").bind(id,name,source,url,txt(d.genre),txt(d.location),handle,spotify,listeners,last,txt(d.notes,5000)).run();return reply({ok:true,id});
 }
 if(action==='import'){
 const q=await db.prepare('SELECT * FROM discovery_queue WHERE id=?').bind(txt(d.id)).first();if(!q)return reply({error:'Candidate not found'},404);if(q.lead_id)return reply({ok:true,id:q.lead_id,existing:true});
 const same=await db.prepare("SELECT id FROM acquisition_leads WHERE music_url=? OR (?!='' AND rtrim(spotify,'/')=?) OR (?!='' AND lower(ltrim(instagram,'@'))=?) LIMIT 1").bind(q.source_url,q.spotify,q.spotify,q.instagram,q.instagram).first();
 if(same){await db.prepare("UPDATE discovery_queue SET lead_id=?,status='imported' WHERE id=? AND lead_id IS NULL").bind(same.id,q.id).run();return reply({ok:true,id:same.id,existing:true})}
 const lead='discovery-'+q.id;const notes=['Discovery source: '+q.source,'Location: '+q.location,q.notes].join('\n');
 const ops=[db.prepare("INSERT INTO acquisition_leads(id,name,instagram,genre,spotify,music_url,source,stage,listeners,notes) SELECT ?,?,?,?,?,?,?,'new',?,? FROM discovery_queue WHERE id=? AND lead_id IS NULL ON CONFLICT(id) DO NOTHING").bind(lead,q.name,q.instagram,q.genre,q.spotify,q.source_url,q.source,q.listeners,notes,q.id),db.prepare("INSERT INTO acquisition_activity(id,lead_id,note) SELECT ?,?,'Imported from Artist Discovery' WHERE EXISTS(SELECT 1 FROM acquisition_leads WHERE id=?) ON CONFLICT(id) DO NOTHING").bind(lead,lead,lead)];
 if(q.listeners!==null)ops.push(db.prepare("INSERT INTO acquisition_metrics(id,lead_id,listeners) SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM acquisition_leads WHERE id=?) ON CONFLICT(id) DO NOTHING").bind(lead,lead,q.listeners,lead));
 if(q.last_release)ops.push(db.prepare("INSERT INTO acquisition_intelligence(lead_id,last_release,evidence) VALUES(?,?,?) ON CONFLICT(lead_id) DO NOTHING").bind(lead,q.last_release,q.source_url));
 ops.push(db.prepare("UPDATE discovery_queue SET lead_id=?,status='imported' WHERE id=? AND lead_id IS NULL").bind(lead,q.id));await db.batch(ops);return reply({ok:true,id:lead});
 }
 if(action==='dismiss'){await db.prepare("UPDATE discovery_queue SET status=? WHERE id=? AND lead_id IS NULL").bind(d.restore?'research':'dismissed',txt(d.id)).run();return reply({ok:true})}
 if(action==='digest'){
 if(!env.TELEGRAM_BOT_TOKEN||!env.TELEGRAM_CHAT_ID)return reply({error:'Telegram credentials missing'},400);
 const q=await db.prepare("SELECT name,source,listeners FROM discovery_queue WHERE status='research' ORDER BY created_at DESC LIMIT 20").all();
 const message=['MODDONTHEMIX / Discovery research queue',...q.results.map(x=>x.name+' | '+x.source+' | '+(x.listeners??'unknown')+' listeners'),'https://moddonthemix.com/admin.html'].join('\n');
 const r=await fetch('https://api.telegram.org/bot'+env.TELEGRAM_BOT_TOKEN+'/sendMessage',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({chat_id:env.TELEGRAM_CHAT_ID,text:message.slice(0,4000)})});return r.ok?reply({ok:true}):reply({error:'Telegram delivery failed'},502)
 }
 return reply({error:'Unknown action'},400)
 }catch(e){return reply({error:'Discovery operation failed; check database or catalog configuration'},409)}
}
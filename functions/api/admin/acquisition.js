const stages=['new','contacted','responded','qualified','submitted','paid','returning','lost'];
export const schema=[
"CREATE TABLE IF NOT EXISTS acquisition_intelligence (lead_id TEXT PRIMARY KEY, releases_90 INTEGER, instagram_followers INTEGER, engagement REAL, last_release TEXT NOT NULL DEFAULT '', fit INTEGER, budget INTEGER, frequency INTEGER, evidence TEXT NOT NULL DEFAULT '', reviewed_at TEXT DEFAULT CURRENT_TIMESTAMP)",
"CREATE TABLE IF NOT EXISTS acquisition_leads (id TEXT PRIMARY KEY, name TEXT NOT NULL, instagram TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', genre TEXT NOT NULL DEFAULT '', spotify TEXT NOT NULL DEFAULT '', music_url TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT '', stage TEXT NOT NULL DEFAULT 'new', listeners INTEGER, followers INTEGER, expected_cents INTEGER NOT NULL DEFAULT 0, followup TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', customer_id TEXT UNIQUE, updated_at TEXT DEFAULT CURRENT_TIMESTAMP, created_at TEXT DEFAULT CURRENT_TIMESTAMP)",
"CREATE TABLE IF NOT EXISTS acquisition_metrics (id TEXT PRIMARY KEY, lead_id TEXT NOT NULL, listeners INTEGER, followers INTEGER, recorded_at TEXT DEFAULT CURRENT_TIMESTAMP)",
"CREATE TABLE IF NOT EXISTS acquisition_activity (id TEXT PRIMARY KEY, lead_id TEXT NOT NULL, note TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP)",
"CREATE TABLE IF NOT EXISTS acquisition_templates (id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL)",
"CREATE TABLE IF NOT EXISTS acquisition_alerts (id TEXT PRIMARY KEY, sent_at TEXT DEFAULT CURRENT_TIMESTAMP)"
];
export async function onRequest({request,env}){
const reply=(d,status=200)=>Response.json(d,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
if(!env.DB||!env.ADMIN_TOKEN||env.ADMIN_TOKEN.length<32)return reply({error:'Not configured'},503);
const digest=async s=>new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s)));
const a=await digest(request.headers.get('Authorization')||''),b=await digest('Bearer '+env.ADMIN_TOKEN);let diff=0;for(let i=0;i<a.length;i++)diff|=a[i]^b[i];if(diff)return reply({error:'Unauthorized'},401);
const db=env.DB;const url=new URL(request.url),action=url.searchParams.get('action')||'list';
const text=(x,n=300)=>String(x??'').trim().slice(0,n);
const num=x=>x==null||x===''?null:Number(x);
const id=()=>crypto.randomUUID();
try{
await db.batch(schema.map(s=>db.prepare(s)));
if(request.method==='GET'&&action==='list'){
const leads=await db.prepare("SELECT l.*,i.releases_90,i.instagram_followers,i.engagement,i.last_release,i.fit,i.budget,i.frequency,i.evidence,i.reviewed_at,(SELECT m.listeners FROM acquisition_metrics m WHERE m.lead_id=l.id AND m.listeners IS NOT NULL AND m.recorded_at<=datetime('now','-7 days') ORDER BY m.recorded_at DESC,m.id DESC LIMIT 1) AS prior_listeners,(SELECT m.recorded_at FROM acquisition_metrics m WHERE m.lead_id=l.id AND m.listeners IS NOT NULL AND m.recorded_at<=datetime('now','-7 days') ORDER BY m.recorded_at DESC,m.id DESC LIMIT 1) AS prior_date,(SELECT MAX(m.recorded_at) FROM acquisition_metrics m WHERE m.lead_id=l.id AND m.listeners IS NOT NULL) AS audience_date,COALESCE((SELECT SUM(r.amount_cents) FROM payment_records r JOIN projects p ON p.id=r.project_id WHERE p.customer_id=l.customer_id),0) AS actual_cents FROM acquisition_leads l LEFT JOIN acquisition_intelligence i ON i.lead_id=l.id ORDER BY l.updated_at DESC LIMIT 1000").all();
const templates=await db.prepare('SELECT * FROM acquisition_templates ORDER BY title').all();
const customers=await db.prepare("SELECT c.id,c.artist_name,c.instagram,c.email,COUNT(p.id) AS projects,COALESCE(SUM(CASE WHEN p.payment_status='paid' THEN 1 ELSE 0 END),0) AS paid FROM customers c LEFT JOIN projects p ON p.customer_id=c.id GROUP BY c.id ORDER BY c.created_at DESC LIMIT 500").all();
return reply({leads:leads.results,templates:templates.results,customers:customers.results,telegram:!!(env.TELEGRAM_BOT_TOKEN&&env.TELEGRAM_CHAT_ID)});
}
if(request.method==='GET'&&action==='history'){const lead=text(url.searchParams.get('id'));const [m,h]=await db.batch([db.prepare('SELECT * FROM acquisition_metrics WHERE lead_id=? ORDER BY recorded_at DESC LIMIT 100').bind(lead),db.prepare('SELECT * FROM acquisition_activity WHERE lead_id=? ORDER BY created_at DESC LIMIT 100').bind(lead)]);return reply({metrics:m.results,activity:h.results});}
if(request.method!=='POST')return reply({error:'Unsupported operation'},405);
const d=await request.json();
if(action==='save'){
const name=text(d.name,200),stage=text(d.stage),listeners=num(d.listeners),followers=num(d.followers),expected=num(d.expected_cents)||0,followup=text(d.followup,10),customer=text(d.customer_id)||null;
if(!name||!stages.includes(stage)||[listeners,followers,expected].some(n=>n!==null&&(!Number.isSafeInteger(n)||n<0||n>10000000000))||followup&&!/^\d{4}-\d{2}-\d{2}$/.test(followup))return reply({error:'Invalid profile details'},400);
if(customer&&!await db.prepare('SELECT id FROM customers WHERE id=?').bind(customer).first())return reply({error:'Customer not found'},400);
const lead=text(d.id)||id(),old=await db.prepare('SELECT * FROM acquisition_leads WHERE id=?').bind(lead).first();
const values=[name,text(d.instagram),text(d.email),text(d.phone),text(d.genre),text(d.spotify,1000),text(d.music_url,1000),text(d.source),stage,listeners,followers,expected,followup,text(d.notes,6000),customer];
const ops=[db.prepare("INSERT INTO acquisition_leads(id,name,instagram,email,phone,genre,spotify,music_url,source,stage,listeners,followers,expected_cents,followup,notes,customer_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,instagram=excluded.instagram,email=excluded.email,phone=excluded.phone,genre=excluded.genre,spotify=excluded.spotify,music_url=excluded.music_url,source=excluded.source,stage=excluded.stage,listeners=excluded.listeners,followers=excluded.followers,expected_cents=excluded.expected_cents,followup=excluded.followup,notes=excluded.notes,customer_id=excluded.customer_id,updated_at=CURRENT_TIMESTAMP").bind(lead,...values)];
if((listeners!==null||followers!==null)&&(!old||old.listeners!==listeners||old.followers!==followers||d.snapshot===true))ops.push(db.prepare('INSERT INTO acquisition_metrics(id,lead_id,listeners,followers) VALUES(?,?,?,?)').bind(id(),lead,listeners,followers));
if(!old||old.stage!==stage)ops.push(db.prepare('INSERT INTO acquisition_activity(id,lead_id,note) VALUES(?,?,?)').bind(id(),lead,old?'Stage: '+old.stage+' → '+stage:'Lead created: '+stage));
await db.batch(ops);return reply({ok:true,id:lead});
}
if(action==='intelligence'){
const lead=text(d.id),releases=num(d.releases_90),ig=num(d.instagram_followers),engagement=num(d.engagement),fit=num(d.fit),budget=num(d.budget),frequency=num(d.frequency),last=text(d.last_release,10);
if(!await db.prepare('SELECT id FROM acquisition_leads WHERE id=?').bind(lead).first())return reply({error:'Lead not found'},404);
const valid=(v,max)=>v===null||Number.isSafeInteger(v)&&v>=0&&v<=max;
if(!valid(releases,1000)||!valid(ig,10000000000)||!valid(fit,5)||!valid(budget,5)||!valid(frequency,100)||engagement!==null&&(!Number.isFinite(engagement)||engagement<0||engagement>100)||last&&!/^\d{4}-\d{2}-\d{2}$/.test(last))return reply({error:'Invalid intelligence metrics'},400);
await db.prepare("INSERT INTO acquisition_intelligence(lead_id,releases_90,instagram_followers,engagement,last_release,fit,budget,frequency,evidence) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(lead_id) DO UPDATE SET releases_90=excluded.releases_90,instagram_followers=excluded.instagram_followers,engagement=excluded.engagement,last_release=excluded.last_release,fit=excluded.fit,budget=excluded.budget,frequency=excluded.frequency,evidence=excluded.evidence,reviewed_at=CURRENT_TIMESTAMP").bind(lead,releases,ig,engagement,last,fit,budget,frequency,text(d.evidence,6000)).run();
return reply({ok:true});
}
if(action==='activity'){const lead=text(d.id),note=text(d.note,3000);if(!note||!await db.prepare('SELECT id FROM acquisition_leads WHERE id=?').bind(lead).first())return reply({error:'Invalid activity'},400);await db.prepare('INSERT INTO acquisition_activity(id,lead_id,note) VALUES(?,?,?)').bind(id(),lead,note).run();return reply({ok:true});}
if(action==='template'){const title=text(d.title,100),body=text(d.body,4000);if(!title||!body)return reply({error:'Title and message required'},400);await db.prepare('INSERT INTO acquisition_templates(id,title,body) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,body=excluded.body').bind(text(d.id)||id(),title,body).run();return reply({ok:true});}
if(action==='telegram'){
if(!env.TELEGRAM_BOT_TOKEN||!env.TELEGRAM_CHAT_ID)return reply({error:'Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in Cloudflare first'},400);
let message='Moddonthemix acquisition center: connection successful.';
if(d.mode==='followups'){const due=await db.prepare("SELECT name,followup FROM acquisition_leads WHERE followup!='' AND followup<=date('now') AND stage!='lost' ORDER BY followup LIMIT 30").all();message='Moddonthemix follow-ups due: '+due.results.length+'\n'+due.results.map(x=>x.name+' — '+x.followup).join('\n');}
const res=await fetch('https://api.telegram.org/bot'+env.TELEGRAM_BOT_TOKEN+'/sendMessage',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({chat_id:env.TELEGRAM_CHAT_ID,text:message.slice(0,4000)})});if(!res.ok)return reply({error:'Telegram delivery failed; verify credentials and start the bot'},502);return reply({ok:true});}
return reply({error:'Unknown operation'},400);
}catch(e){return reply({error:'Acquisition operation failed. Check database bindings and duplicate customer links.'},409);}
}
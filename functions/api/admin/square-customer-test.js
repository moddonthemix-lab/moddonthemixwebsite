const hash=async s=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),x=>x.toString(16).padStart(2,'0')).join('');
export async function onRequestPost({request,env}){
const out=(d,status=200)=>Response.json(d,{status,headers:{'Cache-Control':'no-store'}});
try{
if(env.SQUARE_ENVIRONMENT!=='sandbox'||env.SQUARE_LIVE_ENABLED!=='false'||!env.ADMIN_TOKEN||!env.SQUARE_SANDBOX_ACCESS_TOKEN)return out({error:'Sandbox unavailable'},503);
if(request.headers.get('Origin')!==new URL(request.url).origin||await hash(request.headers.get('Authorization')||'')!==await hash('Bearer '+env.ADMIN_TOKEN))return out({error:'Unauthorized'},401);
const d=await request.json(),email=String(d.email||'').trim().toLowerCase();
if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>254||d.accept!==true||!['essentials','elite','custom'].includes(d.product_id))return out({error:'Email, product and license acceptance required'},400);
const db=env.DB;
await db.prepare("CREATE TABLE IF NOT EXISTS square_template_sandbox (id TEXT PRIMARY KEY, product_id TEXT NOT NULL, amount INTEGER NOT NULL, square_order_id TEXT UNIQUE, payment_id TEXT UNIQUE, state TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
await db.prepare("CREATE TABLE IF NOT EXISTS square_sandbox_customers (id TEXT PRIMARY KEY REFERENCES square_template_sandbox(id), email TEXT NOT NULL, object_key TEXT, token_hash TEXT NOT NULL UNIQUE, expires_at TEXT NOT NULL, license_version TEXT NOT NULL)").run();
const p=await db.prepare('SELECT * FROM template_products WHERE id=?').bind(d.product_id).first();
if(!p||p.price_cents<100)return out({error:'Invalid product'},400);
if(p.id!=='custom'&&(!p.object_key?.startsWith('templates/'+p.id+'/')||!await env.PROJECTS_BUCKET.head(p.object_key)))return out({error:'Upload test ZIP first'},409);
const id=crypto.randomUUID(),token=crypto.randomUUID()+crypto.randomUUID();
await db.batch([db.prepare('INSERT INTO square_template_sandbox(id,product_id,amount) VALUES(?,?,?)').bind(id,p.id,p.price_cents),db.prepare("INSERT INTO square_sandbox_customers(id,email,object_key,token_hash,expires_at,license_version) VALUES(?,?,?,?,datetime('now','+1 day'),'sandbox-v1')").bind(id,email,p.id==='custom'?null:p.object_key,await hash(token))]);
const r=await fetch('https://connect.squareupsandbox.com/v2/online-checkout/payment-links',{method:'POST',headers:{Authorization:'Bearer '+env.SQUARE_SANDBOX_ACCESS_TOKEN,'Content-Type':'application/json'},body:JSON.stringify({idempotency_key:id,quick_pay:{name:'TEST - '+p.title,price_money:{amount:p.price_cents,currency:'USD'},location_id:env.SQUARE_SANDBOX_LOCATION_ID},checkout_options:{redirect_url:'https://moddonthemix.com/sandbox-template-return.html#access='+encodeURIComponent(token)}})});
if(!r.ok)return out({error:'Square checkout failed'},503);const {payment_link:l}=await r.json();if(!l?.order_id||!l.url?.startsWith('https://'))return out({error:'Missing checkout link'},503);
await db.prepare('UPDATE square_template_sandbox SET square_order_id=? WHERE id=?').bind(l.order_id,id).run();return out({url:l.url,token,id});
}catch{return out({error:'Sandbox checkout unavailable'},503)}
}
const out=(d,status=200)=>Response.json(d,{status,headers:{'Cache-Control':'no-store'}});
const hash=async s=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),x=>x.toString(16).padStart(2,'0')).join('');
export async function onRequestPost({request,env}){
try{
if(env.SQUARE_ENVIRONMENT!=='sandbox'||env.SQUARE_LIVE_ENABLED!=='false'||!env.SQUARE_SANDBOX_ACCESS_TOKEN||!env.SQUARE_SANDBOX_LOCATION_ID)return out({error:'Sandbox not configured'},503);
if(request.headers.get('Origin')!==new URL(request.url).origin)return out({error:'Invalid origin'},403);
const auth=request.headers.get('Authorization')||'';if(!env.ADMIN_TOKEN||await hash(auth)!==await hash('Bearer '+env.ADMIN_TOKEN))return out({error:'Administrator only'},401);
const db=env.DB;
await db.prepare("CREATE TABLE IF NOT EXISTS square_template_sandbox (id TEXT PRIMARY KEY, product_id TEXT NOT NULL, amount INTEGER NOT NULL, square_order_id TEXT UNIQUE, payment_id TEXT UNIQUE, state TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
const api=async(path,body)=>{const r=await fetch('https://connect.squareupsandbox.com/v2/'+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+env.SQUARE_SANDBOX_ACCESS_TOKEN,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});if(!r.ok)throw Error('Square API '+r.status);return r.json()};
const d=await request.json();
if(d.action==='list'){await db.prepare("CREATE TABLE IF NOT EXISTS square_sandbox_customers (id TEXT PRIMARY KEY REFERENCES square_template_sandbox(id), email TEXT NOT NULL, object_key TEXT, token_hash TEXT NOT NULL UNIQUE, expires_at TEXT NOT NULL, license_version TEXT NOT NULL)").run();const rows=await db.prepare('SELECT s.*,c.email AS customer_email,c.expires_at AS access_expires_at FROM square_template_sandbox s LEFT JOIN square_sandbox_customers c ON c.id=s.id ORDER BY s.created_at DESC LIMIT 30').all();return out({attempts:rows.results})}
if(d.action==='verify'){
const a=await db.prepare('SELECT * FROM square_template_sandbox WHERE id=?').bind(d.id).first();if(!a?.square_order_id)return out({error:'Test order missing'},404);
const {order}=await api('orders/'+encodeURIComponent(a.square_order_id));
const diagnostic={order_state:order?.state??null,order_location_matches:order?.location_id===env.SQUARE_SANDBOX_LOCATION_ID,expected_cents:a.amount,order_cents:order?.total_money?.amount??null,order_currency:order?.total_money?.currency??null,tender_count:order?.tenders?.length||0};
if(!['OPEN','COMPLETED'].includes(order?.state)||!diagnostic.order_location_matches||diagnostic.order_cents!==a.amount||diagnostic.order_currency!=='USD')return out({state:'pending',reason:'Order verification mismatch',diagnostic});
const tenders=order.tenders||[];if(tenders.length!==1||!tenders[0].payment_id)return out({state:'pending',reason:'Expected one tender with payment ID',diagnostic:{...diagnostic,tender_has_payment_id:!!tenders[0]?.payment_id}});
const {payment:p}=await api('payments/'+encodeURIComponent(tenders[0].payment_id));
if(p?.status!=='COMPLETED'||p.order_id!==a.square_order_id||p.location_id!==env.SQUARE_SANDBOX_LOCATION_ID||p.amount_money?.amount!==a.amount||p.amount_money?.currency!=='USD'||(p.refunded_money?.amount||0)!==0)return out({state:'pending',reason:'Payment verification mismatch',diagnostic:{...diagnostic,payment_status:p?.status??null,payment_order_matches:p?.order_id===a.square_order_id,payment_location_matches:p?.location_id===env.SQUARE_SANDBOX_LOCATION_ID,payment_cents:p?.amount_money?.amount??null,payment_currency:p?.amount_money?.currency??null,refunded_cents:p?.refunded_money?.amount||0}});
await db.prepare("UPDATE square_template_sandbox SET state='verified',payment_id=? WHERE id=?").bind(p.id,a.id).run();return out({state:'verified',test_only:true});
}
if(d.action!=='create'||!['essentials','elite','custom'].includes(d.product_id))return out({error:'Invalid test product'},400);
const p=await db.prepare('SELECT id,title,price_cents FROM template_products WHERE id=?').bind(d.product_id).first();if(!p||p.price_cents<100)return out({error:'Invalid price'},400);
const id=crypto.randomUUID();
await db.prepare('INSERT INTO square_template_sandbox(id,product_id,amount) VALUES(?,?,?)').bind(id,p.id,p.price_cents).run();
const x=await api('online-checkout/payment-links',{idempotency_key:id,quick_pay:{name:'TEST - '+p.title,price_money:{amount:p.price_cents,currency:'USD'},location_id:env.SQUARE_SANDBOX_LOCATION_ID},checkout_options:{redirect_url:'https://moddonthemix.com/admin.html'}});
const link=x.payment_link;if(!link?.order_id||!link.url||!link.url.startsWith('https://'))throw Error('Missing checkout');
await db.prepare('UPDATE square_template_sandbox SET square_order_id=? WHERE id=?').bind(link.order_id,id).run();return out({id,url:link.url,test_only:true});
}catch(e){return out({error:'Sandbox request failed: '+(String(e.message).startsWith('Square API ')?e.message:'check configuration and database')},503)}
}
import {liveReady,hash,schema,square} from '../_shared/square-production.js';
export async function onRequestPost({request,env}){
const out=(d,status=200)=>Response.json(d,{status,headers:{'Cache-Control':'no-store'}});
try{
if(!liveReady(env))return out({error:'Paid checkout not enabled'},503);
if(request.headers.get('Origin')!==new URL(request.url).origin)return out({error:'Invalid origin'},403);
const raw=await request.text();if(raw.length>10000)return out({error:'Request too large'},413);
const d=JSON.parse(raw),email=String(d.email||'').trim().toLowerCase();
if(email.length>254||! /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||d.accept!==true||!['essentials','elite','custom'].includes(d.product_id))return out({error:'Invalid checkout details'},400);
const v=await (await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify',{method:'POST',body:new URLSearchParams({secret:env.TURNSTILE_SECRET_KEY,response:String(d.challenge||'')})})).json();if(!v.success||v.hostname!==new URL(request.url).hostname||v.action!=='template_paid')return out({error:'Verification failed'},403);
const db=env.DB;await schema(db);
const count=await db.prepare("SELECT COUNT(*) n FROM template_orders WHERE email=? AND created_at>=datetime('now','-1 day')").bind(email).first();if(count.n>=10)return out({error:'Daily checkout limit reached; contact support'},429);
const p=await db.prepare('SELECT * FROM template_products WHERE id=? AND active=1').bind(d.product_id).first();
if(!p||p.price_cents<100)return out({error:'Product unavailable'},409);
if(p.id!=='custom'&&(!p.object_key?.startsWith('templates/'+p.id+'/')||!await env.PROJECTS_BUCKET.head(p.object_key)))return out({error:'Product unavailable'},409);
const id=crypto.randomUUID(),token=crypto.randomUUID()+crypto.randomUUID();
await db.batch([db.prepare("INSERT INTO template_orders(id,email,status,total_cents) VALUES(?,?,'pending',?)").bind(id,email,p.price_cents),db.prepare('INSERT INTO template_order_items(order_id,product_id,price_cents) VALUES(?,?,?)').bind(id,p.id,p.price_cents),db.prepare("INSERT INTO square_template_orders(id,product_id,object_key,token_hash,license_version) VALUES(?,?,?,?,'paid-final-v1')").bind(id,p.id,p.id==='custom'?null:p.object_key,await hash(token))]);
const {payment_link:l}=await square(env,'online-checkout/payment-links',{idempotency_key:id,quick_pay:{name:p.title,price_money:{amount:p.price_cents,currency:'USD'},location_id:env.SQUARE_PRODUCTION_LOCATION_ID},checkout_options:{redirect_url:'https://moddonthemix.com/template-order.html#access='+encodeURIComponent(token)},pre_populated_data:{buyer_email:email}});
if(!l?.order_id||!l.url?.startsWith('https://'))throw Error('Missing link');
await db.prepare('UPDATE square_template_orders SET square_order_id=? WHERE id=?').bind(l.order_id,id).run();return out({url:l.url,token});
}catch{return out({error:'Checkout unavailable'},503)}
}
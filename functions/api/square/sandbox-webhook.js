export async function onRequestPost({request,env}){
const out=(d,status=200)=>Response.json(d,{status,headers:{'Cache-Control':'no-store'}});
try{
if(env.SQUARE_ENVIRONMENT!=='sandbox'||env.SQUARE_LIVE_ENABLED!=='false'||!env.SQUARE_SANDBOX_WEBHOOK_SIGNATURE_KEY||!env.SQUARE_SANDBOX_ACCESS_TOKEN)return out({error:'Sandbox webhook not configured'},503);
const url='https://moddonthemix.com/api/square/sandbox-webhook';
const raw=await request.text();if(raw.length>262144)return out({error:'Too large'},413);
const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(env.SQUARE_SANDBOX_WEBHOOK_SIGNATURE_KEY),{name:'HMAC',hash:'SHA-256'},false,['verify']);
let sig;try{sig=Uint8Array.from(atob(request.headers.get('x-square-hmacsha256-signature')||''),c=>c.charCodeAt(0))}catch{return out({error:'Invalid signature'},401)}
if(!await crypto.subtle.verify('HMAC',key,sig,new TextEncoder().encode(url+raw)))return out({error:'Invalid signature'},401);
const event=JSON.parse(raw);if(!['payment.created','payment.updated'].includes(event.type))return out({ok:true});
const id=event.data?.object?.payment?.id;if(typeof id!=='string'||!id)return out({ok:true});
const api=async path=>{const r=await fetch('https://connect.squareupsandbox.com/v2/'+path,{headers:{Authorization:'Bearer '+env.SQUARE_SANDBOX_ACCESS_TOKEN}});if(!r.ok)throw Error('Square unavailable');return r.json()};
const {payment:p}=await api('payments/'+encodeURIComponent(id));if(!p?.order_id)return out({ok:true});
const a=await env.DB.prepare('SELECT * FROM square_template_sandbox WHERE square_order_id=?').bind(p.order_id).first();if(!a)return out({ok:true});
if(p.status!=='COMPLETED'||(p.refunded_money?.amount||0)!==0){if(a.payment_id===p.id)await env.DB.prepare("UPDATE square_template_sandbox SET state='pending' WHERE id=?").bind(a.id).run();return out({ok:true})}
const {order:o}=await api('orders/'+encodeURIComponent(p.order_id));
if(!['OPEN','COMPLETED'].includes(o?.state)||o.location_id!==env.SQUARE_SANDBOX_LOCATION_ID||o.total_money?.amount!==a.amount||o.total_money?.currency!=='USD'||p.location_id!==env.SQUARE_SANDBOX_LOCATION_ID||p.amount_money?.amount!==a.amount||p.amount_money?.currency!=='USD'||o.tenders?.length!==1||o.tenders[0].payment_id!==p.id)return out({ok:true,verified:false});
await env.DB.prepare("UPDATE square_template_sandbox SET state='verified',payment_id=? WHERE id=? AND (payment_id IS NULL OR payment_id=?)").bind(p.id,a.id,p.id).run();
return out({ok:true});
}catch{return out({error:'Webhook processing failed'},503)}
}
const url='https://moddonthemix.com/api/square/webhook';
export async function onRequestPost({request,env}){
const out=(status=200,code='ok')=>Response.json({code},{status,headers:{'Cache-Control':'no-store'}});let stage='configuration';
try{
if(env.SQUARE_ENVIRONMENT!=='sandbox'||env.SQUARE_LIVE_ENABLED!=='false'||!env.SQUARE_SANDBOX_WEBHOOK_SIGNATURE_KEY||!env.SQUARE_SANDBOX_ACCESS_TOKEN||!env.SQUARE_SANDBOX_LOCATION_ID)return out(503,'sandbox_configuration_missing');
stage='signature';const raw=await request.text();if(raw.length>200000)return out(413);
const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(env.SQUARE_SANDBOX_WEBHOOK_SIGNATURE_KEY),{name:'HMAC',hash:'SHA-256'},false,['verify']);
let sig;try{sig=Uint8Array.from(atob(request.headers.get('x-square-hmacsha256-signature')||''),c=>c.charCodeAt(0))}catch{return out(401)}
if(!await crypto.subtle.verify('HMAC',key,sig,new TextEncoder().encode(url+raw)))return out(401);
stage='event';const event=JSON.parse(raw);if(!['payment.created','payment.updated'].includes(event.type))return out();
const id=event.data?.object?.payment?.id;if(!id)return out();
const api=async path=>{const r=await fetch('https://connect.squareupsandbox.com/v2/'+path,{headers:{Authorization:'Bearer '+env.SQUARE_SANDBOX_ACCESS_TOKEN}});if(!r.ok)throw Error('Square API');return r.json()};
stage='payment_api';const {payment:p}=await api('payments/'+encodeURIComponent(id));if(!p?.order_id)return out();
stage='database_lookup';const db=env.DB;const a=await db.prepare('SELECT * FROM square_template_sandbox WHERE square_order_id=?').bind(p.order_id).first();if(!a)return out();
if(p.location_id!==env.SQUARE_SANDBOX_LOCATION_ID||p.amount_money?.amount!==a.amount||p.amount_money?.currency!=='USD')return out();
if(p.status!=='COMPLETED'||(p.refunded_money?.amount||0)!==0){await db.prepare("UPDATE square_template_sandbox SET state='pending' WHERE id=? AND payment_id=?").bind(a.id,p.id).run();return out()}
stage='order_api';const {order}=await api('orders/'+encodeURIComponent(a.square_order_id));
if(!['OPEN','COMPLETED'].includes(order?.state)||order.location_id!==p.location_id||order.total_money?.amount!==a.amount||order.total_money?.currency!=='USD'||order.tenders?.length!==1||order.tenders[0].payment_id!==p.id)return out(503,'order_verification_pending');
stage='database_update';await db.prepare("UPDATE square_template_sandbox SET state='verified',payment_id=? WHERE id=? AND (payment_id IS NULL OR payment_id=?)").bind(p.id,a.id,p.id).run();return out();
}catch{return out(503,stage+'_failed')}
}
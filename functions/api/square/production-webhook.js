import {schema,square,verify} from '../../_shared/square-production.js';
export async function onRequestPost({request,env}){
const out=(status,code)=>Response.json({code},{status,headers:{'Cache-Control':'no-store'}});
try{
if(!env.SQUARE_PRODUCTION_WEBHOOK_SIGNATURE_KEY)return out(503,'configuration_missing');
const raw=await request.text();if(raw.length>200000)return out(413,'too_large');
const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(env.SQUARE_PRODUCTION_WEBHOOK_SIGNATURE_KEY),{name:'HMAC',hash:'SHA-256'},false,['verify']);
let sig;try{sig=Uint8Array.from(atob(request.headers.get('x-square-hmacsha256-signature')||''),c=>c.charCodeAt(0))}catch{return out(401,'invalid_signature')}
if(!await crypto.subtle.verify('HMAC',key,sig,new TextEncoder().encode('https://moddonthemix.com/api/square/production-webhook'+raw)))return out(401,'invalid_signature');
const event=JSON.parse(raw);
if(env.SQUARE_LIVE_ENABLED!=='true')return out(200,'signature_verified_live_disabled');
if(!env.SQUARE_PRODUCTION_ACCESS_TOKEN||!env.SQUARE_PRODUCTION_LOCATION_ID)return out(503,'configuration_missing');
if(!['payment.created','payment.updated','refund.created','refund.updated'].includes(event.type))return out(200,'ignored');
const id=event.data?.object?.payment?.id||event.data?.object?.refund?.payment_id;if(!id)return out(200,'ignored');
const {payment:p}=await square(env,'payments/'+encodeURIComponent(id));if(!p?.order_id)return out(200,'ignored');
const db=env.DB;await schema(db);const a=await db.prepare('SELECT s.*,o.total_cents,o.status FROM square_template_orders s JOIN template_orders o ON o.id=s.id WHERE s.square_order_id=?').bind(p.order_id).first();if(!a)return out(200,'unrelated');
if(p.location_id!==env.SQUARE_PRODUCTION_LOCATION_ID||p.amount_money?.amount!==a.total_cents||p.amount_money?.currency!=='USD')return out(200,'mismatch');
if((p.refunded_money?.amount||0)>0){await db.prepare("UPDATE template_orders SET status='refunded' WHERE id=?").bind(a.id).run();return out(200,'access_revoked')}
if(!await verify(env,a,p))return out(503,'verification_pending');
await db.batch([db.prepare("UPDATE square_template_orders SET payment_id=?,expires_at=COALESCE(expires_at,datetime('now','+7 days')) WHERE id=? AND (payment_id IS NULL OR payment_id=?)").bind(p.id,a.id,p.id),db.prepare("UPDATE template_orders SET status=? WHERE id=? AND status='pending' AND EXISTS(SELECT 1 FROM square_template_orders WHERE id=? AND payment_id=?)").bind(a.product_id==='custom'?'paid':'fulfilled',a.id,a.id,p.id)]);return out(200,'verified');
}catch{return out(503,'webhook_error')}
}
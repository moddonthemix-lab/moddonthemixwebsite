import {hash,schema,square,verify} from '../../_shared/square-production.js';
export async function onRequestGet({request,env}){
const out=(d,status=200)=>Response.json(d,{status,headers:{'Cache-Control':'no-store'}});
try{
if(!env.SQUARE_PRODUCTION_ACCESS_TOKEN||!env.SQUARE_PRODUCTION_LOCATION_ID)return out({error:'Unavailable'},503);
const token=(request.headers.get('Authorization')||'').replace(/^Bearer /,'');if(!/^[a-f0-9-]{72}$/i.test(token))return out({error:'Invalid access'},401);
await schema(env.DB);const a=await env.DB.prepare("SELECT s.*,o.total_cents,o.status FROM square_template_orders s JOIN template_orders o ON o.id=s.id WHERE token_hash=?").bind(await hash(token)).first();
if(!a||a.status==='refunded'||a.status==='cancelled')return out({error:'Access unavailable'},403);
if(a.status==='pending')return out({state:'pending'});
if(!a.payment_id||!a.expires_at||Date.parse(a.expires_at.replace(' ','T')+'Z')<=Date.now())return out({error:'Access expired'},403);
const {payment:p}=await square(env,'payments/'+encodeURIComponent(a.payment_id));if(!await verify(env,a,p))return out({error:'Payment not verified'},403);
if(a.product_id==='custom')return out({state:'manual_fulfillment'});
if(a.status!=='fulfilled'||!a.object_key?.startsWith('templates/'+a.product_id+'/'))return out({error:'Unavailable'},403);
if(new URL(request.url).searchParams.get('download')!=='1')return out({state:'ready'});
const obj=await env.PROJECTS_BUCKET.get(a.object_key);if(!obj)return out({error:'File unavailable; contact support'},503);
return new Response(obj.body,{headers:{'Content-Type':'application/zip','Content-Disposition':'attachment; filename="modd-'+a.product_id+'.zip"','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
}catch{return out({error:'Unable to verify access. Try again.'},503)}
}
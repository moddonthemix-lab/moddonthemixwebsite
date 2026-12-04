export async function onRequestGet({request,env}){
const out=(d,status=200)=>Response.json(d,{status,headers:{'Cache-Control':'no-store'}});
try{
if(env.SQUARE_ENVIRONMENT!=='sandbox'||env.SQUARE_LIVE_ENABLED!=='false')return out({error:'Sandbox unavailable'},503);
const token=(request.headers.get('Authorization')||'').replace(/^Bearer /,'');if(!/^[a-f0-9-]{72}$/.test(token))return out({error:'Invalid access'},401);
const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))),x=>x.toString(16).padStart(2,'0')).join('');
const a=await env.DB.prepare("SELECT s.*,c.object_key FROM square_sandbox_customers c JOIN square_template_sandbox s ON s.id=c.id WHERE c.token_hash=? AND c.expires_at>datetime('now')").bind(hash).first();if(!a)return out({error:'Access expired'},404);
if(a.state!=='verified'||!a.payment_id)return out({state:'pending'});
const r=await fetch('https://connect.squareupsandbox.com/v2/payments/'+encodeURIComponent(a.payment_id),{headers:{Authorization:'Bearer '+env.SQUARE_SANDBOX_ACCESS_TOKEN}});if(!r.ok)return out({error:'Payment check unavailable'},503);const {payment:p}=await r.json();
if(p?.status!=='COMPLETED'||p.order_id!==a.square_order_id||p.location_id!==env.SQUARE_SANDBOX_LOCATION_ID||p.amount_money?.amount!==a.amount||p.amount_money?.currency!=='USD'||(p.refunded_money?.amount||0)!==0)return out({error:'Payment not eligible'},409);
if(a.product_id==='custom')return out({state:'manual_fulfillment'});
if(!a.object_key?.startsWith('templates/'+a.product_id+'/'))return out({error:'File unavailable'},404);
if(new URL(request.url).searchParams.get('download')!=='1')return out({state:'ready',product:a.product_id});
const obj=await env.PROJECTS_BUCKET.get(a.object_key);if(!obj)return out({error:'File unavailable'},404);
return new Response(obj.body,{headers:{'Content-Type':'application/zip','Content-Disposition':'attachment; filename="sandbox-'+a.product_id+'.zip"','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
}catch{return out({error:'Sandbox access unavailable'},503)}
}
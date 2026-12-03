export async function onRequestGet({request,env}){
const fail=(message,status=409)=>Response.json({error:message},{status,headers:{'Cache-Control':'no-store'}});
try{
if(env.SQUARE_ENVIRONMENT!=='sandbox'||env.SQUARE_LIVE_ENABLED!=='false')return fail('Sandbox disabled',503);
const hash=async s=>new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s)));
if(!env.ADMIN_TOKEN||env.ADMIN_TOKEN.length<32)return fail('Unauthorized',401);
const a=await hash(request.headers.get('Authorization')||''),b=await hash('Bearer '+env.ADMIN_TOKEN);let diff=0;for(let i=0;i<a.length;i++)diff|=a[i]^b[i];if(diff)return fail('Unauthorized',401);
const id=new URL(request.url).searchParams.get('id');
const t=await env.DB.prepare("SELECT s.*,p.object_key FROM square_template_sandbox s JOIN template_products p ON p.id=s.product_id WHERE s.id=? AND s.state='verified' AND s.product_id IN ('essentials','elite')").bind(id).first();
if(!t?.payment_id||!t.object_key?.startsWith('templates/'+t.product_id+'/'))return fail('Verified test payment and uploaded ZIP required');
const r=await fetch('https://connect.squareupsandbox.com/v2/payments/'+encodeURIComponent(t.payment_id),{headers:{Authorization:'Bearer '+env.SQUARE_SANDBOX_ACCESS_TOKEN}});if(!r.ok)return fail('Square unavailable',503);
const {payment:p}=await r.json();if(p?.status!=='COMPLETED'||p.order_id!==t.square_order_id||p.location_id!==env.SQUARE_SANDBOX_LOCATION_ID||p.amount_money?.amount!==t.amount||p.amount_money?.currency!=='USD'||(p.refunded_money?.amount||0)!==0)return fail('Payment no longer eligible');
const obj=await env.PROJECTS_BUCKET.get(t.object_key);if(!obj)return fail('ZIP missing',404);
return new Response(obj.body,{headers:{'Content-Type':'application/zip','Content-Disposition':'attachment; filename="sandbox-'+t.product_id+'.zip"','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
}catch{return fail('Test download unavailable',503)}
}
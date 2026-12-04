export async function onRequestPost({request,env}){
const out=(status,code)=>Response.json({code},{status,headers:{'Cache-Control':'no-store'}});
try{
if(!env.SQUARE_PRODUCTION_WEBHOOK_SIGNATURE_KEY)return out(503,'configuration_missing');
const raw=await request.text();if(raw.length>200000)return out(413,'too_large');
const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(env.SQUARE_PRODUCTION_WEBHOOK_SIGNATURE_KEY),{name:'HMAC',hash:'SHA-256'},false,['verify']);
let sig;try{sig=Uint8Array.from(atob(request.headers.get('x-square-hmacsha256-signature')||''),c=>c.charCodeAt(0))}catch{return out(401,'invalid_signature')}
if(!await crypto.subtle.verify('HMAC',key,sig,new TextEncoder().encode('https://moddonthemix.com/api/square/production-webhook'+raw)))return out(401,'invalid_signature');
JSON.parse(raw);
if(env.SQUARE_LIVE_ENABLED!=='true')return out(200,'signature_verified_live_disabled');
return out(503,'production_fulfillment_not_enabled');
}catch{return out(503,'webhook_error')}
}
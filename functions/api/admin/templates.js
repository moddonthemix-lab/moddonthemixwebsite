export async function onRequest({request,env}){
 const out=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
 const hash=async s=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s)))).join(',');
 if(!env.ADMIN_TOKEN||env.ADMIN_TOKEN.length<32||await hash(request.headers.get('Authorization')||'')!==await hash('Bearer '+env.ADMIN_TOKEN))return out({error:'Unauthorized'},401);
 if(!env.DB)return out({error:'Database unavailable'},503);
 try{
 const u=new URL(request.url),action=u.searchParams.get('action'),id=u.searchParams.get('id');
 const allowed=['starter','essentials','elite','custom'], downloadable=allowed.slice(0,3),db=env.DB,bucket=env.PROJECTS_BUCKET;
 await db.prepare("CREATE TABLE IF NOT EXISTS template_marketing_choices (order_id TEXT PRIMARY KEY REFERENCES template_orders(id), opted_in INTEGER NOT NULL CHECK(opted_in IN (0,1)), consent_version TEXT NOT NULL, recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
 // Version history is additive; legacy assigned files are registered on first management action.
 await db.prepare("CREATE TABLE IF NOT EXISTS template_versions (id TEXT PRIMARY KEY, product_id TEXT NOT NULL REFERENCES template_products(id), object_key TEXT NOT NULL UNIQUE, label TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
 if(action==='delete-order'&&request.method==='POST'){
 const d=await request.json();if(d.confirm!==id)return out({error:'Confirmation required'},400);
 const guard="EXISTS(SELECT 1 FROM template_orders WHERE id=? AND total_cents=0 AND stripe_session_id IS NULL AND status='fulfilled') AND NOT EXISTS(SELECT 1 FROM template_order_items WHERE order_id=? AND price_cents<>0)";
 const order=await db.prepare("SELECT "+guard+" AS allowed").bind(id,id).first();if(!order.allowed)return out({error:'Only confirmed zero-dollar non-Stripe test registrations can be removed'},409);
 const results=await db.batch(['template_marketing_choices','template_download_grants','template_order_items','template_orders'].map(t=>db.prepare('DELETE FROM '+t+' WHERE '+(t==='template_orders'?'id':'order_id')+'=? AND '+guard).bind(id,id,id)));
 return results[3].meta.changes?out({ok:true}):out({error:'Order changed'},409);
 }
 if(['publish','publish-free','upload','download','remove-file','restore-version','delete-version'].includes(action)){
 const pid=action==='publish-free'?'starter':id;if(!allowed.includes(pid))return out({error:'Invalid product'},400);
 const p=await db.prepare('SELECT * FROM template_products WHERE id=?').bind(pid).first();if(!p)return out({error:'Product missing'},404);
 if(!bucket)return out({error:'Storage unavailable'},503);
 const valid=k=>typeof k==='string'&&k.startsWith('templates/'+pid+'/');
 if(p.object_key&&valid(p.object_key))await db.prepare("INSERT OR IGNORE INTO template_versions(id,product_id,object_key,label) VALUES(?,?,?,'Original upload')").bind(crypto.randomUUID(),pid,p.object_key).run();
 if((action==='publish'||action==='publish-free')&&request.method==='POST'){
 const d=await request.json();if(typeof d.active!=='boolean')return out({error:'Invalid status'},400);
 if(d.active&&pid!=='custom'&&(!valid(p.object_key)||!await bucket.head(p.object_key)))return out({error:'Upload ZIP first'},409);
 const result=await db.prepare('UPDATE template_products SET active=? WHERE id=? AND object_key IS ?').bind(d.active?1:0,pid,p.object_key).run();return result.meta.changes?out({ok:true}):out({error:'Product changed'},409);
 }
 if(!downloadable.includes(pid))return out({error:'Not a downloadable product'},400);
 if(action==='download'&&request.method==='GET'){
 const version=u.searchParams.get('version');const v=version?await db.prepare('SELECT object_key FROM template_versions WHERE id=? AND product_id=?').bind(version,pid).first():p;
 if(!valid(v?.object_key))return out({error:'No file'},404);const obj=await bucket.get(v.object_key);if(!obj)return out({error:'File missing'},404);
 return new Response(obj.body,{headers:{'Cache-Control':'no-store','Content-Type':'application/zip','Content-Disposition':'attachment; filename="modd-'+pid+'.zip"','X-Content-Type-Options':'nosniff'}});
 }
 if(request.method!=='POST')return out({error:'Method not allowed'},405);
 if(action==='upload'){
 const size=Number(request.headers.get('Content-Length'));if(!Number.isInteger(size)||size<4||size>25000000)return out({error:'ZIP must be between 4 bytes and 25 MB'},400);
 const label=(u.searchParams.get('label')||'New version').trim().slice(0,100);if(!label)return out({error:'Version label required'},400);
 const bytes=new Uint8Array(await request.arrayBuffer());if(bytes.length!==size||bytes[0]!==80||bytes[1]!==75||bytes[2]!==3||bytes[3]!==4)return out({error:'Invalid ZIP header'},400);
 const key='templates/'+pid+'/'+crypto.randomUUID()+'.zip';await bucket.put(key,bytes,{httpMetadata:{contentType:'application/zip'}});
 try{const results=await db.batch([db.prepare('INSERT INTO template_versions(id,product_id,object_key,label) VALUES(?,?,?,?)').bind(crypto.randomUUID(),pid,key,label),db.prepare('UPDATE template_products SET object_key=?,active=0 WHERE id=? AND object_key IS ?').bind(key,pid,p.object_key)]);if(!results[1].meta.changes){return out({error:'Product changed; upload retained in version history'},409)}}catch(e){await bucket.delete(key).catch(()=>{});throw e}return out({ok:true});
 }
 const d=await request.json();
 if(action==='remove-file'){
 if(d.confirm!==pid)return out({error:'Confirmation required'},400);
 const result=await db.prepare('UPDATE template_products SET object_key=NULL,active=0 WHERE id=? AND object_key IS ?').bind(pid,p.object_key).run();return result.meta.changes?out({ok:true}):out({error:'Product changed'},409);
 }
 const v=await db.prepare('SELECT * FROM template_versions WHERE id=? AND product_id=?').bind(d.version,pid).first();if(!valid(v?.object_key))return out({error:'Version missing'},404);
 if(action==='restore-version'){
 if(!await bucket.head(v.object_key))return out({error:'ZIP missing'},404);
 const result=await db.prepare('UPDATE template_products SET object_key=?,active=0 WHERE id=? AND object_key IS ? AND EXISTS(SELECT 1 FROM template_versions WHERE id=? AND object_key=?)').bind(v.object_key,pid,p.object_key,v.id,v.object_key).run();return result.meta.changes?out({ok:true}):out({error:'Product changed'},409);
 }
 if(action==='delete-version'){
 await db.prepare("CREATE TABLE IF NOT EXISTS square_template_orders (id TEXT PRIMARY KEY REFERENCES template_orders(id), product_id TEXT NOT NULL, object_key TEXT, token_hash TEXT NOT NULL UNIQUE, square_order_id TEXT UNIQUE, payment_id TEXT UNIQUE, expires_at TEXT, license_version TEXT NOT NULL)").run();
 if(d.confirm!==v.id)return out({error:'Confirmation required'},400);
 // Remove the version record atomically only if it is not the assigned file.
 const result=await db.prepare('DELETE FROM template_versions WHERE id=? AND NOT EXISTS(SELECT 1 FROM template_products WHERE object_key=?) AND NOT EXISTS(SELECT 1 FROM square_template_orders WHERE object_key=?)').bind(v.id,v.object_key,v.object_key).run();if(!result.meta.changes)return out({error:'Detach the current file first; purchased versions cannot be deleted'},409);
 try{await bucket.delete(v.object_key)}catch(e){await db.prepare('INSERT OR IGNORE INTO template_versions(id,product_id,object_key,label,created_at) VALUES(?,?,?,?,?)').bind(v.id,pid,v.object_key,v.label,v.created_at).run();throw e}return out({ok:true});
 }
 }
 if(request.method==='GET'&&action==='export-orders'){
 const rows=await env.DB.prepare("SELECT o.id,o.email,o.status,o.total_cents,o.created_at,(SELECT opted_in FROM template_marketing_choices WHERE order_id=o.id) AS opted_in,(SELECT recorded_at FROM template_marketing_choices WHERE order_id=o.id) AS consent_at,COALESCE((SELECT GROUP_CONCAT(CASE i.product_id WHEN 'starter' THEN 'MODD Free' WHEN 'essentials' THEN 'MODD Essential' ELSE p.title END, ', ') FROM template_order_items i JOIN template_products p ON p.id=i.product_id WHERE i.order_id=o.id),'') AS products,(SELECT COUNT(*) FROM template_order_items WHERE order_id=o.id) AS item_count FROM template_orders o ORDER BY o.created_at DESC,o.id DESC").all();
 const cell=v=>{let s=String(v??'');if(/^[\s\u0000-\u001f]*[=+\-@]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"'};
 const csv=[['Order ID','Email','Templates','Item count','Status','Total USD','Created UTC','Marketing consent','Consent recorded UTC'],...rows.results.map(o=>[o.id,o.email,o.products,o.item_count,o.status,(o.total_cents/100).toFixed(2),o.created_at,o.opted_in===1?'Opted in':o.opted_in===0?'Not opted in':'Not recorded',o.consent_at])].map(row=>row.map(cell).join(',')).join('\r\n');
 return new Response('\uFEFF'+csv,{headers:{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="modd-template-orders.csv"','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
 }
 if(request.method==='GET'){
 const products=await env.DB.prepare('SELECT id,title,price_cents,active,requirements,object_key,CASE WHEN object_key IS NULL THEN 0 ELSE 1 END AS has_file FROM template_products WHERE id IN (\'starter\',\'essentials\',\'elite\',\'custom\') ORDER BY price_cents').all();
 const orders=await env.DB.prepare("SELECT o.id,o.email,o.status,o.total_cents,o.created_at,(SELECT opted_in FROM template_marketing_choices WHERE order_id=o.id) AS opted_in,(SELECT recorded_at FROM template_marketing_choices WHERE order_id=o.id) AS consent_at,COALESCE((SELECT GROUP_CONCAT(CASE i.product_id WHEN 'starter' THEN 'MODD Free' WHEN 'essentials' THEN 'MODD Essential' ELSE p.title END, ', ') FROM template_order_items i JOIN template_products p ON p.id=i.product_id WHERE i.order_id=o.id),'') AS products,(SELECT COUNT(*) FROM template_order_items WHERE order_id=o.id) AS item_count FROM template_orders o ORDER BY o.created_at DESC,o.id DESC LIMIT 100").all();
 const performance=await env.DB.prepare("SELECT COUNT(*) AS orders,COUNT(DISTINCT lower(email)) AS customers,COALESCE(SUM(CASE WHEN status='fulfilled' AND total_cents=0 THEN 1 ELSE 0 END),0) AS free_claims,COALESCE(SUM(CASE WHEN status IN ('paid','fulfilled') AND total_cents>0 THEN 1 ELSE 0 END),0) AS paid_orders,COALESCE(SUM(CASE WHEN status IN ('paid','fulfilled') THEN total_cents ELSE 0 END),0) AS paid_cents FROM template_orders").first();
 const breakdown=await env.DB.prepare("SELECT i.product_id,COUNT(*) AS claims,COALESCE(SUM(i.price_cents),0) AS paid_cents FROM template_order_items i JOIN template_orders o ON o.id=i.order_id WHERE o.status IN ('paid','fulfilled') GROUP BY i.product_id").all();
 for(const p of products.results){if(p.object_key&&p.object_key.startsWith('templates/'+p.id+'/'))await db.prepare("INSERT OR IGNORE INTO template_versions(id,product_id,object_key,label) VALUES(?,?,?,'Original upload')").bind(crypto.randomUUID(),p.id,p.object_key).run();const vs=await db.prepare('SELECT id,label,created_at,CASE WHEN object_key IS ? THEN 1 ELSE 0 END AS current FROM template_versions WHERE product_id=? ORDER BY created_at DESC').bind(p.object_key,p.id).all();p.versions=vs.results;delete p.object_key}
 return out({performance,breakdown:breakdown.results,products:products.results.map(p=>({...p,title:({starter:'MODD Free',essentials:'MODD Essential'})[p.id]||p.title})),orders:orders.results});
 }
 if(request.method==='POST'){
 const d=await request.json();
 if(!['starter','essentials','elite','custom'].includes(d.id)||!Number.isInteger(d.price_cents)||d.price_cents<0||d.price_cents>1000000||d.id==='starter'&&d.price_cents!==0||d.id!=='starter'&&d.price_cents===0||typeof d.requirements!=='string'||d.requirements.length>4000)return out({error:'Invalid product settings'},400);
 await env.DB.prepare('UPDATE template_products SET price_cents=?,requirements=? WHERE id=?').bind(d.price_cents,d.requirements,d.id).run();
 return out({ok:true});
 }
 return out({error:'Method not allowed'},405);
 }catch{return out({error:'Template database operation failed'},503)}
}
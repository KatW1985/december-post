// Cloudflare Pages Functions — Red Collection; no dependencies.
const CODE=/^[A-Za-z0-9_-]{12}$/;
const keys=['star','snow','holly','reindeer','tree','candle','flower','bells'];
const inks=['#e9b66e','#fff0d4','#73241c','#344d37','#26263d'];
const response=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'}});
function randomId(){const a=new Uint8Array(9);crypto.getRandomValues(a);return btoa(String.fromCharCode(...a)).replace(/\+/g,'-').replace(/\//g,'_');}
const pick=(v,allowed,fallback)=>allowed.includes(v)?v:fallback;
const idx=(v,n)=>Number.isInteger(v)&&v>=0&&v<n?v:0;
const str=(v,n)=>typeof v==='string'?v.slice(0,n):'';
const num=(v,min,max,d)=>typeof v==='number'&&Number.isFinite(v)?Math.max(min,Math.min(max,v)):d;
export function cleanCard(v){
 if(!v||typeof v!=='object'||Array.isArray(v))throw Error('invalid-card');
 return {cover:idx(v.cover,7),paper:idx(v.paper,5),ink:pick(v.ink,[null,...inks],null),
 font:pick(v.font,['sans','serif','script'],'serif'),textSize:pick(v.textSize,['s','m','l'],'m'),align:pick(v.align,['left','center','right'],'center'),
 to:str(v.to,80),message:str(v.message,500),from:str(v.from,80),env:idx(v.env,3),seal:pick(v.seal,['star','tree','snow'],'star'),
 sealColor:pick(v.sealColor,['red','gold','green'],'red'),lang:pick(v.lang,['cn','en'],'cn'),
 stickers:Array.isArray(v.stickers)?v.stickers.slice(0,20).filter(x=>x&&keys.includes(x.k)).map((x,i)=>({id:i+1,k:x.k,x:num(x.x,8,92,50),y:num(x.y,8,92,50),s:num(x.s,.5,1.8,1),r:num(x.r,-180,180,0)})):[]};
}
async function readLimited(request){
 const reader=request.body?.getReader();if(!reader)throw Error('body');
 const chunks=[];let n=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;n+=value.byteLength;if(n>16384){await reader.cancel();throw Error('too-large');}chunks.push(value);}}
 finally{reader.releaseLock()}
 const bytes=new Uint8Array(n);let pos=0;for(const c of chunks){bytes.set(c,pos);pos+=c.length}
 return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))
}
export async function onRequest({request,env}){
 const url=new URL(request.url);
 if(!['GET','POST'].includes(request.method))return response({error:'method-not-allowed'},405);
 const db=env.DECEMBER_RED_DB;if(!db)return response({error:'storage-not-configured'},503);
 try{
  if(request.method==='GET'){
   const id=url.searchParams.get('id');if(!id||!CODE.test(id))return response({error:'invalid-id'},400);
   // Primary reads ensure a just-created card can be opened immediately.
   const session=typeof db.withSession==='function'?db.withSession('first-primary'):db;
   const row=await session.prepare('SELECT payload FROM december_red_cards WHERE id = ?').bind(id).first();
   if(!row)return response({error:'not-found'},404);
   return response({card:JSON.parse(row.payload)});
  }
  const origin=request.headers.get('Origin');if(origin&&origin!==url.origin)return response({error:'origin-not-allowed'},403);
  if(!request.headers.get('Content-Type')?.toLowerCase().startsWith('application/json'))return response({error:'json-required'},415);
  if(Number(request.headers.get('Content-Length'))>16384)return response({error:'too-large'},413);
  let card;try{card=cleanCard(await readLimited(request))}catch(e){return response({error:e.message==='too-large'?'too-large':'invalid-card'},e.message==='too-large'?413:400)}
  const payload=JSON.stringify(card);
  // INSERT OR IGNORE + retry avoids overwriting someone else's card even on collision.
  for(let attempt=0;attempt<4;attempt++){
   const id=randomId(),result=await db.prepare('INSERT OR IGNORE INTO december_red_cards (id, payload) VALUES (?, ?)').bind(id,payload).run();
   if(result.success&&result.meta?.changes===1)return response({id},201);
  }
  return response({error:'retry'},503);
 }catch(e){return response({error:'storage-unavailable'},503)}
}

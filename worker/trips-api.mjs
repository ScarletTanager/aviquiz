import {tripMessage as tr} from '../dist/trip-messages.mjs';
import {validateTrip} from '../dist/trip-core.mjs';
import {geographyApi} from './geography-api.mjs';
import {databaseForEnvironment} from './database.mjs';
import {resolvePrincipal} from './identity.mjs';
import {verifierForEnvironment} from './cognito.mjs';
import {AppFault,failureResponse,requestContext} from '../shared/diagnostics.mjs';
const json=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'}});
const error=(key,status)=>json({error:tr(key)},status);
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const view=r=>({id:r.id,trip:JSON.parse(r.document_json),visibility:r.visibility,revision:r.revision,createdAt:r.created_at,updatedAt:r.updated_at});
async function input(request){
 const reader=request.body?.getReader();if(!reader)throw new SyntaxError();let raw='',size=0;const decoder=new TextDecoder();
 for(;;){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>65536){await reader.cancel();throw new SyntaxError();}raw+=decoder.decode(value,{stream:true});}
 return JSON.parse(raw+decoder.decode());
}
export async function tripsApi(request,env,{verifyIdentity}={}){
 const url=new URL(request.url),match=/^\/api\/trips(?:\/([a-f0-9-]+))?$/.exec(url.pathname);
 if(!match||match[1]&&!uuid.test(match[1]))return error('notFound',404);
 const id=match[1],write=request.method!=='GET';
 if(!['GET','PUT','DELETE'].includes(request.method)||!id&&write)return error('method',405);
 if(url.search)return error('invalid',400);
 if(write&&(request.headers.get('origin')!==url.origin||request.headers.get('content-type')!=='application/json'||request.headers.get('sec-fetch-site')==='cross-site'))return error('useSite',403);
 try{
  const db=databaseForEnvironment(env);
  let actor;
  try{actor=await resolvePrincipal(request,{db,verifyIdentity:verifyIdentity||verifierForEnvironment(env)});}catch(cause){throw new AppFault('AQ-TRIP-002',{cause});}
  const owner=actor.kind==='user'?actor.userId:null;
  const read=()=>db.prepare('SELECT * FROM saved_trips WHERE id=?').bind(id).first();
  if(!id){if(!owner)return error('signIn',401);return json({trips:(await db.prepare('SELECT * FROM saved_trips WHERE owner_user_id=? ORDER BY updated_at DESC,id').bind(owner).all()).results.map(view),limit:10});}
  const existing=await read(),owns=Boolean(owner&&existing?.owner_user_id===owner);
  if(!write){if(!existing||!owns&&existing.visibility!=='public')return error('notFound',404);return json({saved:view(existing),owner:owns});}
  if(!owner)return error('signIn',401);
  if(request.headers.has('x-trip-owner')&&request.headers.get('x-trip-owner')!==owner)return error('conflict',409);
  if(existing&&!owns)return error('notFound',404);
  let body;try{body=await input(request);}catch{return error('invalid',400);}
  if(!Number.isSafeInteger(body?.revision)||body.revision<0)return error('invalid',400);
  if((existing?.revision||0)!==body.revision)return error('conflict',409);
  if(request.method==='DELETE'&&!existing)return error('notFound',404);
  let trip;
  if(request.method==='PUT'){
   try{trip=validateTrip(body.trip);if(!['private','public'].includes(body.visibility))throw new Error();}catch{return error('invalid',400);}
   // Serial bounded lookups use the same cached directory as /explore; supplied
   // labels/trails are hints only and are replaced with canonical metadata.
   const resolved=new Map();
   for(const stop of trip.stops){
    let location=resolved.get(stop.place);
    if(!location){
     const response=await geographyApi(new Request(url.origin+'/api/geography?'+new URLSearchParams({parent:stop.place,type:'regions'})),env);
     if(response.status>=500)return response;
     if(!response.ok)return error('invalid',400);
     location=await response.json();resolved.set(stop.place,location);
    }
    if(!location.parent.supported||!location.parent.quizSupported||['world','continent'].includes(location.parent.kind))return error('invalid',400);
    stop.name=location.parent.name;stop.trail=location.ancestors.map(n=>n.id);
   }
  }
  const now=new Date().toISOString(),token=crypto.randomUUID(),revision=body.revision+1;
  const audit=(action,condition,args)=>db.prepare(`INSERT INTO audit_events(id,actor_user_id,action,resource_type,resource_id,details_json,created_at) SELECT ?,?,?,'route',?,'{}',? WHERE ${condition}`).bind(crypto.randomUUID(),owner,action,id,now,...args);
  if(request.method==='DELETE'){
   // CAS deletion and its audit entry are one transaction. The audit precedes deletion.
   const results=await db.batch([
    db.prepare('UPDATE saved_trips SET mutation=?,revision=revision+1 WHERE id=? AND owner_user_id=? AND revision=?').bind(token,id,owner,body.revision),
    audit('trip.delete','EXISTS (SELECT 1 FROM saved_trips WHERE id=? AND owner_user_id=? AND mutation=?)',[id,owner,token]),
    db.prepare('DELETE FROM saved_trips WHERE id=? AND owner_user_id=? AND mutation=?').bind(id,owner,token)
   ]);
   return Number(results[0].meta?.changes)===1?json({deleted:true}):error('conflict',409);
  }
  const payload=JSON.stringify(trip);
  for(let attempt=0;attempt<12;attempt++){
   let statement;
   if(existing)statement=db.prepare('UPDATE saved_trips SET title=?,document_json=?,visibility=?,revision=?,mutation=?,updated_at=? WHERE id=? AND owner_user_id=? AND revision=?').bind(trip.title,payload,body.visibility,revision,token,now,id,owner,body.revision);
   else{
    const slots=(await db.prepare('SELECT slot FROM saved_trips WHERE owner_user_id=?').bind(owner).all()).results.map(r=>Number(r.slot));
    const slot=Array.from({length:10},(_,i)=>i+1).find(n=>!slots.includes(n));
    if(!slot)return error('limit',409);
    // Unique(owner,slot) enforces the cap even for concurrent devices/instances.
    statement=db.prepare('INSERT INTO saved_trips(id,owner_user_id,slot,title,document_json,visibility,revision,mutation,created_at,updated_at) VALUES (?,?,?,?,?,?,1,?,?,?) ON CONFLICT DO NOTHING').bind(id,owner,slot,trip.title,payload,body.visibility,token,now,now);
   }
   const results=await db.batch([statement,audit(existing?'trip.update':'trip.create','EXISTS (SELECT 1 FROM saved_trips WHERE id=? AND owner_user_id=? AND mutation=?)',[id,owner,token])]);
   if(Number(results[0].meta?.changes)===1)return json({saved:{id,trip,visibility:body.visibility,revision,createdAt:existing?.created_at||now,updatedAt:now}},existing?200:201);
   if(existing||await read())return error('conflict',409);
  }
  return error('conflict',409);
 }catch(cause){return failureResponse(cause instanceof AppFault?cause:new AppFault('AQ-TRIP-001',{cause}),env.REQUEST_DIAGNOSTICS||requestContext(env),tr('unavailable'),{operation:'trips.request',status:503});}
}

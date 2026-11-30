import {databaseForEnvironment} from './database.mjs';
import {resolvePrincipal} from './identity.mjs';
import {verifierForEnvironment} from './cognito.mjs';
import {hasPermission} from './permissions.mjs';
import {AppFault,requestContext,failureResponse,reportFailure} from '../shared/diagnostics.mjs';
import {t} from '../dist/i18n.mjs';
const DAY=86400000,UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'}});
const day=n=>new Date(n).toISOString().slice(0,10);
const hash=async text=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)))].map(x=>x.toString(16).padStart(2,'0')).join('');
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(',');
export async function metricsAccess(request,env,{verifyIdentity}={}){
 const db=databaseForEnvironment(env),actor=await resolvePrincipal(request,{db,verifyIdentity:verifyIdentity||verifierForEnvironment(env)});
 return actor.kind!=='user'?401:hasPermission(actor,'metrics.view')?200:403;
}
export function validateMetrics(input,now){
 if(!exact(input,['schema','consent','visitor','events'])||input.schema!==1||input.consent!==2||!exact(input.visitor,['id','created'])||!UUID.test(input.visitor.id)||!Number.isSafeInteger(input.visitor.created)||input.visitor.created>now+300000||input.visitor.created<now-366*DAY||!Array.isArray(input.events)||input.events.length<1||input.events.length>2)throw Error();
 const ids=new Set();
 for(const e of input.events){
  const keys=e.type==='visit'?['id','type','at']:e.type==='quiz.started'?['id','type','at','quiz','length']:e.type==='question.practiced'?['id','type','at','quiz','question']:e.type==='quiz.finished'?['id','type','at','quiz']:[];
  if(!keys.length||!exact(e,keys)||!Number.isSafeInteger(e.at)||e.at<now-DAY||e.at>now+300000||ids.has(e.id))throw Error();
  if(e.type==='visit'){if(!UUID.test(e.id))throw Error();}
  else {
   if(!UUID.test(e.quiz))throw Error();
   const suffix=e.type==='quiz.started'?'start':e.type==='quiz.finished'?'finish':'q/'+e.question;
   if(e.id!==e.quiz+'/'+suffix)throw Error();
   if(e.type==='quiz.started'&&(!Number.isSafeInteger(e.length)||e.length<1||e.length>10000))throw Error();
   if(e.type==='question.practiced'&&(!Number.isSafeInteger(e.question)||e.question<1||e.question>10000))throw Error();
  }
  ids.add(e.id);
 }
 return input;
}
// A replaceable sink boundary: product instrumentation never imports this projector.
export async function collectMetrics(db,input,{now=Date.now()}={}){
 const visitor=await hash('aviquiz:metrics:v1:'+input.visitor.id),statements=[],q=(sql,...values)=>db.prepare(sql).bind(...values);
 // The first statement locks this visitor on PostgreSQL; D1/SQLite serialize the batch.
 statements.push(q('INSERT INTO metrics_visitors(visitor,last_seen) VALUES (?,0) ON CONFLICT(visitor) DO UPDATE SET last_seen=metrics_visitors.last_seen',visitor));
 for(const e of input.events){
  const d=day(e.at),fingerprint=await hash(JSON.stringify([visitor,e.type,e.at,e.quiz||'',e.length||0,e.question||0]));
  const pending='EXISTS (SELECT 1 FROM metrics_receipts WHERE id=? AND processed=0)';
  // A conflicting retry aborts the whole atomic batch via the NOT NULL constraint.
  statements.push(q('INSERT INTO metrics_receipts(id,fingerprint,expires_at) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET fingerprint=CASE WHEN metrics_receipts.fingerprint=excluded.fingerprint THEN metrics_receipts.fingerprint ELSE NULL END',e.id,fingerprint,now+7*DAY));
  statements.push(q('INSERT INTO metrics_totals(day) VALUES (?) ON CONFLICT DO NOTHING',d));
  statements.push(q('INSERT INTO metrics_presence(visitor,day) VALUES (?,?) ON CONFLICT DO NOTHING',visitor,d));
  const newVisit='(SELECT last_seen FROM metrics_visitors WHERE visitor=?)<=?';
  statements.push(q(`UPDATE metrics_totals SET visits=visits+1 WHERE day=? AND ${pending} AND ${newVisit}`,d,e.id,visitor,now-1800000));
  statements.push(q(`UPDATE metrics_presence SET visits=visits+1 WHERE visitor=? AND day=? AND ${pending} AND ${newVisit}`,visitor,d,e.id,visitor,now-1800000));
  if(e.type==='quiz.started'){
   statements.push(q(`INSERT INTO metrics_quizzes(id,visitor,started_day,length,expires_at) SELECT ?,?,?,?,? WHERE ${pending} ON CONFLICT DO NOTHING`,e.quiz,visitor,d,e.length,now+7*DAY,e.id));
   statements.push(q(`UPDATE metrics_totals SET starts=starts+1 WHERE day=? AND ${pending}`,d,e.id));
   statements.push(q(`UPDATE metrics_presence SET starts=starts+1 WHERE visitor=? AND day=? AND ${pending}`,visitor,d,e.id));
  }else if(e.type==='question.practiced'){
   const usable='EXISTS (SELECT 1 FROM metrics_quizzes WHERE id=? AND visitor=? AND finished=0 AND length>=?)';
   statements.push(q(`INSERT INTO metrics_questions(quiz,question) SELECT ?,? WHERE ${pending} AND ${usable} ON CONFLICT DO NOTHING`,e.quiz,e.question,e.id,e.quiz,visitor,e.question));
   statements.push(q(`UPDATE metrics_totals SET questions=questions+1 WHERE day=? AND ${pending} AND ${usable}`,d,e.id,e.quiz,visitor,e.question));
   statements.push(q(`UPDATE metrics_presence SET questions=questions+1 WHERE visitor=? AND day=? AND ${pending} AND ${usable}`,visitor,d,e.id,e.quiz,visitor,e.question));
   statements.push(q(`UPDATE metrics_quizzes SET practiced=practiced+1 WHERE id=? AND visitor=? AND finished=0 AND length>=? AND ${pending}`,e.quiz,visitor,e.question,e.id));
  }else if(e.type==='quiz.finished'){
   statements.push(q(`UPDATE metrics_totals SET finishes=finishes+1,completed=completed+CASE WHEN (SELECT practiced FROM metrics_quizzes WHERE id=? AND visitor=?)>0 THEN 1 ELSE 0 END WHERE day=? AND ${pending} AND EXISTS (SELECT 1 FROM metrics_quizzes WHERE id=? AND visitor=? AND finished=0)`,e.quiz,visitor,d,e.id,e.quiz,visitor));
   statements.push(q(`UPDATE metrics_quizzes SET finished=1 WHERE id=? AND visitor=? AND ${pending}`,e.quiz,visitor,e.id));
  }
  statements.push(q(`UPDATE metrics_visitors SET last_seen=? WHERE visitor=? AND ${pending}`,now,visitor,e.id));
  statements.push(q('UPDATE metrics_receipts SET processed=1 WHERE id=?',e.id));
 }
 await db.batch(statements);
}
export async function metricsReport(db,days,now=Date.now()){
 const end=day(now),start=day(now-days*DAY),rows=(await db.prepare('SELECT * FROM metrics_totals WHERE day>=? AND day<? ORDER BY day').bind(start,end).all()).results;
 const audience=(await db.prepare('SELECT day,COUNT(*) visitors,SUM(CASE WHEN questions>0 THEN 1 ELSE 0 END) practitioners FROM metrics_presence WHERE day>=? AND day<? GROUP BY day').bind(start,end).all()).results;
 const distinct=await db.prepare('SELECT COUNT(DISTINCT visitor) visitors,COUNT(DISTINCT CASE WHEN questions>0 THEN visitor ELSE NULL END) practitioners FROM metrics_presence WHERE day>=? AND day<?').bind(start,end).first();
 const first=await db.prepare('SELECT MIN(day) AS first_day FROM metrics_totals').first();
 const byDay=new Map(rows.map(x=>[x.day,x])),byAudience=new Map(audience.map(x=>[x.day,x]));
 const series=Array.from({length:days},(_,i)=>{const d=day(now-(days-i)*DAY),r=byDay.get(d)||{},a=byAudience.get(d)||{},observed=first?.first_day&&d>=first.first_day;return {day:d,...Object.fromEntries(['visits','starts','finishes','completed','questions'].map(k=>[k,observed?Number(r[k]||0):null])),visitors:observed?Number(a.visitors||0):null,practitioners:observed?Number(a.practitioners||0):null};});
 return {schema:1,start,endExclusive:end,timezone:'UTC',firstObserved:first?.first_day||null,days,totals:{...Object.fromEntries(['visits','starts','finishes','completed','questions'].map(k=>[k,series.reduce((n,r)=>n+r[k],0)])),visitors:Number(distinct.visitors),practitioners:Number(distinct.practitioners)},series};
}
export async function maintainMetrics(env,{now=Date.now()}={}){
 const db=databaseForEnvironment(env),q=(sql,...v)=>db.prepare(sql).bind(...v);
 const results=await db.batch([
  q('DELETE FROM metrics_receipts WHERE id IN (SELECT id FROM metrics_receipts WHERE expires_at<=? LIMIT 500)',now),
  q('DELETE FROM metrics_questions WHERE quiz IN (SELECT id FROM metrics_quizzes WHERE expires_at<=? LIMIT 100)',now),
  q('DELETE FROM metrics_quizzes WHERE id IN (SELECT id FROM metrics_quizzes WHERE expires_at<=? LIMIT 100)',now),
  q('DELETE FROM metrics_presence WHERE (visitor,day) IN (SELECT visitor,day FROM metrics_presence WHERE day<? LIMIT 500)',day(now-120*DAY)),
  q('DELETE FROM metrics_visitors WHERE visitor IN (SELECT visitor FROM metrics_visitors WHERE last_seen<? LIMIT 100)',now-120*DAY),
  q('DELETE FROM metrics_totals WHERE day<?',day(Date.UTC(new Date(now).getUTCFullYear()-2,new Date(now).getUTCMonth(),new Date(now).getUTCDate())))
 ]);
 return {deleted:results.reduce((n,r)=>n+Number(r.meta?.changes||0),0)};
}
export async function metricsApi(request,env,{verifyIdentity,now=Date.now(),sink=collectMetrics}={}){
 const url=new URL(request.url),path=url.pathname;
 if(path==='/api/metrics/maintenance'){
  if(request.method!=='POST')return json({error:t('metrics:invalid')},405);
  const key=env.METRICS_MAINTENANCE_KEY,provided=request.headers.get('x-aviquiz-maintenance-key')||'';
  if(typeof key!=='string'||!/^[A-Za-z0-9_-]{43,128}$/.test(key)||provided.length!==key.length)return json({error:t('metrics:denied')},403);
  const a=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(key)),b=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(provided));
  let different=0;const bytes=new Uint8Array(b);for(const [i,v] of new Uint8Array(a).entries())different|=v^bytes[i];
  if(different)return json({error:t('metrics:denied')},403);
  // No account resolution, caller-selected database, report access, or collection toggle.
  if(url.search||request.headers.get('content-type')!=='application/json')return json({error:t('metrics:invalid')},400);
  const reader=request.body?.getReader();let body='';
  if(!reader)return json({error:t('metrics:invalid')},400);
  for(;;){const {value,done}=await reader.read();if(done)break;if(body.length+value.length>2){await reader.cancel();return json({error:t('metrics:invalid')},400);}body+=new TextDecoder().decode(value);}
  if(body!=='{}')return json({error:t('metrics:invalid')},400);
  try{return json({cleaned:true,...await maintainMetrics(env,{now})});}
  catch(cause){return failureResponse(new AppFault('AQ-METRICS-003',{cause}),requestContext(env),t('metrics:reportFailed'),{operation:'metrics.maintenance'});}
 }
 if(path==='/api/metrics/config'&&request.method==='GET')return json({enabled:env.METRICS_ENABLED==='true',schema:1,consent:2});
 if(path==='/api/metrics/collect'){
  if(request.method!=='POST')return json({error:t('metrics:invalid')},405);
  if(env.METRICS_ENABLED!=='true')return json({enabled:false},200);
  if(url.search||request.headers.get('origin')!==url.origin||request.headers.get('sec-fetch-site')==='cross-site'||request.headers.get('content-type')!=='application/json')return json({error:t('metrics:invalid')},403);
  let input;
  try{
   const reader=request.body?.getReader();if(!reader)throw Error();let size=0,text='';const decoder=new TextDecoder();
   for(;;){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>8192){await reader.cancel();throw Error();}text+=decoder.decode(value,{stream:true});}
   input=validateMetrics(JSON.parse(text+decoder.decode()),now);
  }catch{return json({error:t('metrics:invalid')},400);}
  try{
   const db=databaseForEnvironment(env),budget=await db.prepare('SELECT COUNT(*) n FROM metrics_receipts WHERE expires_at>?').bind(now+6*DAY).first();
   if(Number(budget?.n||0)>=100000)return json({error:t('metrics:limited')},429);
   await sink(db,input,{now});return json({stored:true});
  }catch(cause){
   // Distinguish a conflicting canonical retry from an unavailable database only
   // after rollback, without exposing any row or identifier in the response/log.
   try{const db=databaseForEnvironment(env),visitor=await hash('aviquiz:metrics:v1:'+input.visitor.id);
    for(const e of input.events){const prior=await db.prepare('SELECT fingerprint FROM metrics_receipts WHERE id=?').bind(e.id).first();
     const expected=await hash(JSON.stringify([visitor,e.type,e.at,e.quiz||'',e.length||0,e.question||0]));if(prior&&prior.fingerprint!==expected)return json({error:t('metrics:invalid')},409);}
   }catch{}
   return failureResponse(new AppFault('AQ-METRICS-001',{cause}),requestContext(env),t('metrics:collectFailed'),{operation:'metrics.collect'});
  }
 }
 if(path!=='/api/metrics/report'||request.method!=='GET')return json({error:t('metrics:invalid')},404);
 try{
  const access=await metricsAccess(request,env,{verifyIdentity});if(access!==200)return json({error:(access===401?t('metrics:signIn'):t('metrics:denied'))},access);
  if([...url.searchParams.keys()].some(k=>k!=='days')||url.searchParams.getAll('days').length>1||!['7','30','90'].includes(url.searchParams.get('days')||'30'))return json({error:t('metrics:invalid')},400);
  return json(await metricsReport(databaseForEnvironment(env),Number(url.searchParams.get('days')||30),now));
 }catch(cause){return failureResponse(new AppFault('AQ-METRICS-002',{cause}),requestContext(env),t('metrics:reportFailed'),{operation:'metrics.report'});}
}

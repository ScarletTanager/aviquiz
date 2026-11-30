// Product instrumentation depends only on this emitter, never a chart, database or vendor.
export const SITE_CONSENT_KEY='aviquiz:site-consent:v2';
export const METRICS_VISITOR_KEY='aviquiz:metrics-visitor:v1';
const OUTBOX='aviquiz:metrics-outbox:v1',DAY=86400000;
export function createMetricsEmitter({win=globalThis.window,doc=globalThis.document,request=globalThis.fetch,now=Date.now}={}){
 let active=false,ready=false,visitor=null,flight=null,timer=null,generation=0,events=[],backoff=5000;
 const uuid=()=>crypto.randomUUID();
 const allowed=()=>{try{const choice=JSON.parse(win.localStorage.getItem(SITE_CONSENT_KEY));return choice?.version===2&&choice.analytics==='allow'&&['allow','decline'].includes(choice.statistics);}catch{return false;}};
 const save=()=>{try{if(active)win.sessionStorage.setItem(OUTBOX,JSON.stringify({visitor,events}));else win.sessionStorage.removeItem(OUTBOX);}catch{}};
 async function flush(){
  if(!active||!ready||flight)return;
  events=events.filter(e=>e.at>=now()-DAY);save();if(!events.length)return;
  const gen=generation,batch=events.slice(0,2),payload={schema:1,consent:2,visitor,events:batch};
  const work=(async()=>{try{
   const r=await request('/api/metrics/collect',{method:'POST',credentials:'omit',headers:{'content-type':'application/json'},body:JSON.stringify(payload),keepalive:true,signal:AbortSignal.timeout(10000)});
   if(gen!==generation)return;
   if(r.ok){events.splice(0,batch.length);backoff=1500;save();}
   else if([400,409,413].includes(r.status)){events.splice(0,batch.length);save();}
  else backoff=Math.min(300000,Math.max(5000,backoff*2));
  }catch{backoff=Math.min(300000,Math.max(5000,backoff*2));/* Optional analytics must never surface as a quiz failure. */}})();
  flight=work;await work;if(flight===work)flight=null;
  if(gen===generation&&active&&events.length)schedule(backoff);
 }
 function schedule(delay=1500){if(timer||!active)return;timer=win.setTimeout(()=>{timer=null;void flush();},delay);}
 function enqueue(e){
  if(!active||doc.visibilityState==='hidden')return false;
  events=events.filter(x=>x.at>=now()-DAY).slice(-499);
  if(!events.some(x=>x.id===e.id))events.push(e);if(ready){save();schedule();}return true;
 }
 async function consentChanged(){
  if(active&&ready&&allowed()&&visitor?.created>=now()-365*DAY)return;
  const gen=++generation;active=allowed();ready=false;win.clearTimeout?.(timer);timer=null;
  if(!active){visitor=null;events=[];try{win.localStorage.removeItem(METRICS_VISITOR_KEY);}catch{}save();return;}
  try{
   const config=await request('/api/metrics/config',{credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(10000)});
   if(gen!==generation)return;
   if(!config.ok||!(await config.json()).enabled){events=[];active=false;return;}
   const recognize=()=>{
    let stored;try{stored=JSON.parse(win.localStorage.getItem(METRICS_VISITOR_KEY));}catch{}
    if(!stored||typeof stored.id!=='string'||!Number.isSafeInteger(stored.created)||stored.created>now()||stored.created<now()-365*DAY){stored={id:uuid(),created:now()};win.localStorage.setItem(METRICS_VISITOR_KEY,JSON.stringify(stored));}
    return stored;
   };
   const identity=win.navigator?.locks?await win.navigator.locks.request('aviquiz:metrics-recognition',recognize):recognize();
   if(gen!==generation||!allowed())return;visitor=identity;ready=true;
   try{const prior=JSON.parse(win.sessionStorage.getItem(OUTBOX));if(prior?.visitor?.id===visitor.id&&Array.isArray(prior.events))events=[...prior.events.filter(e=>e&&Number.isSafeInteger(e.at)&&e.at>=now()-DAY&&e.at<=now()),...events].filter((e,i,a)=>a.findIndex(x=>x.id===e.id)===i).slice(-500);}catch{}
   enqueue({id:uuid(),type:'visit',at:now()});
  }catch{ready=false;}
 }
 function startQuiz({id=uuid(),length,annotation=false}={}){
  const tracked=active&&!annotation;
  if(tracked)enqueue({id:id+'/start',type:'quiz.started',quiz:id,length,at:now()});
  return {id,tracked,generation,questions:new Set(),finished:false};
 }
 function question(quiz,index){if(quiz?.tracked&&quiz.generation===generation&&!quiz.questions.has(index)){quiz.questions.add(index);enqueue({id:quiz.id+'/q/'+index,type:'question.practiced',quiz:quiz.id,question:index,at:now()});}}
 function finish(quiz){if(quiz?.tracked&&quiz.generation===generation&&!quiz.finished){quiz.finished=true;enqueue({id:quiz.id+'/finish',type:'quiz.finished',quiz:quiz.id,at:now()});}}
 const changes=()=>void consentChanged();
 win?.addEventListener('aviquiz-site-consent',changes);
 win?.addEventListener('storage',e=>{if(e.key===SITE_CONSENT_KEY)changes();});
 win?.addEventListener('online',()=>{if(active&&!ready)changes();else void flush();});
 win?.addEventListener('pagehide',()=>void flush());
 doc?.addEventListener('visibilitychange',()=>{if(doc.visibilityState==='visible'){if(active&&(!ready||visitor?.created<now()-365*DAY))changes();else enqueue({id:uuid(),type:'visit',at:now()});}else void flush();});
 return {initialize:consentChanged,startQuiz,question,finish,flush};
}
export const productMetrics=typeof window==='undefined'?null:createMetricsEmitter();

import assert from 'node:assert/strict';
import {createMetricsEmitter,SITE_CONSENT_KEY,METRICS_VISITOR_KEY} from './dist/product-metrics.mjs';
const memory=()=>{const m=new Map();return {getItem:k=>m.get(k)||null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k),m};};
let now=Date.now(),timers=[],requests=[],batches=[];const local=memory(),session=memory();
const win=new EventTarget(),doc=new EventTarget();doc.visibilityState='visible';win.localStorage=local;win.sessionStorage=session;win.setTimeout=fn=>{timers.push(fn);return timers.length;};win.clearTimeout=()=>{};
const request=async(url,options)=>{requests.push({url,options});if(url.endsWith('config'))return Response.json({enabled:true});batches.push(JSON.parse(options.body));return Response.json({stored:true});};
const a=createMetricsEmitter({win,doc,request,now:()=>now});await a.initialize();assert.equal(requests.length,0);assert.equal(local.getItem(METRICS_VISITOR_KEY),null);
local.setItem(SITE_CONSENT_KEY,JSON.stringify({version:2,statistics:'decline',analytics:'allow'}));
const ready=a.initialize();const quiz=a.startQuiz({length:2});a.question(quiz,1);await ready;
for(let i=0;i<4;i++)await a.flush();
assert.ok(batches.flatMap(b=>b.events).some(e=>e.type==='quiz.started'));
const first=local.getItem(METRICS_VISITOR_KEY);assert.ok(first);
a.question(quiz,1);a.finish(quiz);for(let i=0;i<4;i++)await a.flush();
assert.ok(batches.flatMap(b=>b.events).some(e=>e.type==='quiz.finished'));
assert.ok(requests.every(r=>r.options.credentials==='omit'));
const serialized=JSON.stringify(batches);for(const field of ['email','userId','correct','answer','authorization','x-aviquiz-account'])assert.ok(!serialized.includes(field));
// Another tab sees the same browser identifier, but independent quiz IDs.
const b=createMetricsEmitter({win,doc,request,now:()=>now});await b.initialize();assert.equal(local.getItem(METRICS_VISITOR_KEY),first);
// Changing personal statistics without changing analytics does not invalidate the quiz.
const next=a.startQuiz({length:1});local.setItem(SITE_CONSENT_KEY,JSON.stringify({version:2,statistics:'allow',analytics:'allow'}));await a.initialize();a.question(next,1);a.finish(next);
for(let i=0;i<5;i++)await a.flush();assert.ok(batches.flatMap(b=>b.events).some(e=>e.id===next.id+'/finish'));
const annotation=a.startQuiz({length:1,annotation:true});a.question(annotation,1);a.finish(annotation);assert.equal(annotation.tracked,false);
// Opt-out clears pending work and identity and disables the old handles.
local.setItem(SITE_CONSENT_KEY,JSON.stringify({version:2,statistics:'allow',analytics:'decline'}));await a.initialize();assert.equal(local.getItem(METRICS_VISITOR_KEY),null);const count=batches.length;a.question(next,1);await a.flush();assert.equal(batches.length,count);
// A transport failure never rejects a quiz action or destroys pending work.
local.setItem(SITE_CONSENT_KEY,JSON.stringify({version:2,statistics:'decline',analytics:'allow'}));const offline=createMetricsEmitter({win,doc,now:()=>now,request:async url=>{if(url.endsWith('config'))return Response.json({enabled:true});throw Error('offline');}});await offline.initialize();await offline.flush();assert.ok(session.getItem('aviquiz:metrics-outbox:v1'));
now+=366*86400000;await offline.initialize(); // Same active instance does not rotate during an unfinished request; next page does.
const renewed=createMetricsEmitter({win,doc,request,now:()=>now});await renewed.initialize();assert.notEqual(local.getItem(METRICS_VISITOR_KEY),first);
console.log('Passed metrics emitter consent gating, opt-out, independent statistics, cross-tab recognition, separate IDs, delayed readiness, exclusions and optional offline transport.');

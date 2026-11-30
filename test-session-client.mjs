import assert from 'node:assert/strict';
import {initializeServerSignIn} from './dist/server-session-client.mjs';
import {ACCOUNT_SIGNAL_KEY} from './dist/account-notifications.mjs';
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function settle(){for(let i=0;i<12;i++)await tick();}
function browser({broadcast=true,storage=true}={}){
 const registered=new Set(['a','b']);const tabs=[],channels=new Set(),writes=[],messages=[];let identity=null,outage=false,holdStatus=null,holdAccount=null;
 const people={a:{sub:'subject-a',email:'a@example.org',userId:'app-a',permissions:['users.invite','metrics.view']},b:{sub:'subject-b',email:'b@example.org',userId:'app-b',permissions:[]}};
 class Channel{
  constructor(name){this.name=name;channels.add(this);}
  postMessage(value){messages.push(structuredClone(value));for(const peer of channels)if(peer!==this&&peer.name===this.name)queueMicrotask(()=>peer.onmessage?.({data:structuredClone(value)}));}
  close(){channels.delete(this);this.onmessage=null;}
 }
 function emitStorage(sender,key,newValue){for(const tab of tabs)if(tab!==sender){const event=new Event('storage');Object.assign(event,{key,newValue});queueMicrotask(()=>tab.win.dispatchEvent(event));}}
 function start({callback=false,hold=false,accountHold=false}={}){
  const win=new EventTarget(),doc=new EventTarget(),button=new EventTarget(),invite={hidden:true},status={textContent:''};doc.visibilityState='visible';const metrics={hidden:true,attrs:{},setAttribute(k,v){this.attrs[k]=v;},removeAttribute(k){delete this.attrs[k];}};doc.getElementById=id=>id==='metrics-link'?metrics:invite;
  const tab={win,doc,button,invite,metrics,status,requests:[],subject:null,events:[],timer:null};tabs.push(tab);
  win.BroadcastChannel=broadcast?Channel:undefined;
  win.localStorage={setItem(key,value){if(!storage)throw Error('blocked');writes.push({key,value});emitStorage(tab,key,value);},removeItem(key){if(!storage)throw Error('blocked');emitStorage(tab,key,null);}};
  win.location={href:'https://quiz.example/'+(callback?'?auth=complete':''),assign:url=>{tab.assigned=url;}};
  win.history={replaceState(_a,_b,url){win.location.href='https://quiz.example'+url;}};
  win.setTimeout=(fn,ms)=>{tab.timer={fn,ms};return 1;};win.clearTimeout=()=>{tab.timer=null;};
  win.addEventListener('aviquiz-account-changed',event=>tab.events.push(event.detail));
  let holdNext=hold,holdNextAccount=accountHold;tab.holdNextStatus=()=>{holdNext=true;};
  const request=async(url,options={})=>{
   tab.requests.push({url,options});if(outage)return new Response('',{status:503});
   const person=identity&&people[identity];
   const mismatch=()=>options.headers?.['x-aviquiz-account']&&options.headers['x-aviquiz-account']!==person?.sub;
   if(url==='/api/session'){
    const value=person?{authenticated:true,profile:{sub:person.sub,email:person.email},checkAfter:10000}:{authenticated:false};
    if(holdNext){holdNext=false;return new Promise(resolve=>{holdStatus=()=>resolve(Response.json(value));});}return Response.json(value);
   }
   if(url==='/api/account'){
    const value=person?(registered.has(identity)?{kind:'user',userId:person.userId,permissions:person.permissions}:{kind:'unregistered'}):{kind:'guest'};
    if(holdNextAccount){holdNextAccount=false;return new Promise(resolve=>{holdAccount=()=>resolve(Response.json(value));});}
    return mismatch()?new Response('',{status:409}):Response.json(value);
   }
   if(url==='/api/account/enroll'){if(mismatch())return new Response('',{status:409});registered.add(identity);return Response.json({kind:'user',userId:person.userId,permissions:person.permissions});}
   if(url==='/api/session/logout'){
    if(mismatch())return new Response('',{status:409});identity=null;return Response.json({signedOut:true,url:'https://login.example/logout'});
   }
   if(url==='/api/session/start')return Response.json({url:'https://login.example/authorize'});
   throw Error('Unexpected request: '+url);
  };
  tab.ready=initializeServerSignIn({win,doc,button,status,request,publishSubject:subject=>{tab.subject=subject;}}).then(controller=>(tab.controller=controller));return tab;
 }
 return {start,tabs,writes,messages,unregister(name){registered.delete(name);},set identity(value){identity=value;},set outage(value){outage=value;},releaseStatus(){assert.ok(holdStatus);holdStatus();},releaseAccount(){assert.ok(holdAccount);holdAccount();},close(){for(const tab of tabs)tab.controller?.close();}};
}
for(const broadcast of [true,false]){
 const app=browser({broadcast});
 try{
  const a=app.start();await a.ready;assert.equal(a.button.textContent,'Sign in');
  app.identity='a';const b=app.start({callback:true});await b.ready;await settle();
  assert.equal(a.subject,'subject-a');assert.equal(a.button.textContent,'Sign out');assert.equal(a.invite.hidden,false);
  const c=app.start();await c.ready;assert.equal(c.subject,'subject-a');assert.equal(c.button.textContent,'Sign out');
  const before=a.requests.length;await a.controller.refresh();assert.equal(a.requests.length,before+2,'stable checks read status/account without re-enrollment');
  assert.ok(a.requests.every(r=>!r.options.headers?.authorization));assert.ok(!a.requests.some(r=>r.url==='/api/account/enroll'));
  app.outage=true;await a.controller.refresh();assert.equal(a.subject,'subject-a');assert.equal(a.button.textContent,'Sign out');assert.match(a.status.textContent,/unavailable/);
  app.outage=false;await a.controller.refresh();assert.equal(a.invite.hidden,false);
  app.identity='b';const switched=app.start({callback:true});await switched.ready;await settle();
  assert.equal(a.subject,'subject-b');assert.equal(b.subject,'subject-b');assert.equal(a.invite.hidden,true);assert.ok(a.events.some(e=>e.identityChanged));
  b.button.dispatchEvent(new Event('click'));await settle();assert.equal(b.assigned,'https://login.example/logout');assert.equal(a.button.textContent,'Sign in');assert.equal(c.button.textContent,'Sign in');assert.equal(a.subject,null);
  const fresh=app.start();await fresh.ready;assert.equal(fresh.button.textContent,'Sign in');
  for(const row of app.writes){assert.equal(row.key,ACCOUNT_SIGNAL_KEY);assert.deepEqual(Object.keys(JSON.parse(row.value)).sort(),['id','type','v']);}
  for(const row of app.messages)assert.deepEqual(Object.keys(row).sort(),['id','type','v']);
  assert.ok(app.messages.length<=3,'notifications are not rebroadcast into a loop');
 }finally{app.close();}
}
// First use still registers the verified identity, then subsequent checks read it.
{
 const app=browser();try{app.identity='b';app.unregister('b');const b=app.start();await b.ready;assert.equal(b.subject,'subject-b');assert.equal(b.requests.filter(r=>r.url==='/api/account/enroll').length,1);await b.controller.refresh();assert.equal(b.requests.filter(r=>r.url==='/api/account/enroll').length,1);}finally{app.close();}
}
// A stale guest lookup cannot overwrite a sign-in received while it was pending.
{
 const app=browser();try{
  const old=app.start({hold:true});await tick();app.identity='a';const signed=app.start({callback:true});await signed.ready;await settle();app.releaseStatus();await old.ready;await settle();
  assert.equal(old.subject,'subject-a');assert.equal(old.button.textContent,'Sign out');assert.ok(old.requests.filter(r=>r.url==='/api/session').length>=2);
 }finally{app.close();}
}
// A stale permission response from account A cannot enable invitation access for B.
{
 const app=browser();try{
  app.identity='a';const old=app.start({accountHold:true});await settle();app.identity='b';const signed=app.start({callback:true});await signed.ready;await settle();app.releaseAccount();await old.ready;await settle();
  assert.equal(old.subject,'subject-b');assert.equal(old.invite.hidden,true);
 }finally{app.close();}
}
// A status lookup started before sign-out cannot resurrect the signed-in UI.
{
 const app=browser();try{
  app.identity='a';const a=app.start(),b=app.start();await Promise.all([a.ready,b.ready]);a.holdNextStatus();const stale=a.controller.refresh();await tick();
  b.button.dispatchEvent(new Event('click'));await settle();app.releaseStatus();await stale;await settle();assert.equal(a.subject,null);assert.equal(a.button.textContent,'Sign in');
 }finally{app.close();}
}
// Without notifications, the expected-subject guard detects an account change
// between the status response and the subsequent permissions read.
{
 const app=browser({broadcast:false,storage:false});try{
  app.identity='a';const a=app.start({hold:true});await tick();app.identity='b';app.releaseStatus();await a.ready;assert.equal(a.subject,'subject-b');assert.equal(a.invite.hidden,true);
 }finally{app.close();}
}
// Restoration and focus reconciliation do not depend on optional browser channels.
{
 const app=browser({broadcast:false,storage:false});try{
  const a=app.start();await a.ready;app.identity='a';const b=app.start();await b.ready;assert.equal(b.subject,'subject-a');
  a.win.dispatchEvent(new Event('focus'));await settle();assert.equal(a.subject,'subject-a');
  a.controller.close();const count=a.requests.length;a.win.dispatchEvent(new Event('focus'));await settle();assert.equal(a.requests.length,count);
 }finally{app.close();}
}
console.log('Passed shared-session client: new/reloaded tabs, live sign-in/out, account switches, BroadcastChannel/storage fallback, blocked storage, stale status/permission races, transient recovery and no credential broadcasts.');

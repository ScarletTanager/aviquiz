import {apiFailure} from './api-errors.mjs';
import {t} from './i18n.mjs';
import {accountFetch,setSessionSubject} from './auth-session.mjs';
import {accountNotifications} from './account-notifications.mjs';
// Cookies are shared by the browser, not copied through JavaScript. Notifications
// invalidate stale work and prompt a fresh server check; they never grant access.
export async function initializeServerSignIn({button,status,win=window,doc=document,request=accountFetch,publishSubject=setSessionSubject}={}){
 let user=null,timer,flight=null,pending=false,closed=false,action=false,navigating=false,generation=0,accountFingerprint=null,checkController=null;
 const listeners=[],invite=()=>doc.getElementById('invite-link');
 const changed=identityChanged=>win.dispatchEvent(new CustomEvent('aviquiz-account-changed',{detail:{identityChanged}}));
 const current=version=>!closed&&!navigating&&!action&&version===generation;
 const notifications=accountNotifications(win,()=>refresh({invalidate:true}));
 function listen(target,event,listener){target.addEventListener(event,listener);listeners.push(()=>target.removeEventListener(event,listener));}
 function hideInvite(){if(invite())invite().hidden=true;const link=doc.getElementById('metrics-link');if(link){link.hidden=true;link.removeAttribute('href');link.setAttribute('aria-disabled','true');}}
 function render(){button.hidden=false;button.textContent=user?t('auth:sign_out_48f0d3d3'):t('auth:sign_in_bfd402b2');if(!user)hideInvite();}
 function setUser(next){
  const different=user?.sub!==next?.sub;user=next;publishSubject(user?.sub||null);
  if(different){accountFingerprint=null;hideInvite();changed(true);}render();
 }
 function schedule(ms){if(closed||navigating)return;win.clearTimeout(timer);timer=win.setTimeout(()=>{if(doc.visibilityState!=='hidden')refresh();},Math.max(1000,Math.min(900000,Number(ms)||900000)));}
 function invalidate(){generation++;checkController?.abort();accountFingerprint=null;hideInvite();}
 async function failed(response){let body;try{body=await response.json();}catch{}throw apiFailure(response,body,t('auth:account_service_unavailable_guest_quizzes_remain_availa_50a7abb6'));}
 async function account(version,subject,signal){
  const headers={'content-type':'application/json','x-aviquiz-account':subject};
  let response=await request('/api/account',{cache:'no-store',headers,signal});if(!current(version))return;
  if(response.status===409||response.status===401){invalidate();pending=true;return;}
  if(!response.ok)await failed(response);let value=await response.json();if(!current(version))return;
  if(value.kind==='guest'){invalidate();pending=true;return;}
  if(value.kind==='unregistered'){
   response=await request('/api/account/enroll',{method:'POST',headers,signal,body:'{}'});if(!current(version))return;
   if(response.status===409){invalidate();pending=true;return;}if(!response.ok)await failed(response);value=await response.json();if(!current(version))return;
  }
  if(value.canBootstrap){
   response=await request('/api/account/bootstrap',{method:'POST',headers,signal,body:'{}'});if(!current(version))return;
   if(!response.ok)await failed(response);value=await response.json();if(!current(version))return;
  }
  if(value.kind!=='user')throw Error();
  if(invite())invite().hidden=!(value.administrator||value.permissions?.includes('users.invite'));
  const metrics=doc.getElementById('metrics-link');if(metrics){const allowed=value.administrator||value.permissions?.includes('metrics.view');metrics.hidden=!allowed;if(allowed){metrics.setAttribute('href','/metrics');metrics.removeAttribute('aria-disabled');}else{metrics.removeAttribute('href');metrics.setAttribute('aria-disabled','true');}}
  const fingerprint=JSON.stringify([value.userId,value.administrator===true,[...(value.permissions||[])].sort()]);
  if(accountFingerprint!==fingerprint){accountFingerprint=fingerprint;changed(false);}
 }
 async function check(){
  const version=generation,controller=new AbortController();checkController=controller;
  const timeout=AbortSignal.timeout(15000),signal=typeof AbortSignal.any==='function'?AbortSignal.any([controller.signal,timeout]):timeout;
  try{
   const response=await request('/api/session',{cache:'no-store',signal});if(!current(version))return;
   if(!response.ok)await failed(response);const session=await response.json();if(!current(version))return;
   if(session.authenticated&&(typeof session.profile?.sub!=='string'||!session.profile.sub))throw Error();
   const previous=user;setUser(session.authenticated?session.profile:null);
   if(user){
    status.textContent=t('auth:signed_in_manage_quiz_history_storage_on_the_statistics_5c818826',{v0:user.email?t('common:signedInAs',{email:user.email}):''});
    await account(version,user.sub,signal);if(!current(version))return;
   }else status.textContent=previous?t('auth:signedOut'):'';
   schedule(session.checkAfter);
  }catch(error){
   if(!current(version))return;
   // Network/provider failures preserve last-known identity and pending results;
   // they do not turn an authenticated user into a guest or discard credentials.
   hideInvite();status.textContent=error.publicMessage?error.message:t('auth:account_service_unavailable_guest_quizzes_remain_availa_50a7abb6');schedule(60000);
  }finally{if(checkController===controller)checkController=null;}
 }
 async function drain(){
  try{
   let passes=0;
   while(pending&&!closed&&!action&&!navigating&&passes++<3){pending=false;await check();}
   if(pending&&!closed&&!action&&!navigating){pending=false;schedule(60000);}
  }finally{flight=null;}
 }
 function refresh({invalidate:force=false}={}){
  if(closed||navigating)return Promise.resolve();if(force)invalidate();pending=true;
  if(!flight&&!action)flight=drain();return flight||Promise.resolve();
 }
 async function act(){
  if(action||closed||navigating)return;action=true;invalidate();const version=generation,subject=user?.sub,signingOut=!!user;
  button.disabled=true;
  try{
   const response=await request(signingOut?'/api/session/logout':'/api/session/start',{method:'POST',signal:AbortSignal.timeout(20000),headers:{'content-type':'application/json',...(subject?{'x-aviquiz-account':subject}:{})},body:'{}'});
   if(closed)return;
   if(response.status===409){pending=true;return;}if(!response.ok)await failed(response);const result=await response.json();if(closed)return;
   if(version!==generation){notifications.publish();pending=true;return;}
   if(signingOut){setUser(null);notifications.publish();}
   navigating=true;pending=false;win.clearTimeout(timer);win.location.assign(result.url);
  }catch(error){if(!closed){status.textContent=error.publicMessage?error.message:t('auth:account_service_unavailable_guest_quizzes_remain_availa_50a7abb6');schedule(60000);}}
  finally{action=false;if(!closed&&!navigating){button.disabled=false;if(pending)void refresh();}}
 }
 listen(button,'click',act);
 for(const event of ['focus','online','pageshow'])listen(win,event,()=>{if(doc.visibilityState!=='hidden')void refresh();});
 listen(win,'aviquiz-session-check',()=>refresh());
 listen(doc,'visibilitychange',()=>{if(doc.visibilityState!=='hidden')void refresh();});
 const url=new URL(win.location.href),outcome=url.searchParams.get('auth');
 if(['complete','failed'].includes(outcome)){url.searchParams.delete('auth');win.history.replaceState(null,'',url.pathname+url.search+url.hash);if(outcome==='complete')notifications.publish();}
 render();await refresh();
 if(outcome==='failed')status.textContent=t('auth:sign_in_could_not_finish_please_try_again_guest_quizzes_7323af07');
 return {refresh,close(){closed=true;generation++;checkController?.abort();win.clearTimeout(timer);notifications.close();for(const remove of listeners)remove();}};
}

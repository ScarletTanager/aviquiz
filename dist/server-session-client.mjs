import {t} from './i18n.mjs';
import {accountFetch} from './auth-session.mjs';
// No provider tokens enter browser storage in server-session mode.
export async function initializeServerSignIn({button,status,win=window,doc=document,request=accountFetch}={}){
 let user=null,timer,busy=false,accountReady=false,accountPending=false;
 const channel=typeof win.BroadcastChannel==='function'?new win.BroadcastChannel('aviquiz-account'):null;
 const changed=()=>win.dispatchEvent(new Event('aviquiz-account-changed'));
 const invite=()=>doc.getElementById('invite-link');
 function render(){button.hidden=false;button.textContent=user?t('auth:sign_out_48f0d3d3'):t('auth:sign_in_bfd402b2');if(!user&&invite())invite().hidden=true;}
 function schedule(ms){win.clearTimeout(timer);timer=win.setTimeout(()=>{if(doc.visibilityState!=='hidden')refresh();},Math.max(1000,ms));}
 async function enroll(){
  let response=await request('/api/account/enroll',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
  if(!response.ok)throw Error();let account=await response.json();
  if(account.canBootstrap){response=await request('/api/account/bootstrap',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});if(!response.ok)throw Error();account=await response.json();}
  if(account.kind!=='user')throw Error();
  if(invite())invite().hidden=!(account.administrator||account.permissions?.includes('users.invite'));
  accountReady=true;changed();
 }
 async function refresh(){
  if(busy||accountPending)return;busy=true;
  try{
   const response=await request('/api/session');if(!response.ok)throw Error();
   const session=await response.json(),previous=user?.sub;
   user=session.authenticated?session.profile:null;render();
   if(previous!==user?.sub){accountReady=false;changed();}
   if(user){
    status.textContent=t('auth:signed_in_manage_quiz_history_storage_on_the_statistics_5c818826',{v0:user.email?t('common:signedInAs',{email:user.email}):''});
    if(!accountReady){accountPending=true;try{await enroll();}finally{accountPending=false;}}
   }else status.textContent=previous?t('auth:your_session_expired_sign_in_again_when_needed_5ce1c7a8'):'';
   schedule(session.checkAfter||900000);
  }catch{
   // Preserve the last known identity and pending statistics on network/503 errors.
   status.textContent=t('auth:account_service_unavailable_guest_quizzes_remain_availa_50a7abb6');schedule(60000);
  }finally{busy=false;}
 }
 button.addEventListener('click',async()=>{
  button.disabled=true;
  try{
   const signingOut=!!user;
   const response=await request(signingOut?'/api/session/logout':'/api/session/start',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
   if(!response.ok)throw Error();const result=await response.json();
   if(signingOut){user=null;accountReady=false;render();changed();channel?.postMessage({type:'changed'});}
   win.location.assign(result.url);
  }catch{status.textContent=t('auth:account_service_unavailable_guest_quizzes_remain_availa_50a7abb6');button.disabled=false;}
 });
 for(const event of ['focus','online','pageshow','aviquiz-session-check'])win.addEventListener(event,()=>{if(doc.visibilityState!=='hidden')refresh();});
 doc.addEventListener('visibilitychange',()=>{if(doc.visibilityState!=='hidden')refresh();});
 if(channel)channel.onmessage=event=>{if(event.data?.type==='changed'){accountReady=false;refresh();}};
 const current=new URL(win.location.href),outcome=current.searchParams.get('auth');
 if(['complete','failed'].includes(outcome)){current.searchParams.delete('auth');win.history.replaceState(null,'',current.pathname+current.search+current.hash);if(outcome==='complete')channel?.postMessage({type:'changed'});}
 await refresh();
 if(outcome==='failed')status.textContent=t('auth:sign_in_could_not_finish_please_try_again_guest_quizzes_7323af07');
 return {refresh,close(){win.clearTimeout(timer);channel?.close();}};
}

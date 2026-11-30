import {t} from './i18n.mjs';
import {authConfig} from './auth-config.mjs';
import {managerSettings} from './auth-core.mjs';
let managerPromise,sessionSubject=null;
export function setSessionSubject(subject){sessionSubject=typeof subject==='string'&&subject.length<=255?subject:null;}
export async function getUserManager(){
  if(!authConfig.enabled||authConfig.sessionMode==='server')return null;
  managerPromise??=(async()=>{
    const settings=managerSettings(authConfig,location.origin);
    const {UserManager,WebStorageStateStore}=await import('./oidc-client-ts.mjs');
    return new UserManager({...settings,userStore:new WebStorageStateStore({store:sessionStorage}),stateStore:new WebStorageStateStore({store:sessionStorage})});
  })();
  return managerPromise;
}
export function accountRequestHeaders(url,origin,options,user){
  if(new URL(url,origin).origin!==origin)throw Error(t("auth-session:account_requests_must_stay_on_this_site_71ab48a0"));
  const headers=new Headers(options?.headers);
  if(user&&!user.expired&&user.id_token)headers.set('authorization',`Bearer ${user.id_token}`);
  return headers;
}
export async function accountFetch(url,options={}){
  if(authConfig.sessionMode==='server'){
    const headers=accountRequestHeaders(url,location.origin,options,null);headers.delete('authorization');
    if(new URL(url,location.origin).pathname!=='/api/session'&&sessionSubject&&!headers.has('x-aviquiz-account'))headers.set('x-aviquiz-account',sessionSubject);
    const response=await fetch(url,{...options,headers,credentials:'same-origin'});
    if(response.status===401||response.status===409&&response.headers.get('x-aviquiz-account-changed')==='true')window.dispatchEvent(new Event('aviquiz-session-check'));
    return response;
  }
  const manager=await getUserManager(),user=await manager?.getUser();
  const headers=accountRequestHeaders(url,location.origin,options,user);
  return fetch(url,{...options,headers});
}

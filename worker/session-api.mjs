import {t} from '../dist/i18n.mjs';
import {databaseForEnvironment} from './database.mjs';
import {idTokenValidatorForEnvironment} from './cognito.mjs';
import {sessionsEnabled,sessionSettings,parseSessionKeys,SESSION_COOKIE,LOGIN_COOKIE,cookie,cookieValue,randomId,hashId,seal,unseal} from './session-config.mjs';
import {providerRequest,revokeRefresh} from './session-provider.mjs';
import {createSession,sessionForRequest,terminateSession} from './session-store.mjs';
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store','referrer-policy':'no-referrer','x-content-type-options':'nosniff'}});
const redirect=url=>new Response(null,{status:303,headers:{location:url,'cache-control':'no-store','referrer-policy':'no-referrer'}});
const writeAllowed=request=>request.headers.get('origin')===new URL(request.url).origin&&request.headers.get('content-type')==='application/json'&&request.headers.get('sec-fetch-site')!=='cross-site';
export async function sessionApi(request,env,options={}){
 const url=new URL(request.url),callback=url.pathname==='/auth/callback';
 if(!sessionsEnabled(env))return json({error:t('worker-sessions:unavailable')},503);
 try{
 const settings=sessionSettings(env);
 if(url.origin!==settings.origin)return json({error:t('worker-sessions:invalidRequest')},400);
 if(request.method!==(callback||url.pathname==='/api/session'?'GET':'POST'))return json({error:t('worker-sessions:methodNotAllowed')},405);
 if(!callback&&url.search)return json({error:t('worker-sessions:invalidRequest')},400);
 if(request.method==='POST'&&!writeAllowed(request))return json({error:t('worker-sessions:useSite')},403);
 const now=(options.now||Date.now)(),db=databaseForEnvironment(env),validateId=options.validateId||idTokenValidatorForEnvironment(env);
 const q=(sql,...args)=>db.prepare(sql).bind(...args);
  if(url.pathname==='/api/session/start'){
   parseSessionKeys(env.AUTH_SESSION_KEYS);
   await q('DELETE FROM auth_login_transactions WHERE state_hash IN (SELECT state_hash FROM auth_login_transactions WHERE expires_at<=? LIMIT 100)',now).run();
   const browser=cookieValue(request,LOGIN_COOKIE)||randomId(),browserHash=await hashId(browser),state=randomId(),stateHash=await hashId(state),verifier=randomId(),nonce=randomId();
   const value=await seal(env,{verifier,nonce},settings.origin+'|login|'+stateHash);
   const inserted=await q('INSERT INTO auth_login_transactions(state_hash,browser_hash,payload,expires_at) SELECT ?,?,?,? WHERE (SELECT COUNT(*) FROM auth_login_transactions)<1000 AND (SELECT COUNT(*) FROM auth_login_transactions WHERE browser_hash=?)<5 RETURNING state_hash',stateHash,browserHash,value,now+600000,browserHash).first();
   if(!inserted)return json({error:t('worker-sessions:busy')},429);
   const target=new URL('/oauth2/authorize',settings.domain);
   target.search=new URLSearchParams({client_id:settings.clientId,redirect_uri:settings.callback,response_type:'code',scope:'openid email',state,nonce,code_challenge:await hashId(verifier),code_challenge_method:'S256'}).toString();
   const response=json({url:target.href});response.headers.append('set-cookie',cookie(LOGIN_COOKIE,browser,600));return response;
  }
  if(callback){
   let tokens;
   try{
    if(url.searchParams.has('error')||url.searchParams.getAll('state').length!==1||url.searchParams.getAll('code').length!==1)throw Error();
    const state=url.searchParams.get('state'),code=url.searchParams.get('code'),browser=cookieValue(request,LOGIN_COOKIE);
    if(!browser||!/^[A-Za-z0-9_-]{43}$/.test(state)||!code||code.length>4096)throw Error();
    const stateHash=await hashId(state),transaction=await q('DELETE FROM auth_login_transactions WHERE state_hash=? AND browser_hash=? AND expires_at>? RETURNING payload',stateHash,await hashId(browser),now).first();
    if(!transaction)throw Error();
    const value=await unseal(env,transaction.payload,settings.origin+'|login|'+stateHash);
    tokens=await providerRequest(env,'/oauth2/token',{grant_type:'authorization_code',client_id:settings.clientId,redirect_uri:settings.callback,code,code_verifier:value.verifier});
    const claims=await validateId(tokens.id_token);if(claims.nonce!==value.nonce)throw Error();
    const created=await createSession(env,tokens,claims,options);
    try{await terminateSession(request,env,options);}catch{
     await q('DELETE FROM auth_sessions WHERE id_hash=?',created.idHash).run();throw Error();
    }
    const response=redirect(settings.origin+'/?auth=complete');response.headers.append('set-cookie',cookie(SESSION_COOKIE,created.id,(created.payload.absoluteExpires-now)/1000));return response;
   }catch{
    if(tokens?.refresh_token)try{await revokeRefresh(env,tokens.refresh_token);}catch{}
    console.error(JSON.stringify({event:'session_callback_failed'}));return redirect(settings.origin+'/?auth=failed');
   }
  }
  if(url.pathname==='/api/session/logout'){
   // Do not clear the cookie if the local revocation write fails: the user can
   // retry. Upstream failure is queued after local authorization is terminated.
   const expected=request.headers.get('x-aviquiz-account');
   if(expected&&(await sessionForRequest(request,env,{...options,validateId}))?.payload.identity.subject!==expected){const response=json({error:t('worker-sessions:accountChanged')},409);response.headers.set('x-aviquiz-account-changed','true');return response;}
   await terminateSession(request,env,options);
   const target=new URL('/logout',settings.domain);target.search=new URLSearchParams({client_id:settings.clientId,logout_uri:settings.origin+'/'}).toString();
   const response=json({signedOut:true,url:target.href});response.headers.append('set-cookie',cookie(SESSION_COOKIE,'',0));response.headers.append('set-cookie',cookie(LOGIN_COOKIE,'',0));return response;
  }
  if(url.pathname!=='/api/session')return json({error:t('worker-sessions:invalidRequest')},404);
  const session=await sessionForRequest(request,env,{...options,validateId});
  const response=json(session?{authenticated:true,profile:{sub:session.payload.identity.subject,email:session.payload.identity.email,email_verified:session.payload.identity.emailVerified},expiresAt:new Date(session.payload.absoluteExpires).toISOString(),checkAfter:Math.max(1000,Math.min(900000,session.payload.tokenExpires-now-120000))}:{authenticated:false});
  // Only explicit sign-in/out changes browser cookies. A delayed status response
  // must never overwrite or delete a newer session established in another tab.
  // The callback already set the fixed absolute cookie expiry; polling cannot extend it.
  return response;
 }catch{
  console.error(JSON.stringify({event:'session_request_unavailable'}));return json({error:t('worker-sessions:temporary')},503);
 }
}

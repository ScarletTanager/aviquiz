import {databaseForEnvironment} from './database.mjs';
import {sessionSettings,SESSION_COOKIE,cookieValue,randomId,hashId,seal,unseal} from './session-config.mjs';
import {providerRequest,revokeRefresh,SessionUnavailable,RefreshRejected} from './session-provider.mjs';
const clock=options=>(options.now||Date.now)();
const q=(env,sql,...values)=>databaseForEnvironment(env).prepare(sql).bind(...values);
const aad=(env,id)=>sessionSettings(env).origin+'|session|'+id;
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export function identityFromClaims(claims){
 if(typeof claims.sub!=='string'||!claims.sub||claims.sub.length>255)throw new SessionUnavailable('Invalid authenticated identity');
 return {issuer:claims.iss,subject:claims.sub,email:typeof claims.email==='string'?claims.email.slice(0,320):'',emailVerified:claims.email_verified===true};
}
export function tokenPayload(env,tokens,claims,{now,absoluteExpires,previous}={}){
 const settings=sessionSettings(env),identity=identityFromClaims(claims);
 if(claims.iss!==settings.issuer||!Number.isFinite(claims.exp)||!Number.isFinite(claims.iat)||claims.iat*1000>now+60000||claims.exp*1000<=now||claims.exp<=claims.iat)throw new SessionUnavailable('Invalid session token claims');
 if(previous&&(identity.subject!==previous.identity.subject||identity.issuer!==previous.identity.issuer))throw new RefreshRejected('Refreshed identity does not match');
 if(typeof tokens.refresh_token!=='string'||!tokens.refresh_token||tokens.refresh_token.length>30000)throw new SessionUnavailable('A rotated refresh credential is required');
 const max=absoluteExpires??Math.min(now,claims.iat*1000)+settings.days*86400000;
 return {refreshToken:tokens.refresh_token,identity,absoluteExpires:max,tokenExpires:Math.min(claims.exp*1000,now+tokens.expires_in*1000,max)};
}
export async function createSession(env,tokens,claims,options={}){
 const now=clock(options),id=randomId(),idHash=await hashId(id),payload=tokenPayload(env,tokens,claims,{now});
 await q(env,'INSERT INTO auth_sessions(id_hash,payload,expires_at,token_expires_at,updated_at) VALUES (?,?,?,?,?)',idHash,await seal(env,payload,aad(env,idHash)),payload.absoluteExpires,payload.tokenExpires,now).run();
 return {id,idHash,payload};
}
async function payloadFor(env,row){
 const payload=await unseal(env,row.payload,aad(env,row.id_hash));
 if(payload.absoluteExpires!==Number(row.expires_at)||payload.tokenExpires!==Number(row.token_expires_at)||!payload.identity?.subject||payload.identity.issuer!==sessionSettings(env).issuer)throw new SessionUnavailable('Invalid stored session');
 return payload;
}
export async function sessionForRequest(request,env,options={}){
 const id=cookieValue(request,SESSION_COOKIE);if(!id)return null;
 const idHash=await hashId(id),now=clock(options);
 let row=await q(env,'SELECT * FROM auth_sessions WHERE id_hash=?',idHash).first();
 if(!row||row.revoked_at!==null||Number(row.expires_at)<=now)return null;
 let payload=await payloadFor(env,row);
 if(payload.tokenExpires>now+120000)return {id,idHash,payload};
 const owner=randomId();
 const lease=await q(env,'UPDATE auth_sessions SET lease_owner=?,lease_until=? WHERE id_hash=? AND revision=? AND revoked_at IS NULL AND expires_at>? AND lease_until<=? RETURNING id_hash',owner,now+30000,idHash,row.revision,now,now).first();
 if(!lease){
  if(payload.tokenExpires>now)return {id,idHash,payload};
  for(let i=0;i<24;i++){
   await (options.wait||delay)(400);row=await q(env,'SELECT * FROM auth_sessions WHERE id_hash=?',idHash).first();
   if(!row||row.revoked_at!==null||Number(row.expires_at)<=clock(options))return null;
   if(Number(row.token_expires_at)>clock(options)+5000){payload=await payloadFor(env,row);return {id,idHash,payload};}
   if(Number(row.lease_until)<=clock(options))break;
  }
  throw new SessionUnavailable('Session renewal is in progress');
 }
 let tokens;
 try{
  tokens=await providerRequest(env,'/oauth2/token',{grant_type:'refresh_token',client_id:sessionSettings(env).clientId,refresh_token:payload.refreshToken});
  const claims=await options.validateId(tokens.id_token);
  const renewed=tokenPayload(env,tokens,claims,{now:clock(options),absoluteExpires:payload.absoluteExpires,previous:payload});
  const saved=await q(env,'UPDATE auth_sessions SET payload=?,token_expires_at=?,revision=revision+1,lease_owner=NULL,lease_until=0,updated_at=? WHERE id_hash=? AND lease_owner=? AND revision=? AND revoked_at IS NULL AND expires_at>? RETURNING id_hash',await seal(env,renewed,aad(env,idHash)),renewed.tokenExpires,clock(options),idHash,owner,row.revision,clock(options)).first();
  if(!saved){try{await revokeRefresh(env,renewed.refreshToken);}catch{}return null;}
  return {id,idHash,payload:renewed};
 }catch(error){
  if(tokens?.refresh_token)try{await revokeRefresh(env,tokens.refresh_token);}catch{}
  if(error instanceof RefreshRejected){
   await q(env,'UPDATE auth_sessions SET revoked_at=?,revocation_pending=1,revoke_after=?,revision=revision+1,lease_owner=NULL,lease_until=0,updated_at=? WHERE id_hash=? AND lease_owner=? AND revoked_at IS NULL',clock(options),clock(options),clock(options),idHash,owner).run();return null;
  }
  // A temporary failure must not delete the credential or turn a signed-in user
  // into a guest. An existing unexpired identity may still serve this request.
  if(!tokens&&payload.tokenExpires>clock(options))return {id,idHash,payload};
  throw new SessionUnavailable('Session renewal is temporarily unavailable');
 }finally{await q(env,'UPDATE auth_sessions SET lease_owner=NULL,lease_until=0 WHERE id_hash=? AND lease_owner=?',idHash,owner).run();}
}
export async function attemptRevocation(env,idHash,options={}){
 const now=clock(options),owner=randomId();
 const row=await q(env,'UPDATE auth_sessions SET lease_owner=?,lease_until=? WHERE id_hash=? AND revoked_at IS NOT NULL AND revocation_pending=1 AND revoke_after<=? AND lease_until<=? RETURNING *',owner,now+30000,idHash,now,now).first();
 if(!row)return false;
 try{
  const payload=await payloadFor(env,row);await revokeRefresh(env,payload.refreshToken);
  await q(env,'DELETE FROM auth_sessions WHERE id_hash=? AND lease_owner=? AND revoked_at IS NOT NULL',idHash,owner).run();return true;
 }catch{
  const attempts=Number(row.revoke_attempts)+1;
  await q(env,'UPDATE auth_sessions SET revoke_attempts=?,revoke_after=?,lease_owner=NULL,lease_until=0 WHERE id_hash=? AND lease_owner=?',attempts,now+Math.min(3600000,60000*2**Math.min(attempts-1,6)),idHash,owner).run();return false;
 }
}
export async function terminateSession(request,env,options={}){
 const id=cookieValue(request,SESSION_COOKIE);if(!id)return;
 const now=clock(options),idHash=await hashId(id);
 await q(env,'UPDATE auth_sessions SET revoked_at=?,revocation_pending=1,revoke_after=?,revision=revision+1,lease_owner=NULL,lease_until=0,updated_at=? WHERE id_hash=? AND revoked_at IS NULL',now,now,now,idHash).run();
 await attemptRevocation(env,idHash,options);
}
export async function maintainSessions(env,options={}){
 const limit=options.maxRevocations===2?2:20;
 const now=clock(options),rows=(await q(env,'SELECT id_hash FROM auth_sessions WHERE revoked_at IS NOT NULL AND revocation_pending=1 AND revoke_after<=? AND lease_until<=? ORDER BY revoke_after LIMIT ?',now,now,limit).all()).results;
 let revoked=0;for(const row of rows)revoked+=Number(await attemptRevocation(env,row.id_hash,options));
 await q(env,'DELETE FROM auth_login_transactions WHERE state_hash IN (SELECT state_hash FROM auth_login_transactions WHERE expires_at<=? LIMIT 100)',now).run();
 await q(env,'DELETE FROM auth_sessions WHERE id_hash IN (SELECT id_hash FROM auth_sessions WHERE expires_at<=? LIMIT 100)',now).run();
 return {examined:rows.length,revoked};
}

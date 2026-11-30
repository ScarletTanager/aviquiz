import {maintainSessions} from './session-store.mjs';
import {AppFault,reportFailure,requestContext} from '../shared/diagnostics.mjs';
// Activity-driven fallback for hosts without a native cron binding. No idle timer
// is implied: work resumes with traffic. Distributed row leases protect revocation.
export function activityMaintenance({run=maintainSessions,now=Date.now,report=reportFailure}={}){
 let next=0,pending=null;
 return (env,ctx)=>{
  if(env.AUTH_SESSION_ACTIVITY_MAINTENANCE!=='true'||typeof ctx?.waitUntil!=='function'||pending||now()<next)return false;
  next=now()+60000;
  pending=Promise.resolve().then(()=>run(env,{maxRevocations:2})).catch(cause=>{
   report(new AppFault('AQ-AUTH-001',{cause}),requestContext(env),{operation:'auth.session_maintenance'});
  }).finally(()=>{pending=null;});
  ctx.waitUntil(pending);return true;
 };
}

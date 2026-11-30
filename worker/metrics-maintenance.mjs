import {maintainMetrics} from './metrics.mjs';
import {AppFault,reportFailure,requestContext} from '../shared/diagnostics.mjs';
// Opportunistic catch-up only. A deployment's scheduled maintenance is mandatory
// before activating analytics; traffic is not a guarantee of retention deadlines.
let next=0,flight;
export function metricsMaintenanceOnActivity(env,ctx){
 if(env.METRICS_ENABLED!=='true'||!ctx?.waitUntil||flight||Date.now()<next)return;
 next=Date.now()+60000;
 flight=maintainMetrics(env).catch(cause=>reportFailure(new AppFault('AQ-METRICS-003',{cause}),requestContext(env),{operation:'metrics.cleanup'})).finally(()=>{flight=null;});ctx.waitUntil(flight);
}

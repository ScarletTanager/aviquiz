import {createDatabaseEnvironment} from './database/index.mjs';
import {maintainSessions} from '../dist/server/index.js';
// Run under the service's protected environment; output contains counts only.
if(import.meta.main){
 let env;
 try{env=await createDatabaseEnvironment(process.env);if(env.AUTH_SESSION_ENABLED!=='true')throw Error();console.log(JSON.stringify(await maintainSessions(env)));}
 catch{console.error('Session maintenance could not complete. Check runtime configuration and database availability.');process.exitCode=1;}
 finally{await env?.DB.close();env?.EBD_BUCKET?.close?.();}
}

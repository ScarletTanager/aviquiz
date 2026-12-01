import {open,realpath} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
const ORIGIN='https://sandy-colombia-bird-quiz.scarlet-tanager.chatgpt.site';
export async function remoteCleanup(config,{fetcher=fetch}={}){
 if(config.origin!==ORIGIN||! /^[A-Za-z0-9_-]{43,128}$/.test(config.maintenanceKey||'')||typeof config.siteServiceToken!=='string'||!config.siteServiceToken||/[\r\n]/.test(config.siteServiceToken))throw Error('configuration');
 const response=await fetcher(ORIGIN+'/api/metrics/maintenance',{method:'POST',redirect:'error',signal:AbortSignal.timeout(20000),headers:{'content-type':'application/json','x-aviquiz-maintenance-key':config.maintenanceKey,'OAI-Sites-Authorization':'Bearer '+config.siteServiceToken},body:'{}'});
 if(!response.ok)throw Object.assign(Error('http'),{status:response.status});
 if(!response.headers.get('content-type')?.includes('application/json'))throw Error('response');
 const reader=response.body.getReader();let body='';for(;;){const {value,done}=await reader.read();if(done)break;if(body.length+value.length>1024){await reader.cancel();throw Error('response');}body+=new TextDecoder().decode(value);}
 const result=JSON.parse(body);if(result.cleaned!==true||!Number.isSafeInteger(result.deleted)||result.deleted<0)throw Error('response');
 return {event:'metrics_cleanup_completed',environment:'staging',deleted:result.deleted};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(await realpath(process.argv[1])).href){
 try{
  const handle=await open(process.argv[2],'r');let config;
  try{const info=await handle.stat();
   if(!info.isFile()||(info.mode&0o037)!==0||info.size>16000)throw Error('file_permissions');
   config=JSON.parse(await handle.readFile('utf8'));
  }finally{await handle.close();}
  console.log(JSON.stringify(await remoteCleanup(config)));
 }catch(error){const reason=['configuration','file_permissions','http','response'].includes(error?.message)?error.message:'request_or_credential_failure';console.error(JSON.stringify({code:'AQ-METRICS-003',message:'Staging metrics cleanup failed. Check protected credentials, staging access, deployment and database.',reason,...(reason==='http'?{status:error.status}:{})}));process.exitCode=1;}
}

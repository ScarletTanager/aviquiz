// Internal operator messages are English. Public messages remain localized.
// Codes are a stable contract: do not recycle or infer them from translated text.
export const ERRORS=Object.freeze({
 'AQ-DATA-001':{message:'Serving storage is not configured.',retryable:false},
 'AQ-DATA-002':{message:'A referenced serving object is missing.',retryable:false},
 'AQ-DATA-003':{message:'Serving data failed schema, size, reference or integrity validation.',retryable:false},
 'AQ-STORE-001':{message:'Object storage denied access or rejected its configuration.',retryable:false},
 'AQ-STORE-002':{message:'Object storage is temporarily unavailable.',retryable:true},
 'AQ-STORE-003':{message:'Object storage read failed; the cause is not classified.',retryable:false},
 'AQ-LOC-001':{message:'Location metadata requests are rate limited; respect the cooldown.',retryable:false},
 'AQ-LOC-002':{message:'The location metadata provider is temporarily unavailable.',retryable:true},
 'AQ-LOC-003':{message:'The location metadata provider returned an invalid or rejected response.',retryable:false},
 'AQ-LOC-004':{message:'The location provider request failed; the cause is not classified.',retryable:false},
 'AQ-CACHE-001':{message:'The persistent location cache could not be read.',retryable:false},
 'AQ-CACHE-002':{message:'Persistent location cache publication failed or could not be confirmed.',retryable:false},
 'AQ-CACHE-003':{message:'Persistent location cache capacity was reached; existing data was retained.',retryable:false},
 'AQ-METRICS-001':{message:'Product metrics collection failed; quiz use is unaffected.',retryable:false},
 'AQ-METRICS-002':{message:'Site metrics report could not be read.',retryable:false},
 'AQ-METRICS-003':{message:'Metrics retention cleanup failed; expired records remain pending.',retryable:false},
 'AQ-COLLECT-001':{message:'The dedicated collector login browser could not remain open; collection was not started.',retryable:false},
 'AQ-COLLECT-002':{message:'Photo coverage audit or retry preparation failed; no partial requeue was committed.',retryable:false},
 'AQ-COLLECT-003':{message:'Catalog service/data failure prevented accepting photo results; collection backoff applies.',retryable:true},
 'AQ-COLLECT-004':{message:'Browser automation interrupted catalog collection; bounded recovery or operator restart is required.',retryable:false},
 'AQ-EBD-001':{message:'EBD processing stopped at a configured resource limit; completed stages remain available.',retryable:false},
 'AQ-AUTH-001':{message:'Session maintenance failed; pending cleanup or provider revocations remain queued.',retryable:false},
 'AQ-TRIP-001':{message:'Saved trip storage could not complete the request.',retryable:false},
 'AQ-TRIP-002':{message:'Trip account verification failed; access was not downgraded.',retryable:false},
 'AQ-DB-001':{message:'The application database operation failed.',retryable:false},
 'AQ-APP-001':{message:'An unexpected application error interrupted the request.',retryable:false},
 'AQ-APP-002':{message:'A handler returned a server failure without structured cause details.',retryable:false}
});
export class AppFault extends Error{
 constructor(code,{cause,operation,details={}}={}){super(ERRORS[code]?.message||ERRORS['AQ-APP-001'].message,{cause});this.name='AppFault';this.appCode=ERRORS[code]?code:'AQ-APP-001';this.operation=operation;this.details=details;}
}
const nativeCodes=new Set(['ECONNRESET','ECONNREFUSED','ETIMEDOUT','EAI_AGAIN','ENOTFOUND','EACCES','EPERM','ENOENT','ENOSPC','ERR_SQLITE_ERROR','SQLITE_BUSY','SQLITE_FULL','SQLITE_CORRUPT','08000','08001','08003','08006','08P01','53300','53400','57P01','57P02','57P03','28P01','42501','42P01']);
const transientCodes=new Set(['ECONNRESET','ECONNREFUSED','ETIMEDOUT','EAI_AGAIN']);
const frameFiles=['worker/trips-api.mjs','worker/metrics.mjs','worker/metrics-maintenance.mjs','worker/geography-api.mjs','worker/seasonal-api.mjs','worker/serving-reader.mjs','worker/index.mjs','server/ebird-locations.mjs','server/location-cache.mjs','server/ebd-spaces.mjs','server/ebd-files.mjs','server/http.mjs','shared/diagnostics.mjs','dist/server/index.js'];
function safeFrames(error){
 if(typeof error.stack!=='string')return [];const frames=[];
 for(const line of error.stack.slice(0,10000).split('\n').slice(1))for(const module of frameFiles){const at=line.lastIndexOf('/'+module+':');if(at<0)continue;const match=/^([0-9]{1,7}):([0-9]{1,7})\)?$/.exec(line.slice(at+module.length+2).trim());if(match){frames.push({module,line:Number(match[1]),column:Number(match[2])});break;}}return frames.slice(0,4);
}
const providerCodes=new Set(['AccessDenied','InvalidAccessKeyId','SignatureDoesNotMatch','PreconditionFailed','NotImplemented','SlowDown','NoSuchBucket','SpacesRequestFailed']);
export function safeCause(error){
 const result=[];for(let e=error,i=0;e&&i<5;e=e.cause,i++){
  const row={type:['AppFault','Error','TypeError','SyntaxError','AbortError','TimeoutError','RangeError'].includes(e.name)?e.name:'Error'};
  if(nativeCodes.has(e.code))row.nativeCode=e.code;
  if(providerCodes.has(e.providerCode))row.providerCode=e.providerCode;
  if(Number.isInteger(e.providerStatus)&&e.providerStatus>=100&&e.providerStatus<=599)row.providerStatus=e.providerStatus;
  if(e.retryHandled===true)row.retryHandled=true;
  if(Number.isInteger(e.providerAttempts)&&e.providerAttempts>=1&&e.providerAttempts<=32)row.providerAttempts=e.providerAttempts;
  if(ERRORS[e.appCode])row.code=e.appCode;
  const frames=safeFrames(e);if(frames.length)row.frames=frames;
  result.push(row);
 }return result;
}
export function fault(error,fallback='AQ-APP-001',operation){
 if(error instanceof AppFault)return error;
 const causes=safeCause(error),status=error?.providerStatus;
 const known=causes.find(c=>ERRORS[c.code]);
 let code=fallback;
 if(error?.databaseError)code='AQ-DB-001';
 else if(['AccessDenied','InvalidAccessKeyId','SignatureDoesNotMatch','NoSuchBucket'].includes(error?.providerCode)||causes.some(c=>c.nativeCode==='EACCES'||c.nativeCode==='EPERM')||[401,403].includes(status))code='AQ-STORE-001';
 else if(causes.some(c=>transientCodes.has(c.nativeCode)||c.type==='TimeoutError')||[408,429,500,502,503,504].includes(status))code='AQ-STORE-002';
 if(known)code=known.code;
 return new AppFault(code,{cause:error,operation});
}
const geography=value=>typeof value==='string'&&(/^(?:[A-Z]{2}(?:-[A-Z0-9]{1,12}){0,2}|L[0-9]+|world)$/.test(value)||/^continent:(Africa|Asia|Europe|Oceania|North America|South America|Other areas)$/.test(value));
function safeDetails(input={}){
 const result={};
 for(const [key,value]of Object.entries(input)){
  if(['geography','parent'].includes(key)&&geography(value))result[key]=value;
  else if(['servingRevision','packageRevision','objectHash'].includes(key)&&typeof value==='string'&&/^[a-f0-9]{64}$/.test(value))result[key]=value;
  else if(key==='release'&&typeof value==='string'&&/^v[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/.test(value))result[key]=value;
  else if(key==='validation'&&['schema','checksum','compressed_size','descriptor','reference','range','decompression','raw_size','json'].includes(value))result[key]=value;
  else if(['attempt','attempts','upstreamStatus','retryAfterSeconds'].includes(key)&&Number.isSafeInteger(value)&&value>=0&&value<=86400)result[key]=value;
  else if(['degraded','retryHandled'].includes(key)&&typeof value==='boolean')result[key]=value;
  else if(key==='directoryType'&&['regions','hotspots','countries'].includes(value))result[key]=value;
 }
 return result;
}
export function requestContext(env={}){const context=env.REQUEST_DIAGNOSTICS;return context&&typeof context.requestId==='string'&&/^[a-f0-9-]{36}$/.test(context.requestId)&&Number.isFinite(context.startedAt)?context:{requestId:crypto.randomUUID(),startedAt:performance.now()};}
export function reportFailure(error,context,{operation='request',details={},level='error'}={}){
 const e=fault(error),definition=ERRORS[e.appCode];
 const entry={timestamp:new Date().toISOString(),level,event:'application_failure',code:e.appCode,message:definition.message,requestId:context.requestId,operation:/^[a-z][a-z0-9_.-]{0,79}$/.test(e.operation||operation)?e.operation||operation:'request',elapsedMs:Math.max(0,Math.round(performance.now()-context.startedAt)),retryable:definition.retryable,...safeDetails(details),...safeDetails(e.details),...(typeof context.release==='string'&&/^v[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/.test(context.release)?{release:context.release}:{}),causes:safeCause(e)};
 // No raw Error.message/stack, headers, URLs, query strings, bodies, accounts or
 // provider response payloads are serialized. Known cause codes are retained.
 (level==='warn'?console.warn:console.error)(JSON.stringify(entry));return e;
}
export function diagnosticResponse(response,context){const headers=new Headers(response.headers);headers.set('x-request-id',context.requestId);return new Response(response.body,{status:response.status,statusText:response.statusText,headers});}
export function failureResponse(error,context,message,{operation,details,status=503}={}){
 const e=reportFailure(error,context,{operation,details});
 return new Response(JSON.stringify({error:message,code:e.appCode,requestId:context.requestId,retryable:ERRORS[e.appCode].retryable}),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','x-request-id':context.requestId}});
}
export async function retryRead(read,{context,operation,details={},fallback='AQ-STORE-003',wait=ms=>new Promise(r=>setTimeout(r,ms))}={}){
 context ||= requestContext();
 for(let attempt=1;;attempt++)try{return await read();}catch(error){
  let e=fault(error,fallback,operation);if(fallback==='AQ-LOC-004'&&e.appCode==='AQ-STORE-002')e=new AppFault('AQ-LOC-002',{cause:e,operation});
  e.details={...e.details,attempts:attempt};
  if(attempt>=2||!ERRORS[e.appCode].retryable||error?.retryHandled)throw e;
  reportFailure(e,context,{operation,details:{...details,attempt},level:'warn'});await wait(100+Math.floor(Math.random()*101));
 }
}

export function requestLifecycle(event,context,{status,details={}}={}){
 if(!['request_started','request_completed'].includes(event))return;
 console.info(JSON.stringify({timestamp:new Date().toISOString(),level:'info',event,message:event==='request_started'?'Geography request started.':'Geography request completed.',requestId:context.requestId,operation:'http.geography',elapsedMs:Math.max(0,Math.round(performance.now()-context.startedAt)),...(Number.isInteger(status)?{status}:{}),...safeDetails(details),...safeDetails({release:context.release})}));
}

export async function annotateLegacyFailure(response,context){
 if(response.status<500||!response.headers.get('content-type')?.includes('application/json'))return response;
 const value=await response.clone().json();if(ERRORS[value.code])return response;
 const e=reportFailure(new AppFault('AQ-APP-002'),context,{operation:'request.legacy_handler'});
 // Older endpoints use requestId/code as business/audit references. Preserve
 // those contracts rather than replacing an invitation's investigation ID.
 const body={...value,...(value.code?{diagnosticCode:e.appCode}:{code:e.appCode}),...(value.requestId?{diagnosticRequestId:context.requestId}:{requestId:context.requestId}),...(value.retryable===undefined?{retryable:false}:{})};
 return new Response(JSON.stringify(body),{status:response.status,headers:response.headers});
}

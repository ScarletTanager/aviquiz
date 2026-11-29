import {AppFault,retryRead,requestContext} from '../shared/diagnostics.mjs';
// Platform-independent, hash-verified metadata reads. No credentials or storage URLs.
import registry from './seasonal-packages.json' with {type:'json'};
export const SERVING_SCHEMA='aviquiz-serving-release-v1';
const caches=new WeakMap(),flights=new WeakMap(),origins=new WeakMap(),contexts=new WeakMap(),LIMIT=12*1024*1024;
// Workers I/O and the promises waiting on it belong to one request. Only fully
// decoded, verified JSON may be shared between invocations. In particular, a
// disconnected request must not leave later requests waiting on its semaphore.
export function servingRequest(env){
 const bucket=env.EBD_BUCKET;if(!bucket||origins.has(bucket))return env;
 if(typeof bucket.get!=='function')throw new AppFault('AQ-DATA-001',{operation:'storage.binding'});
 const context=requestContext(env);
 const scoped=new Proxy(bucket,{get(target,key){const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;}});
 contexts.set(scoped,context);origins.set(scoped,bucket);return {...env,EBD_BUCKET:scoped};
}
async function objectBytes(bucket,key,options){
 return retryRead(async()=>{const object=await bucket.get(key,options);return object?object.arrayBuffer():null;},{context:contexts.get(bucket)||requestContext(),operation:options?.range?'data.facts.read':'data.metadata.read',details:{objectHash:key}});
}
export const digest=async bytes=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(n=>n.toString(16).padStart(2,'0')).join('');
async function decode(bytes,rawBytes){
 if(!Number.isSafeInteger(rawBytes)||rawBytes<1||rawBytes>32*1024*1024)throw new AppFault('AQ-DATA-003',{operation:'data.decode.limit',details:{validation:'descriptor'}});
 try{
 const reader=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();const parts=[];let size=0;
 for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>rawBytes){await reader.cancel();throw new AppFault('AQ-DATA-003',{operation:'data.decode.size',details:{validation:'raw_size'}});}parts.push(value);}
 if(size!==rawBytes)throw new AppFault('AQ-DATA-003',{operation:'data.decode.size',details:{validation:'raw_size'}});const raw=new Uint8Array(size);let offset=0;for(const p of parts){raw.set(p,offset);offset+=p.length;}try{return JSON.parse(new TextDecoder().decode(raw));}catch(cause){throw new AppFault('AQ-DATA-003',{cause,operation:'data.decode',details:{validation:'json'}});}
 }catch(cause){if(cause instanceof AppFault)throw cause;throw new AppFault('AQ-DATA-003',{cause,operation:'data.decompress',details:{validation:'decompression'}});}
}
export async function readMetadata(bucket,ref,schema){
 if(!bucket||!ref||!/^[a-f0-9]{64}$/.test(ref.sha256)||ref.encoding!=='gzip-json'||!Number.isSafeInteger(ref.bytes)||ref.bytes<1||ref.bytes>4*1024*1024||!Number.isSafeInteger(ref.rawBytes)||ref.rawBytes<1||ref.rawBytes>4*1024*1024)throw new AppFault('AQ-DATA-003',{operation:'data.metadata.descriptor',details:{objectHash:ref?.sha256,validation:'descriptor'}});
 const origin=origins.get(bucket)||bucket;
 let cache=caches.get(origin);if(!cache){cache={entries:new Map(),size:0};caches.set(origin,cache);}
 let flight=flights.get(bucket);if(!flight){flight={pending:new Map(),active:0,waiting:[]};flights.set(bucket,flight);}
 const key=ref.sha256,signature=JSON.stringify([schema,ref.bytes,ref.rawBytes]);let value=cache.entries.get(key);
 if(value){if(value.signature!==signature)throw new AppFault('AQ-DATA-003');cache.entries.delete(key);cache.entries.set(key,value);return value.value;}
 if(flight.pending.has(key)){const current=flight.pending.get(key);if(current.signature!==signature)throw new AppFault('AQ-DATA-003');return current.promise;}
 async function load(){
  if(flight.active>=4)await new Promise(resolve=>flight.waiting.push(resolve));else flight.active++;
  try{
   const bytes=await objectBytes(bucket,key);if(!bytes)throw new AppFault('AQ-DATA-002',{operation:'data.metadata.read',details:{objectHash:key}});
   if(bytes.byteLength!==ref.bytes||await digest(bytes)!==key)throw new AppFault('AQ-DATA-003',{operation:'data.metadata.verify',details:{objectHash:key,validation:bytes.byteLength!==ref.bytes?'compressed_size':'checksum'}});
   let parsed;try{parsed=await decode(bytes,ref.rawBytes);}catch(error){if(error instanceof AppFault)error.details={...error.details,objectHash:key};throw error;}if(parsed.schema!==schema)throw new AppFault('AQ-DATA-003',{operation:'data.metadata.schema',details:{objectHash:key,validation:'schema'}});
   const weight=ref.rawBytes*3;
   if(weight<=LIMIT){while(cache.size+weight>LIMIT&&cache.entries.size){const oldest=cache.entries.keys().next().value;cache.size-=cache.entries.get(oldest).weight;cache.entries.delete(oldest);}cache.entries.set(key,{value:parsed,signature,weight});cache.size+=weight;}
   return parsed;
  }finally{const next=flight.waiting.shift();if(next)next();else flight.active--;}
 }
 const promise=load().finally(()=>flight.pending.delete(key));flight.pending.set(key,{promise,signature});return promise;
}
export function servingRegistry(env){const r=env.SEASONAL_RELEASE||registry;if(r.schema!==SERVING_SCHEMA)throw new AppFault('AQ-DATA-003',{operation:'data.registry',details:{validation:'schema'}});return r;}
export async function navigationRecord(env,id){const r=servingRegistry(env),key=(await digest(new TextEncoder().encode(id))).slice(0,2),ref=r.navigation[key];if(!ref)return null;return (await readMetadata(env.EBD_BUCKET,ref,'aviquiz-navigation-shard-v1')).records[id]||null;}
export async function placePackage(env,id){const record=await navigationRecord(env,id),route=record?.routes[0];if(!route)return null;const pkg=servingRegistry(env).packages.find(p=>p.package.geography===route.geography);if(!pkg)throw new AppFault('AQ-DATA-003');return {pkg,entry:route.entry,node:record.node};}
export async function factRecord(bucket,pkg,entry){
 const chunk=pkg.index.chunks[entry.chunk];if(!bucket)throw new AppFault('AQ-DATA-001');if(!chunk)throw new AppFault('AQ-DATA-003',{validation:'reference'});
 if(!Number.isSafeInteger(entry.offset)||entry.offset<0||!Number.isSafeInteger(entry.length)||entry.length<1||entry.offset+entry.length>chunk.bytes)throw new AppFault('AQ-DATA-003',{operation:'data.facts.range',details:{objectHash:chunk.sha256,validation:'range'}});
 const bytes=await objectBytes(bucket,chunk.sha256,{range:{offset:entry.offset,length:entry.length}});if(!bytes)throw new AppFault('AQ-DATA-002',{operation:'data.facts.read',details:{objectHash:chunk.sha256}});if(bytes.byteLength!==entry.length||await digest(bytes)!==entry.sha256)throw new AppFault('AQ-DATA-003',{operation:'data.facts.verify',details:{objectHash:chunk.sha256,validation:'checksum'}});try{return await decode(bytes,entry.rawBytes);}catch(error){if(error instanceof AppFault)error.details={...error.details,objectHash:chunk.sha256};throw error;}
}
export async function speciesRecords(env,pkg,indices){
 const r=servingRegistry(env),birds=(await readMetadata(env.EBD_BUCKET,pkg.birds,'aviquiz-bird-index-v1')).birds,groups=new Map(),result=new Map();
 for(const index of indices){const id=birds[index];if(typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id))throw new AppFault('AQ-DATA-003');const key=id.slice(0,2);if(!groups.has(key))groups.set(key,[]);groups.get(key).push([index,id]);}
 const pending=[...groups];let next=0;
 await Promise.all(Array.from({length:Math.min(8,pending.length)},async()=>{while(next<pending.length){const [key,rows]=pending[next++],shard=await readMetadata(env.EBD_BUCKET,r.species[key],'aviquiz-species-shard-v1');for(const [index,id] of rows){const b=shard.records[id];if(!b||await digest(new TextEncoder().encode(JSON.stringify(b)))!==id)throw new AppFault('AQ-DATA-003');result.set(index,b);}}}));return result;
}
export const servingRelease=registry;

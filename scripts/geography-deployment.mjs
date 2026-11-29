// Operator-only, nonsecret selection plans. Never imported by browser or Worker.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileEbdBucket} from '../server/ebd-files.mjs';
import {readMetadata,speciesRecords} from '../worker/serving-reader.mjs';
import {validateServingManifest,servingObjects} from './serving-release.mjs';
export const GEOGRAPHY_ID=/^(?:[A-Z]{2}(?:-[A-Z0-9]{1,12}){0,2}|L[0-9]+)$/;
export const PLAN_SCHEMA='aviquiz-geography-deployment-v1';
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const sha=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const fields=(value,allowed)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).every(k=>allowed.includes(k));
export async function readDeploymentPlan(file){
 const directory=path.dirname(path.resolve(file)),value=JSON.parse(await fs.readFile(file,'utf8'));
 if(!fields(value,['schema','description','base','updates'])||value.schema!==PLAN_SCHEMA||!Array.isArray(value.updates)||!value.updates.length)throw Error('Invalid geography deployment plan');
 const resolve=value=>{if(typeof value!=='string'||!value)throw Error('Missing deployment input path');return path.resolve(directory,value);};
 let base;
 if(value.base){
  if(!fields(value.base,['registry','objects','revision'])||!sha(value.base.revision))throw Error('Pin the base serving revision');
  base={registry:resolve(value.base.registry),objects:resolve(value.base.objects),revision:value.base.revision};
 }
 const updates=value.updates.map(item=>{
  if(!fields(item,['geography','package','packageSha256'])||!GEOGRAPHY_ID.test(item.geography)||!sha(item.packageSha256))throw Error('Each update requires an exact geography ID, package path and package.json SHA-256');
  return {geography:item.geography,package:resolve(item.package),packageSha256:item.packageSha256};
 });
 if(new Set(updates.map(x=>x.geography)).size!==updates.length)throw Error('Duplicate update geography');
 return {schema:PLAN_SCHEMA,base,updates};
}
export async function pinPackage(update){
 if(digest(await fs.readFile(path.join(update.package,'package.json')))!==update.packageSha256)throw Error('Pinned package.json changed: '+update.geography);
}
export function mergePackages(base,updates){
 const packages=new Map(base.map(p=>[p.package.geography,p]));
 for(const update of updates)packages.set(update.package.geography,update);
 return [...packages.values()].sort((a,b)=>a.package.geography.localeCompare(b.package.geography));
}
export async function hydrateBase(base,objects){
 const registry=validateServingManifest(JSON.parse(await fs.readFile(base.registry,'utf8')));
 if(registry.revision!==base.revision)throw Error('Base serving revision changed');
 await fs.mkdir(objects,{recursive:true});
 // Metadata is required to rebuild shared navigation/species shards. Retained
 // facts may remain remote; the preload receipt must verify them before activation.
 // Copy and verify any locally available facts as well. No remote calls here.
 for(const ref of servingObjects(registry)){
  let bytes;try{bytes=await fs.readFile(path.join(base.objects,ref.sha256));}catch(e){if(e.code==='ENOENT'&&ref.encoding!=='gzip-json')continue;throw e;}
  if(bytes.length!==ref.bytes||digest(bytes)!==ref.sha256)throw Error('Base serving object failed verification');
  try{await fs.writeFile(path.join(objects,ref.sha256),bytes,{flag:'wx'});}catch(e){if(e.code!=='EEXIST')throw e;if(digest(await fs.readFile(path.join(objects,ref.sha256)))!==ref.sha256)throw Error('Corrupt destination object');}
 }
 const bucket=await fileEbdBucket(objects),records=[];
 for(const ref of Object.values(registry.navigation))records.push(...Object.values((await readMetadata(bucket,ref,'aviquiz-navigation-shard-v1')).records));
 const packages=[];
 for(const pkg of registry.packages){
  const count=(await readMetadata(bucket,pkg.birds,'aviquiz-bird-index-v1')).birds.length;
  const birds=await speciesRecords({SEASONAL_RELEASE:registry,EBD_BUCKET:bucket},pkg,Array.from({length:count},(_,i)=>i)),nodes=[],places={};
  for(const record of records)for(const route of record.routes)if(route.geography===pkg.package.geography){nodes.push(record.node);places[record.node.id]=route.entry;}
  packages.push({...pkg,catalog:{birds:Array.from({length:count},(_,i)=>birds.get(i))},nodes,index:{...pkg.index,places}});
 }
 return {registry,packages,navigation:records.map(r=>r.node)};
}

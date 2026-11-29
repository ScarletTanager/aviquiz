// Compile validated public package metadata and copy immutable data objects locally.
// This does not upload objects, rebuild the application, or deploy anything.
import fs from 'node:fs/promises';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readDeploymentPlan,pinPackage,hydrateBase,mergePackages} from './geography-deployment.mjs';
import {compileServingRelease} from './serving-release.mjs';
import seed from '../dist/geography-seed.json' with {type:'json'};
import nc from '../dist/nc-locations.json' with {type:'json'};
const args=process.argv.slice(2),packages=[];let objects,planFile,receipt,registry=path.resolve(import.meta.dirname,'../worker/seasonal-packages.json');
for(let i=0;i<args.length;i++){
 const flag=args[i],value=args[++i];if(!value)throw Error('Option value required');
 if(flag==='--manifest')planFile=path.resolve(value);else if(flag==='--receipt')receipt=path.resolve(value);else if(flag==='--package')packages.push(path.resolve(value));else if(flag==='--objects')objects=path.resolve(value);else if(flag==='--registry')registry=path.resolve(value);else throw Error('Unknown option: '+flag);
}
if((!packages.length&&!planFile)||!objects||planFile&&(packages.length||!receipt))throw Error('Use --manifest FILE --objects DIR --receipt FILE [--registry FILE], or an explicit complete --package list. Do not mix the modes.');
const plan=planFile?await readDeploymentPlan(planFile):null;
if(plan)for(const update of plan.updates){await pinPackage(update);packages.push(update.package);}
await fs.mkdir(path.dirname(registry),{recursive:true});
const lock=await fs.open(registry+'.lock','wx');
try{
if(receipt){try{await fs.access(receipt);throw Error('Receipt already exists');}catch(e){if(e.code!=='ENOENT')throw e;}}
if(plan&&!plan.base){try{await fs.access(registry);throw Error('An existing registry requires a pinned base release');}catch(e){if(e.code!=='ENOENT')throw e;}}
if(plan?.base){try{const current=JSON.parse(await fs.readFile(registry,'utf8'));if(current.revision!==plan.base.revision)throw Error('Destination registry differs from the pinned base');}catch(e){if(e.code!=='ENOENT')throw e;}}
const python=process.env.AVIQUIZ_PYTHON||'python3';
const read=async file=>JSON.parse(await fs.readFile(file,'utf8'));
const retained=plan?.base?await hydrateBase(plan.base,objects):{packages:[],navigation:[]};
const result={schema:1,packages:[]};
await fs.mkdir(objects,{recursive:true});
for(const folder of packages){
 const check=spawnSync(python,[path.join(import.meta.dirname,'process-ebd.py'),'validate',folder],{encoding:'utf8'});
 if(check.status!==0)throw Error('Package validation failed: '+check.stderr);
 const pkg=await read(path.join(folder,'package.json'));
 async function checked(name){const bytes=await fs.readFile(path.join(folder,name)),ref=pkg.files[name];if(!ref||bytes.length!==ref.bytes||createHash('sha256').update(bytes).digest('hex')!==ref.sha256)throw Error('Package metadata changed after validation');return JSON.parse(bytes);}
 const index=await checked('manifest.json'),catalog=await checked('species.json'),nodes=(await checked('places.json')).nodes;
 if(plan){const expected=plan.updates.find(u=>u.package===folder);if(!expected||expected.geography!==pkg.geography)throw Error('Update geography does not match package');await pinPackage(expected);}
 if(result.packages.some(p=>p.package.geography===pkg.geography))throw Error('Duplicate geography package');
 for(const chunk of index.chunks){
  const bytes=await fs.readFile(path.join(folder,chunk.key));if(bytes.length!==chunk.bytes||createHash('sha256').update(bytes).digest('hex')!==chunk.sha256)throw Error('Chunk changed after validation');
  const destination=path.join(objects,chunk.sha256);
  try{await fs.writeFile(destination,bytes,{flag:'wx'});}catch(error){if(error.code!=='EEXIST')throw error;const old=await fs.readFile(destination);if(createHash('sha256').update(old).digest('hex')!==chunk.sha256)throw Error('Corrupt existing object');}
 }
 result.packages.push({package:pkg,index,catalog,nodes});
}
const selected=result.packages.map(p=>p.package.geography);
result.packages=mergePackages(retained.packages,result.packages);
const navigation=new Map([...seed.nodes,...nc.nodes,...retained.navigation].map(n=>[n.id,n]));
for(const p of result.packages)if(selected.includes(p.package.geography))for(const n of p.nodes)navigation.set(n.id,{...navigation.get(n.id),...n});
const compiled=await compileServingRelease(result.packages,{objects,navigation:[...navigation.values()]});
const prepared={schema:'aviquiz-geography-preparation-receipt-v1',baseRevision:plan?.base?.revision||null,revision:compiled.revision,updated:selected.sort(),retained:retained.packages.map(p=>p.package.geography).filter(g=>!selected.includes(g)).sort(),packages:compiled.packages.map(p=>p.package),activated:false};
if(receipt)await fs.writeFile(receipt,JSON.stringify(prepared,null,2)+'\n',{flag:'wx',mode:0o600});
await fs.mkdir(path.dirname(registry),{recursive:true});const temporary=registry+'.'+process.pid+'.tmp';await fs.writeFile(temporary,JSON.stringify(compiled)+'\n');await fs.rename(temporary,registry);
console.log(JSON.stringify({registry,objects,geographies:result.packages.map(p=>p.package.geography),updated:prepared.updated,retained:prepared.retained,receipt}));
}finally{await lock.close();await fs.unlink(registry+'.lock');}

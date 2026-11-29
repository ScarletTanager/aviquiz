import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {gzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {readDeploymentPlan,hydrateBase} from './scripts/geography-deployment.mjs';
import {preloadServing} from './scripts/preload-serving.mjs';
import {servingObjects} from './scripts/serving-release.mjs';
import {fileEbdBucket} from './server/ebd-files.mjs';
import {seasonalApi} from './worker/seasonal-api.mjs';
const root=await fs.mkdtemp(path.join(os.tmpdir(),'aviquiz-deployment-')),python=process.env.AVIQUIZ_PYTHON||'python3';
const sha=b=>createHash('sha256').update(b).digest('hex');
async function pkg(id,version){
 const folder=path.join(root,id+'-'+version);await fs.mkdir(folder);
 const day=id==='GH'?'09-02':version===2?'09-03':'09-01';
 const raw=Buffer.from(JSON.stringify({e:[[day,'3']],b:{0:[[day,'3']]}})),bytes=gzipSync(raw);
 const bird={id:'fixturebird',name:'Fixture '+version,scientificName:'Avis fixture',family:'Furnariidae',taxonOrder:1,photos:[{id:'123',source:'https://macaulaylibrary.org/asset/123',url:'https://cdn.download.ams.birds.cornell.edu/api/v2/asset/123/1200',photographer:'Fixture',credit:'Fixture / Macaulay Library',observationDate:'2021-09-01'}]};
 await fs.writeFile(path.join(folder,'facts.bin'),bytes);
 const country=id.split('-')[0];
 for(const [name,value]of Object.entries({'species.json':{birds:[bird]},'places.json':{nodes:[{id,name:id,kind:id.includes('-')?'subnational1':'country',parent:id.includes('-')?country:(id==='GH'?'continent:Africa':'continent:Asia')}]},'manifest.json':{schema:'aviquiz-place-facts-v1',year_encoding:'hex-bitset-lsb-first',scope:id,release:'test',years:[2020,2021],chunks:[{key:'facts.bin',bytes:bytes.length,sha256:sha(bytes)}],places:{[id]:{chunk:0,offset:0,length:bytes.length,sha256:sha(bytes),rawBytes:raw.length}}}}))await fs.writeFile(path.join(folder,name),JSON.stringify(value));
 const code="import importlib.util,sys;from pathlib import Path;s=importlib.util.spec_from_file_location('packages',sys.argv[1]);p=importlib.util.module_from_spec(s);s.loader.exec_module(p);p.seal(Path(sys.argv[2]),dict(geography=sys.argv[3],release='test',years=[2020,2021],species_count=1,place_count=1))";
 const sealed=spawnSync(python,['-c',code,path.resolve('scripts/seasonal-package.py'),folder,id],{encoding:'utf8'});assert.equal(sealed.status,0,sealed.stderr);
 return {geography:id,package:path.basename(folder),packageSha256:sha(await fs.readFile(path.join(folder,'package.json')))};
}
const objects=path.join(root,'objects'),registry=path.join(root,'registry.json');
function prepare(manifest,receipt,extra=[]){return spawnSync(process.execPath,['scripts/prepare-seasonal.mjs','--manifest',manifest,'--objects',objects,'--registry',registry,'--receipt',receipt,...extra],{encoding:'utf8'});}
try{
 const initial=[await pkg('ID',1),await pkg('GH',1),await pkg('IN-KA',1)];
 const generated=spawnSync(process.execPath,['scripts/plan-geographies.mjs',...initial.flatMap(p=>['--package',path.join(root,p.package)]),'--output',path.join(root,'generated.json')],{encoding:'utf8'});assert.equal(generated.status,0,generated.stderr);assert.equal((await readDeploymentPlan(path.join(root,'generated.json'))).updates.length,3);
 const plan=path.join(root,'plan.json');await fs.writeFile(plan,JSON.stringify({schema:'aviquiz-geography-deployment-v1',updates:initial}));
 let result=prepare(plan,path.join(root,'initial-receipt.json'));assert.equal(result.status,0,result.stderr);
 const before=JSON.parse(await fs.readFile(registry,'utf8')),baseFile=path.join(root,'base.json');await fs.copyFile(registry,baseFile);
 const metadataOnly=path.join(root,'metadata-only');await fs.mkdir(metadataOnly);
 for(const ref of servingObjects(before).filter(r=>r.encoding==='gzip-json'))await fs.copyFile(path.join(objects,ref.sha256),path.join(metadataOnly,ref.sha256));
 const restored=path.join(root,'metadata-restored'),hydrated=await hydrateBase({registry:baseFile,objects:metadataOnly,revision:before.revision},restored);assert.equal(hydrated.packages.length,3);
 await assert.rejects(()=>fs.access(path.join(restored,before.packages.find(p=>p.package.geography==='GH').index.chunks[0].sha256)));
 const updates=[await pkg('ID',2),await pkg('IN-KL',1),await pkg('IN-TN',1)];
 const value={schema:'aviquiz-geography-deployment-v1',base:{registry:'base.json',objects:'objects',revision:before.revision},updates};
 await fs.writeFile(plan,JSON.stringify(value));
 result=prepare(plan,path.join(root,'update-receipt.json'));assert.equal(result.status,0,result.stderr);
 const after=JSON.parse(await fs.readFile(registry,'utf8')),receipt=JSON.parse(await fs.readFile(path.join(root,'update-receipt.json'),'utf8'));
 assert.deepEqual(after.packages.map(p=>p.package.geography),['GH','ID','IN-KA','IN-KL','IN-TN']);assert.deepEqual(receipt.retained,['GH','IN-KA']);
 for(const id of receipt.retained)assert.deepEqual(after.packages.find(p=>p.package.geography===id),before.packages.find(p=>p.package.geography===id));
 assert.notEqual(after.packages.find(p=>p.package.geography==='ID').package.revision,before.packages.find(p=>p.package.geography==='ID').package.revision);
 const bucket=await fileEbdBucket(objects);
 for(const id of after.packages.map(p=>p.package.geography)){
  const response=await seasonalApi(new Request('https://quiz.example/api/geography/quiz?'+new URLSearchParams({place:id,from:'2000-09-01',to:'2000-09-30'})),{SEASONAL_RELEASE:after,EBD_BUCKET:bucket});assert.equal(response.status,200,id);
 }
 const snapshot=await fs.readFile(registry,'utf8');
 const rejectPlan=async(change)=>{await fs.writeFile(plan,JSON.stringify(change));const r=prepare(plan,path.join(root,'failure-'+Math.random()+'.json'));assert.notEqual(r.status,0);assert.equal(await fs.readFile(registry,'utf8'),snapshot);};
 await rejectPlan({...value,base:{...value.base,revision:'0'.repeat(64)}});
 await rejectPlan({schema:value.schema,updates});
 await rejectPlan({...value,updates:[updates[0],updates[0]]});
 const activeBase={...value,base:{...value.base,registry:'registry.json',revision:after.revision}};
 await rejectPlan({...activeBase,updates:[{...updates[0],packageSha256:'0'.repeat(64)}]});
 await rejectPlan({...activeBase,updates:[{...updates[0],geography:'KE'}]});
 await fs.writeFile(plan,JSON.stringify(activeBase));await fs.writeFile(registry+'.lock','busy');result=prepare(plan,path.join(root,'locked.json'));assert.notEqual(result.status,0);await fs.unlink(registry+'.lock');assert.equal(await fs.readFile(registry,'utf8'),snapshot);
 // Scope limits uploads, not release integrity verification. Global metadata is
 // shared and may change; untouched facts must already exist and remain intact.
 const remote=new Map(),puts=[];for(const ref of servingObjects(before))remote.set(ref.sha256,await fs.readFile(path.join(objects,ref.sha256)));
 const fake={async head(k){return remote.has(k)?{size:remote.get(k).length}:null;},async get(k){return remote.has(k)?{arrayBuffer:async()=>remote.get(k)}:null;},async put(k,b){puts.push(k);remote.set(k,b);}};
 const uploaded=await preloadServing({registry:after,objects,bucket:fake,geographies:['ID','IN-KL','IN-TN']});assert.equal(uploaded.verified.length,servingObjects(after).length);
 for(const p of after.packages.filter(p=>receipt.retained.includes(p.package.geography)))for(const ref of p.index.chunks)assert.ok(!puts.includes(ref.sha256));
 await assert.rejects(()=>preloadServing({registry:after,objects,bucket:fake,geographies:['XX']}));
 const retained=after.packages.find(p=>p.package.geography==='GH').index.chunks[0];remote.delete(retained.sha256);puts.length=0;
 await assert.rejects(()=>preloadServing({registry:after,objects,bucket:fake,geographies:['ID']}),/missing remotely/);assert.equal(puts.length,0);
 await fs.writeFile(plan,JSON.stringify({...activeBase,updates:[{...updates[0],unexpected:'denied'}]}));await assert.rejects(()=>readDeploymentPlan(plan));
 console.log('Passed geography deployment: Indonesia replacement, retained African country and Indian state, additional Indian states, portable quizzes, pinned inputs, stale-base/duplicate/mismatch/lock rejection, selective uploads and complete-release verification.');
}finally{await fs.rm(root,{recursive:true,force:true});}

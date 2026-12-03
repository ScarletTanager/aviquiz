import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {archivePackage,validateAttestation} from './scripts/archive-ebd-package.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex'),root=await fs.mkdtemp(path.join(os.tmpdir(),'aviquiz-package-archive-'));
try{
 const bytes=Buffer.from('test facts'),ref={bytes:bytes.length,sha256:hash(bytes)};
 await fs.writeFile(path.join(root,'facts.bin'),bytes);await fs.writeFile(path.join(root,'package.json'),JSON.stringify({schema:'aviquiz-seasonal-package-v1',geography:'US-AK',revision:'test',files:{'facts.bin':ref}}));
 const raw=await fs.readFile(path.join(root,'package.json'));
 const attestation={schema:'aviquiz-package-validation-v1',packageSha256:hash(raw),validation:{valid:true,geography:'US-AK',revision:'test'}};
 assert.equal(validateAttestation(attestation,raw).valid,true);
 for(const invalid of [{...attestation,packageSha256:'bad'},{...attestation,validation:{...attestation.validation,geography:'BR'}},{...attestation,validation:{...attestation.validation,revision:'wrong'}},{...attestation,validation:{...attestation.validation,valid:false}}])assert.throws(()=>validateAttestation(invalid,raw),/does not match/);
 const objects=new Map(),puts=[];let corrupt=false,fail=false,validations=0;
 const bucket={head:async key=>objects.has(key)?{size:objects.get(key).length}:null,put:async(key,b)=>{puts.push(key);objects.set(key,b);},get:async key=>{if(fail)throw Error('Network interrupted');return {arrayBuffer:async()=>corrupt?Buffer.alloc(objects.get(key).length):objects.get(key)};}};
 const run=()=>archivePackage({directory:root,bucket,validate:async()=>{validations++;}});
 const r=await run();assert.equal(r.verification,'download-sha256');assert.equal(r.activated,false);assert.equal(r.network,'vpc-private');assert.equal(Object.keys(r.files).length,2);assert.equal(validations,1);assert.equal(puts.length,2);
 await run();assert.equal(puts.length,2,'Do not overwrite existing objects');
 corrupt=true;await assert.rejects(run(),/checksum/);corrupt=false;
 fail=true;await assert.rejects(run(),/interrupted/);fail=false;
 objects.set(ref.sha256,Buffer.from('bad size'));await assert.rejects(run(),/wrong size/);objects.set(ref.sha256,bytes);
 await fs.writeFile(path.join(root,'facts.bin'),'broken');await assert.rejects(run(),/input|checksum/);
 console.log('Passed package archive read-back verification, reuse, remote/local corruption and network failure safety.');
}finally{await fs.rm(root,{recursive:true,force:true});}

// Complete-release verification with optional geography-scoped uploads. No credentials.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {servingObjects,validateServingManifest} from './serving-release.mjs';
export async function preloadServing({registry,objects,bucket,geographies=[],legacy=[],legacyDirectory,onProgress=()=>{}}){
 validateServingManifest(registry);
 const known=new Set(registry.packages.map(p=>p.package.geography));
 if(new Set(geographies).size!==geographies.length||geographies.some(g=>!known.has(g)))throw Error('Unknown or duplicate upload geography');
 const selected=new Set(geographies.length?geographies:known),common=servingObjects(registry),refs=new Map(common.map(r=>[r.sha256,r]));
 for(const ref of legacy){if(refs.has(ref.sha256)&&refs.get(ref.sha256).bytes!==ref.bytes)throw Error('Conflicting compatibility object');refs.set(ref.sha256,ref);}
 const allowed=new Set([...Object.values(registry.navigation),...Object.values(registry.species),...registry.packages.map(p=>p.birds),...registry.packages.filter(p=>selected.has(p.package.geography)).flatMap(p=>p.index.chunks)].map(r=>r.sha256));
 const source=new Map(common.map(r=>[r.sha256,path.join(objects,r.sha256)]));
 if(legacyDirectory)for(const ref of legacy){allowed.add(ref.sha256);if(!source.has(ref.sha256))source.set(ref.sha256,path.join(legacyDirectory,ref.key));}
 const hash=b=>createHash('sha256').update(b).digest('hex');
 async function bytesFor(ref){const b=await fs.readFile(source.get(ref.sha256));if(b.length!==ref.bytes||hash(b)!==ref.sha256)throw Error('Local serving object failed verification');return b;}
 // Fail before any writes if a selected input is incomplete or an unselected
 // object is absent remotely. Existing hashes are never overwritten.
 for(const ref of refs.values())if(allowed.has(ref.sha256))await bytesFor(ref);
 const present=new Set();
 for(const ref of refs.values()){
  const prior=await bucket.head(ref.sha256);
  if(prior){if(prior.size!==ref.bytes)throw Error('Existing immutable object size mismatch');present.add(ref.sha256);}
  else if(!allowed.has(ref.sha256))throw Error('Unselected or compatibility object is missing remotely; explicitly include its source before retrying');
 }
 const verified=[];let uploaded=0;
 for(const ref of refs.values()){
  if(!present.has(ref.sha256)){await bucket.put(ref.sha256,await bytesFor(ref));uploaded++;}
  const remote=await bucket.get(ref.sha256);if(!remote)throw Error('Remote serving object is missing');
  const bytes=Buffer.from(await remote.arrayBuffer());if(bytes.length!==ref.bytes||hash(bytes)!==ref.sha256)throw Error('Remote serving object failed verification');
  verified.push(ref.sha256);onProgress({verified:verified.length,total:refs.size,uploaded});
 }
 return {schema:'aviquiz-upload-receipt-v1',revision:registry.revision,verified,uploaded,geographies:[...selected].sort(),verifiedAt:new Date().toISOString()};
}

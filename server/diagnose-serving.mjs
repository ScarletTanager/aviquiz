// Read-only operator probe. Uses the same protected storage environment as the app.
// Never prints credentials, response bodies, catalog records or raw exceptions.
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {servingRelease} from '../dist/server/index.js';
import {AppFault,fault,reportFailure,requestContext} from '../shared/diagnostics.mjs';
export async function verifyServingObject(registry,bucket,hash){
 const refs=[...Object.values(registry.navigation),...Object.values(registry.species),...registry.packages.map(p=>p.birds),...registry.packages.flatMap(p=>p.index.chunks)];
 const ref=refs.find(r=>r.sha256===hash);if(!/^[a-f0-9]{64}$/.test(hash)||!ref)throw new AppFault('AQ-DATA-003',{operation:'probe.reference'});
 if(!Number.isSafeInteger(ref.bytes)||ref.bytes<1||ref.bytes>32*1024*1024||ref.encoding&&(!Number.isSafeInteger(ref.rawBytes)||ref.rawBytes<1||ref.rawBytes>4*1024*1024))throw new AppFault('AQ-DATA-003',{operation:'probe.descriptor'});
 const object=await bucket.get(hash);if(!object)throw new AppFault('AQ-DATA-002',{operation:'probe.read',details:{objectHash:hash}});
 const bytes=Buffer.from(await object.arrayBuffer());
 if(bytes.length!==ref.bytes||createHash('sha256').update(bytes).digest('hex')!==hash)throw new AppFault('AQ-DATA-003',{operation:'probe.verify',details:{objectHash:hash,validation:'checksum'}});
 if(ref.encoding){try{const raw=gunzipSync(bytes,{maxOutputLength:ref.rawBytes});if(raw.length!==ref.rawBytes)throw Error();const value=JSON.parse(raw);if(!['aviquiz-navigation-shard-v1','aviquiz-species-shard-v1','aviquiz-bird-index-v1'].includes(value.schema))throw Error();}catch(cause){throw new AppFault('AQ-DATA-003',{cause,operation:'probe.decode',details:{objectHash:hash}});}}
 return {ok:true,message:'Serving object exists and matches the deployed manifest.',objectHash:hash,bytes:bytes.length,servingRevision:registry.revision};
}
if(import.meta.main){
 let bucket;const context=requestContext();
 try{
  const args=process.argv.slice(2);if(args.length!==2||args[0]!=='--hash'||!/^[a-f0-9]{64}$/.test(args[1]))throw new AppFault('AQ-DATA-003',{operation:'probe.arguments'});
  if(process.env.EBD_STORAGE==='spaces'){const {spacesEbdBucket}=await import('./ebd-spaces.mjs');bucket=await spacesEbdBucket(process.env);}
  else if(!process.env.EBD_STORAGE||process.env.EBD_STORAGE==='files'){const {fileEbdBucket}=await import('./ebd-files.mjs');bucket=await fileEbdBucket(process.env.EBD_DATA_DIR||fileURLToPath(new URL('../ebd/',import.meta.url)));}
  else throw new AppFault('AQ-DATA-001',{operation:'probe.configuration'});
  console.log(JSON.stringify(await verifyServingObject(servingRelease,bucket,args[1])));
 }catch(error){reportFailure(fault(error,'AQ-STORE-003'),context,{operation:'probe.storage'});process.exitCode=1;}
 finally{bucket?.close?.();}
}

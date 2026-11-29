// Preload and verify exact immutable objects. Never activates code or data pointers.
import fs from 'node:fs/promises';
import legacy from '../worker/nc-index.json' with {type:'json'};
import {spacesEbdBucket} from '../server/ebd-spaces.mjs';
import {preloadServing} from './preload-serving.mjs';
const args=process.argv.slice(2),options={},geographies=[];
for(let i=0;i<args.length;i+=2){
 const flag=args[i],value=args[i+1];
 if(flag==='--geography'&&value){geographies.push(value);continue;}
 if(!['--registry','--objects','--receipt','--legacy-dir'].includes(flag)||!value||options[flag])throw Error('Usage: node scripts/upload-seasonal.mjs --registry FILE --objects DIR --receipt FILE [--geography ID ...] [--legacy-dir DIR]');options[flag]=value;
}
let bucket,phase='local-verification';
try{
 for(const flag of ['--registry','--objects','--receipt'])if(!options[flag])throw Error('Required argument missing');
 try{await fs.access(options['--receipt']);throw Error('Receipt already exists');}catch(error){if(error.code!=='ENOENT')throw error;}
 const registry=JSON.parse(await fs.readFile(options['--registry'],'utf8'));
 phase='spaces-preload';bucket=await spacesEbdBucket(process.env,{writable:true});
 const receipt=await preloadServing({registry,objects:options['--objects'],bucket,geographies,legacy:legacy.chunks,legacyDirectory:options['--legacy-dir'],onProgress:p=>{if(p.verified%50===0)console.log(JSON.stringify(p));}});
 receipt.bucket=process.env.SPACES_BUCKET||'aviquiz-data';
 await fs.writeFile(options['--receipt'],JSON.stringify(receipt,null,2)+'\n',{flag:'wx',mode:0o600});console.log(JSON.stringify({verified:receipt.verified.length,uploaded:receipt.uploaded,revision:registry.revision,geographies:receipt.geographies,activated:false}));
}catch(error){console.error(JSON.stringify({event:'serving_upload_failed',phase,providerStatus:error.providerStatus||null,providerCode:error.providerCode||null,activated:false}));console.error('Serving upload failed; credentials and raw provider errors withheld. No activation performed.');process.exitCode=1;}finally{bucket?.close();}

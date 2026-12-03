// Retain a portable processed package in Spaces without publishing a serving release.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {spacesEbdBucket} from '../server/ebd-spaces.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
export function validateAttestation(attestation,raw){
 const m=JSON.parse(raw);
 if(attestation.schema!=='aviquiz-package-validation-v1'||attestation.packageSha256!==sha(raw)||attestation.validation?.valid!==true||attestation.validation.geography!==m.geography||attestation.validation.revision!==m.revision)throw Error('Local validation attestation does not match package');
 return attestation.validation;
}
export async function archivePackage({directory,bucket,bucketName='aviquiz-data',validate,onProgress=()=>{}}){
 if(bucketName!=='aviquiz-data')throw Error('Processed packages must use aviquiz-data');
 await validate(directory);
 const raw=await fs.readFile(path.join(directory,'package.json')),manifest=JSON.parse(raw);
 if(manifest.schema!=='aviquiz-seasonal-package-v1'||!manifest.files)throw Error('Invalid package manifest');
 const files={...manifest.files,'package.json':{bytes:raw.length,sha256:sha(raw)}};
 async function local(name,ref){
  if(!/^[a-zA-Z0-9_.-]+$/.test(name)||name==='.'||name==='..'||!Number.isSafeInteger(ref.bytes)||ref.bytes<1||ref.bytes>32*1024*1024||!/^[a-f0-9]{64}$/.test(ref.sha256))throw Error('Invalid package reference');
  const file=path.join(directory,name),stat=await fs.lstat(file);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size!==ref.bytes)throw Error('Unsafe or changed package input');
  const b=await fs.readFile(file);if(b.length!==ref.bytes||sha(b)!==ref.sha256)throw Error('Local checksum mismatch');return b;
 }
 // Check every input before writing any remote object. The package manifest is
 // written last and serves as the immutable reconstruction descriptor.
 for(const [name,ref] of Object.entries(files))await local(name,ref);
 let uploaded=0,verified=0;
 for(const [name,ref] of Object.entries(files)){
  const prior=await bucket.head(ref.sha256);
  if(prior&&prior.size!==ref.bytes)throw Error('Existing immutable object has wrong size');
  if(!prior){await bucket.put(ref.sha256,await local(name,ref));uploaded++;}
  const response=await bucket.get(ref.sha256);if(!response)throw Error('Remote object missing after upload');
  const b=Buffer.from(await response.arrayBuffer());if(b.length!==ref.bytes||sha(b)!==ref.sha256)throw Error('Remote download checksum mismatch');
  verified++;onProgress({geography:manifest.geography,verified,total:Object.keys(files).length,uploaded});
 }
 if(sha(await fs.readFile(path.join(directory,'package.json')))!==files['package.json'].sha256)throw Error('Package manifest changed during upload');
 return {schema:'aviquiz-ebd-package-archive-v1',geography:manifest.geography,revision:manifest.revision,bucket:bucketName,files,verification:'download-sha256',network:'vpc-private',verifiedAt:new Date().toISOString(),uploaded,activated:false};
}
async function main(){
 const options={};const args=process.argv.slice(2);
 for(let i=0;i<args.length;i+=2){if(!['--package','--receipt','--validation'].includes(args[i])||!args[i+1]||options[args[i]])throw Error('Expected --package DIR --receipt NEW_FILE');options[args[i]]=args[i+1];}
 if(!options['--package']||!options['--receipt']||process.env.SPACES_REQUIRE_PRIVATE==='false')throw Error('Package, new receipt and VPC-private Spaces required');
 try{await fs.access(options['--receipt']);throw Error('Receipt already exists');}catch(e){if(e.code!=='ENOENT')throw e;}
 const validate=async directory=>{
  if(options['--validation']){
   return validateAttestation(JSON.parse(await fs.readFile(options['--validation'],'utf8')),await fs.readFile(path.join(directory,'package.json')));
  }
  const code="import importlib.util,sys,json;s=importlib.util.spec_from_file_location('p',sys.argv[1]);p=importlib.util.module_from_spec(s);s.loader.exec_module(p);print(json.dumps(p.validate(sys.argv[2])))";
  const r=spawnSync(process.env.AVIQUIZ_PYTHON||'python3',['-B','-c',code,path.join(import.meta.dirname,'seasonal-package.py'),directory],{encoding:'utf8',maxBuffer:1024*1024});
  if(r.status!==0)throw Error('Full package validation failed');return JSON.parse(r.stdout);
 };
 let bucket;
 try{
  bucket=await spacesEbdBucket(process.env,{writable:true});
  const receipt=await archivePackage({directory:path.resolve(options['--package']),bucket,bucketName:process.env.SPACES_BUCKET||'aviquiz-data',validate,onProgress:p=>console.log(JSON.stringify(p))});
  await fs.writeFile(options['--receipt'],JSON.stringify(receipt,null,2)+'\n',{flag:'wx',mode:0o600});
  console.log(JSON.stringify({geography:receipt.geography,revision:receipt.revision,verified:Object.keys(receipt.files).length,receipt:options['--receipt'],activated:false}));
 }finally{bucket?.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href)main().catch(error=>{console.error(JSON.stringify({event:'package_archive_failed',providerStatus:error.providerStatus||null,providerCode:error.providerCode||null,activated:false}));process.exitCode=1;});

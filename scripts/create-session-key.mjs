import fs from 'node:fs/promises';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {loadSessionConfig} from '../server/session-config.mjs';
export async function createSessionKey(output,{previous}={}){
 if(!path.isAbsolute(output))throw Error('Use an absolute output path outside the repository.');
 const parent=await fs.realpath(path.dirname(output)),root=await fs.realpath(path.resolve(import.meta.dirname,'..'));
 const target=path.join(parent,path.basename(output));
 if(target===root||target.startsWith(root+path.sep))throw Error('Session keys must be stored outside the repository.');
 let ring={keys:{}};
 if(previous){const config=await loadSessionConfig({AUTH_SESSION_ENABLED:'true',AUTH_SESSION_KEYS_FILE:previous});ring=JSON.parse(config.AUTH_SESSION_KEYS);}
 if(Object.keys(ring.keys).length>=16)throw Error('Key ring is full. Retire expired keys before adding one.');
 const id='k'+randomBytes(8).toString('hex');ring.active=id;ring.keys[id]=randomBytes(32).toString('base64url');
 await fs.writeFile(target,JSON.stringify(ring)+'\n',{mode:0o600,flag:'wx'});
 return target;
}
if(import.meta.main){
 try{const args=process.argv.slice(2);if(![2,4].includes(args.length)||args[0]!=='--output'||args.length===4&&args[2]!=='--previous')throw Error('Usage: node scripts/create-session-key.mjs --output /protected/new.json [--previous /protected/old.json]');await createSessionKey(args[1],{previous:args[3]});console.log('Protected session key file created. No key material was displayed.');}
 catch(error){console.error(error.code==='EEXIST'?'Output already exists; it was not overwritten.':error.message);process.exitCode=1;}
}

import fs from 'node:fs/promises';
// Runtime-only loading. Never include this result in a public configuration or log.
export async function loadSessionConfig(config){
 if(config.AUTH_SESSION_ENABLED!=='true')return config;
 if(config.AUTH_ENABLED==='false')throw Error('Server sessions require sign-in to be enabled.');
 if(config.AUTH_SESSION_KEYS_FILE&&config.AUTH_SESSION_KEYS)throw Error('Configure a session key file or a runtime secret, not both.');
 let text=config.AUTH_SESSION_KEYS;
 if(config.AUTH_SESSION_KEYS_FILE){
  const handle=await fs.open(config.AUTH_SESSION_KEYS_FILE,'r');
  try{const stat=await handle.stat();if(!stat.isFile()||(stat.mode&0o007)||stat.size>16000)throw Error('Session key file must be protected from other users.');text=await handle.readFile('utf8');}finally{await handle.close();}
 }
 try{
  const ring=JSON.parse(text);
  if(!ring||typeof ring.active!=='string'||!ring.keys||Object.keys(ring.keys).length<1||Object.keys(ring.keys).length>16||!Object.hasOwn(ring.keys,ring.active))throw Error();
  for(const [id,key] of Object.entries(ring.keys))if(!/^[A-Za-z0-9_-]{1,48}$/.test(id)||typeof key!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(key)||Buffer.from(key,'base64url').length!==32)throw Error();
 }catch{throw Error('Valid session encryption keys are required.');}
 return {...config,AUTH_SESSION_KEYS:text};
}

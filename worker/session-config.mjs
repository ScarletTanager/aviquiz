import {authConfig} from '../dist/auth-config.mjs';
import {base64url} from 'jose';
export const SESSION_COOKIE='__Host-aviquiz-session';
export const LOGIN_COOKIE='__Host-aviquiz-login';
export const sessionsEnabled=env=>env.AUTH_SESSION_ENABLED==='true';
export function sessionSettings(env){
 const origin=new URL(env.PUBLIC_ORIGIN||new URL(authConfig.redirect_uri).origin);
 const issuer=new URL(env.AUTH_ISSUER||authConfig.authority),domain=new URL(env.AUTH_DOMAIN||authConfig.cognitoDomain);
 for(const url of [origin,issuer,domain])if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)throw Error('Invalid session endpoint configuration');
 if(origin.pathname!=='/'||domain.pathname!=='/')throw Error('Session origins must not have paths');
 const days=Number(env.AUTH_SESSION_DAYS||365),clientId=env.AUTH_CLIENT_ID||authConfig.client_id;
 if(!Number.isInteger(days)||days<1||days>3650||typeof clientId!=='string'||!clientId)throw Error('Invalid session lifetime or client');
 return {origin:origin.origin,issuer:issuer.href.replace(/\/$/,''),domain:domain.origin,clientId,days,callback:origin.origin+'/auth/callback'};
}
export function parseSessionKeys(text){
 if(typeof text!=='string'||text.length>16000)throw Error('Session encryption keys are unavailable');
 const ring=JSON.parse(text);
 if(!ring||!ring.keys||typeof ring.active!=='string'||Object.keys(ring.keys).length<1||Object.keys(ring.keys).length>16)throw Error('Invalid session encryption key ring');
 for(const [id,value]of Object.entries(ring.keys))if(!/^[A-Za-z0-9_-]{1,48}$/.test(id)||typeof value!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(value)||base64url.decode(value).length!==32)throw Error('Invalid session encryption key');
 if(!Object.hasOwn(ring.keys,ring.active))throw Error('Active session key is missing');return ring;
}
export const randomId=()=>base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
export const hashId=async value=>base64url.encode(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))));
export function cookieValue(request,name){
 const values=(request.headers.get('cookie')||'').split(';').map(v=>v.trim()).filter(v=>v.startsWith(name+'=')).map(v=>v.slice(name.length+1));
 return values.length===1&&/^[A-Za-z0-9_-]{43}$/.test(values[0])?values[0]:null;
}
export const cookie=(name,value,seconds)=>`${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${Math.max(0,Math.floor(seconds))}`;
export async function seal(env,value,aad){
 const ring=parseSessionKeys(env.AUTH_SESSION_KEYS),iv=crypto.getRandomValues(new Uint8Array(12));
 const key=await crypto.subtle.importKey('raw',base64url.decode(ring.keys[ring.active]),'AES-GCM',false,['encrypt']);
 const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:new TextEncoder().encode(aad)},key,new TextEncoder().encode(JSON.stringify(value)));
 return JSON.stringify({key:ring.active,iv:base64url.encode(iv),data:base64url.encode(new Uint8Array(data))});
}
export async function unseal(env,text,aad){
 const ring=parseSessionKeys(env.AUTH_SESSION_KEYS);if(typeof text!=='string'||text.length>100000)throw Error('Invalid encrypted session');
 const value=JSON.parse(text);if(!Object.hasOwn(ring.keys,value.key))throw Error('Session encryption key is unavailable');
 const iv=base64url.decode(value.iv);if(iv.length!==12)throw Error('Invalid session nonce');
 const key=await crypto.subtle.importKey('raw',base64url.decode(ring.keys[value.key]),'AES-GCM',false,['decrypt']);
 const data=await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData:new TextEncoder().encode(aad)},key,base64url.decode(value.data));
 return JSON.parse(new TextDecoder().decode(data));
}
export function publicServerAuthConfig(env){
 const settings=sessionSettings(env);
 return {enabled:env.AUTH_ENABLED!=='false'&&authConfig.enabled,sessionMode:'server',authority:settings.issuer,client_id:settings.clientId,cognitoDomain:settings.domain,redirect_uri:settings.callback,post_logout_redirect_uri:settings.origin+'/'};
}

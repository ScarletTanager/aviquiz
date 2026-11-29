import {sessionSettings} from './session-config.mjs';
export class SessionUnavailable extends Error{}
export class RefreshRejected extends Error{}
export async function providerRequest(env,path,parameters){
 if(!['/oauth2/token','/oauth2/revoke'].includes(path))throw new SessionUnavailable('Invalid provider endpoint');
 const {domain}=sessionSettings(env);
 let response;
 try{response=await (env.AUTH_FETCH||fetch)(domain+path,{method:'POST',redirect:'manual',signal:AbortSignal.timeout(8000),headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams(parameters).toString()});}
 catch{throw new SessionUnavailable('Authentication provider is temporarily unavailable');}
 if(path==='/oauth2/revoke'){
  if(!response.ok)throw new SessionUnavailable('Token revocation is pending');return {};
 }
 let body;
 try{
  const reader=response.body.getReader();let size=0;const parts=[];
  for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>128000){await reader.cancel();throw Error();}parts.push(value);}
  const bytes=new Uint8Array(size);let offset=0;for(const part of parts){bytes.set(part,offset);offset+=part.length;}body=JSON.parse(new TextDecoder().decode(bytes));
 }catch{throw new SessionUnavailable('Invalid authentication provider response');}
 if(!response.ok){if(body?.error==='invalid_grant')throw new RefreshRejected('Authentication must be renewed');throw new SessionUnavailable('Authentication provider rejected the request');}
 if(!body||typeof body.id_token!=='string'||body.id_token.length>30000||typeof body.access_token!=='string'||body.access_token.length>30000||!Number.isFinite(body.expires_in)||body.expires_in<1||body.expires_in>86400)throw new SessionUnavailable('Invalid authentication token response');
 if(body.refresh_token!==undefined&&(typeof body.refresh_token!=='string'||body.refresh_token.length<1||body.refresh_token.length>30000))throw new SessionUnavailable('Invalid refresh response');
 return body;
}
export const revokeRefresh=(env,refreshToken)=>providerRequest(env,'/oauth2/revoke',{client_id:sessionSettings(env).clientId,token:refreshToken});

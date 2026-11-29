import {t} from '../dist/i18n.mjs';
import {createLocalJWKSet,jwtVerify} from 'jose';
import {authConfig} from '../dist/auth-config.mjs';
import {sessionsEnabled} from './session-config.mjs';
import {sessionForRequest} from './session-store.mjs';
// Trusted, deployment-owned issuer and audience. Never derive a key URL from a token.
export function identityVerifier({issuer,clientId,keySet}) {
  return async request => {
    const header=request.headers.get('authorization');
    if(!header)return null;
    if(!/^Bearer [^\s]+$/.test(header)||header.length>20000)throw Error(t("worker-cognito:invalid_authentication_00fc0ae6"));
    const {payload}=await jwtVerify(header.slice(7),keySet,{
      issuer,audience:clientId,algorithms:['RS256'],requiredClaims:['sub','exp','iat'],clockTolerance:5
    });
    if(payload.token_use!=='id'||typeof payload.sub!=='string'||!payload.sub)throw Error(t("worker-cognito:invalid_authentication_00fc0ae6"));
    return {issuer:payload.iss,subject:payload.sub,email:payload.email,emailVerified:payload.email_verified===true};
  };
}
const publicKeys=new Map();
export function idTokenValidatorForEnvironment(env={}){
  const issuer=env.AUTH_ISSUER||authConfig.authority,clientId=env.AUTH_CLIENT_ID||authConfig.client_id;
  const url=new URL(issuer);
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)throw Error(t("worker-cognito:invalid_configured_identity_issuer_285484a0"));
  return async token=>{
    if(typeof token!=='string'||token.length>20000)throw Error(t('worker-cognito:invalid_authentication_00fc0ae6'));
    let cached=publicKeys.get(issuer);
    const load=async()=>{
      const response=await (env.AUTH_FETCH||fetch)(issuer+'/.well-known/jwks.json',{redirect:'manual',signal:AbortSignal.timeout(5000)});
      if(!response.ok)throw Error('Public identity keys are unavailable');
      const reader=response.body.getReader(),parts=[];let size=0;
      for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>128000){await reader.cancel();throw Error('Public identity key response too large');}parts.push(value);}
      const bytes=new Uint8Array(size);let offset=0;for(const part of parts){bytes.set(part,offset);offset+=part.length;}
      const value=JSON.parse(new TextDecoder().decode(bytes));if(!Array.isArray(value.keys)||value.keys.length>32)throw Error('Invalid public identity keys');
      cached={value,fetchedAt:Date.now()};if(publicKeys.size>=8)publicKeys.delete(publicKeys.keys().next().value);publicKeys.set(issuer,cached);
    };
    if(!cached||Date.now()-cached.fetchedAt>600000)await load();
    const verify=()=>jwtVerify(token,createLocalJWKSet(cached.value),{issuer,audience:clientId,algorithms:['RS256'],requiredClaims:['sub','exp','iat'],clockTolerance:5});
    let result;try{result=await verify();}catch(error){if(error.code!=='ERR_JWKS_NO_MATCHING_KEY'||Date.now()-cached.fetchedAt<30000)throw error;await load();result=await verify();}
    if(result.payload.token_use!=='id'||typeof result.payload.sub!=='string'||!result.payload.sub)throw Error(t('worker-cognito:invalid_authentication_00fc0ae6'));
    return result.payload;
  };
}
export function verifierForEnvironment(env={}){
  const validateId=idTokenValidatorForEnvironment(env);
  if(sessionsEnabled(env))return async request=>(await sessionForRequest(request,env,{validateId}))?.payload.identity||null;
  return async request=>{
    const header=request.headers.get('authorization');if(!header)return null;
    if(!/^Bearer [^\s]+$/.test(header))throw Error(t('worker-cognito:invalid_authentication_00fc0ae6'));
    const payload=await validateId(header.slice(7));return {issuer:payload.iss,subject:payload.sub,email:payload.email,emailVerified:payload.email_verified===true};
  };
}
export const verifyCognito=verifierForEnvironment();

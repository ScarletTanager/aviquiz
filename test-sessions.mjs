import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createSqliteDatabase} from './server/database/sqlite.mjs';
import {createSession,sessionForRequest,terminateSession,maintainSessions} from './worker/session-store.mjs';
import {sessionApi} from './worker/session-api.mjs';
import {SESSION_COOKIE,LOGIN_COOKIE,hashId,randomId,seal,unseal} from './worker/session-config.mjs';
import worker from './dist/server/index.js';
import {generateKeyPair,exportJWK,SignJWT} from 'jose';
import {idTokenValidatorForEnvironment,verifierForEnvironment} from './worker/cognito.mjs';
import {loadSessionConfig} from './server/session-config.mjs';
import {createSessionKey} from './scripts/create-session-key.mjs';
export async function runSessionTests(db){
 await db.prepare('DELETE FROM auth_login_transactions').run();await db.prepare('DELETE FROM auth_sessions').run();
 let now=Date.now(),calls=[],failure=false,revokeFailure=false,claims,gate;
 const env={DB:db,DB_DRIVER:db.dialect,AUTH_ENABLED:'true',AUTH_SESSION_ENABLED:'true',PUBLIC_ORIGIN:'https://quiz.example',AUTH_ISSUER:'https://issuer.example/pool',AUTH_DOMAIN:'https://login.example',AUTH_CLIENT_ID:'public-client',AUTH_SESSION_KEYS:JSON.stringify({active:'test',keys:{test:randomId()}})};
 const tokens=()=>({id_token:'test-id',access_token:'test-access',refresh_token:randomId(),expires_in:3600});
 const newClaims=()=>({iss:env.AUTH_ISSUER,sub:'person',email:'person@example.org',email_verified:true,iat:Math.floor(now/1000),exp:Math.floor(now/1000)+3600});
 env.AUTH_FETCH=async(url,options)=>{calls.push({url,body:new URLSearchParams(options.body)});if(gate)await gate;if(url.endsWith('/revoke'))return new Response('',{status:revokeFailure?503:200});if(failure)return Response.json({error:failure},{status:failure==='invalid_grant'?400:503});claims=newClaims();return Response.json(tokens());};
 const opts={now:()=>now,validateId:async()=>claims};
 const request=(id,pathname='/api/session',method='GET',extra={})=>new Request(env.PUBLIC_ORIGIN+pathname,{method,headers:{...(id?{cookie:SESSION_COOKIE+'='+id}:{}),...(method==='POST'?{origin:env.PUBLIC_ORIGIN,'content-type':'application/json'}:{}),...extra}});
 const fresh=()=>createSession(env,tokens(),newClaims(),opts);
 const record=id=>db.prepare('SELECT * FROM auth_sessions WHERE id_hash=?').bind(id).first();
 let session=await fresh(),row=await record(session.idHash);
 assert.ok(!row.payload.includes(session.payload.refreshToken));assert.ok(!row.payload.includes('person@example.org'));
 assert.equal((await sessionForRequest(request(session.id),env,opts)).payload.identity.subject,'person');assert.equal(calls.length,0);
 await assert.rejects(()=>unseal(env,row.payload,'different-origin'));
 const encrypted=JSON.parse(row.payload);encrypted.data=(encrypted.data[0]==='A'?'B':'A')+encrypted.data.slice(1);await assert.rejects(()=>unseal(env,JSON.stringify(encrypted),env.PUBLIC_ORIGIN+'|session|'+session.idHash));
 const absolute=session.payload.absoluteExpires;now+=3600000;
 const renewed=await sessionForRequest(request(session.id),env,opts);assert.equal(calls.length,1);assert.equal(calls[0].body.get('grant_type'),'refresh_token');assert.equal(calls[0].body.get('client_secret'),null);assert.equal(renewed.payload.absoluteExpires,absolute);assert.notEqual(renewed.payload.refreshToken,session.payload.refreshToken);
 now+=3600000;failure='temporarily_unavailable';const before=(await record(session.idHash)).payload;
 await assert.rejects(()=>sessionForRequest(request(session.id),env,opts),/temporarily/);assert.equal((await record(session.idHash)).payload,before);
 let response=await sessionApi(request(session.id),env,opts);assert.equal(response.status,503);assert.equal(response.headers.get('set-cookie'),null);
 const expiredRow=await record(session.idHash),expiredPayload=await unseal(env,expiredRow.payload,env.PUBLIC_ORIGIN+'|session|'+session.idHash);expiredPayload.tokenExpires=Date.now()-1;
 await db.prepare('UPDATE auth_sessions SET payload=?,token_expires_at=? WHERE id_hash=?').bind(await seal(env,expiredPayload,env.PUBLIC_ORIGIN+'|session|'+session.idHash),expiredPayload.tokenExpires,session.idHash).run();
 response=await worker.fetch(request(session.id,'/api/statistics'),env);assert.equal(response.status,503);
 response=await worker.fetch(request(session.id,'/api/geography'),env);assert.equal(response.status,200);
 response=await worker.fetch(request(null,'/auth-config.mjs'),env);const publicConfig=await response.text();assert.ok(publicConfig.includes('server'));assert.ok(!publicConfig.includes(env.AUTH_SESSION_KEYS));
 response=await worker.fetch(request(null,'/api/account/enroll','POST',{origin:'https://attacker.example'}),env);assert.equal(response.status,403);
 failure=false;calls=[];
 let release;gate=new Promise(resolve=>release=resolve);
 const first=sessionForRequest(request(session.id),env,opts);
 await new Promise(resolve=>setTimeout(resolve,10));
 const second=sessionForRequest(request(session.id),env,{...opts,wait:async()=>{release();await new Promise(resolve=>setTimeout(resolve,5));}});
 release();await Promise.all([first,second]);gate=null;assert.equal(calls.filter(x=>x.url.endsWith('/token')).length,1);
 revokeFailure=true;await terminateSession(request(session.id),env,opts);assert.equal(await sessionForRequest(request(session.id),env,opts),null);row=await record(session.idHash);assert.equal(Number(row.revocation_pending),1);
 revokeFailure=false;now+=60001;assert.equal((await maintainSessions(env,opts)).revoked,1);assert.equal(await record(session.idHash),null);
 session=await fresh();now+=3600000;failure='invalid_grant';assert.equal(await sessionForRequest(request(session.id),env,opts),null);failure=false;
 session=await fresh();now=session.payload.absoluteExpires+1;assert.equal(await sessionForRequest(request(session.id),env,opts),null);
 // Expired leases can be recovered after a worker/process disappears.
 now=Date.now();session=await fresh();now+=3600000;
 await db.prepare('UPDATE auth_sessions SET lease_owner=?,lease_until=? WHERE id_hash=?').bind('abandoned',now-1,session.idHash).run();
 assert.equal((await sessionForRequest(request(session.id),env,opts)).payload.identity.subject,'person');
 // Definite logout during rotation cannot be undone by a late token response.
 now=Date.now();session=await fresh();now+=3600000;gate=new Promise(resolve=>release=resolve);
 const pending=sessionForRequest(request(session.id),env,opts);await new Promise(resolve=>setTimeout(resolve,10));
 await db.prepare('UPDATE auth_sessions SET revoked_at=?,revision=revision+1,lease_owner=NULL,lease_until=0 WHERE id_hash=?').bind(now,session.idHash).run();release();assert.equal(await pending,null);gate=null;
 response=await sessionApi(request(null,'/api/session/start','POST',{origin:'https://attacker.example'}),env,opts);assert.equal(response.status,403);
 response=await sessionApi(request(null,'/api/session/start','POST'),env,opts);assert.equal(response.status,200);
 const start=await response.json(),loginCookie=response.headers.get('set-cookie').split(';')[0],authorize=new URL(start.url);
 assert.equal(authorize.searchParams.get('code_challenge_method'),'S256');assert.equal(authorize.searchParams.get('scope'),'openid email');assert.ok(response.headers.get('set-cookie').includes('HttpOnly; Secure; SameSite=Lax'));
 const state=authorize.searchParams.get('state'),nonce=authorize.searchParams.get('nonce');
 const callback=()=>new Request(env.PUBLIC_ORIGIN+'/auth/callback?code=example-code&state='+state,{headers:{cookie:loginCookie}});
 response=await sessionApi(new Request(callback().url),env,{...opts,validateId:async()=>({...newClaims(),nonce})});assert.equal(new URL(response.headers.get('location')).search,'?auth=failed');
 response=await sessionApi(callback(),env,{...opts,validateId:async()=>({...newClaims(),nonce})});assert.equal(new URL(response.headers.get('location')).search,'?auth=complete');
 const cookie=response.headers.get('set-cookie');assert.match(cookie,/Max-Age=3153/);const id=cookie.split(';')[0].split('=')[1];
 assert.equal(calls.at(-1).body.get('code_verifier')?.length,43);
 response=await sessionApi(request(id),env,opts);assert.equal(response.headers.get('set-cookie'),null);const body=await response.text();assert.ok(body.includes('person@example.org'));assert.ok(!body.includes('refreshToken'));assert.ok(!body.includes('test-id'));
 response=await sessionApi(callback(),env,opts);assert.equal(new URL(response.headers.get('location')).search,'?auth=failed');
 response=await sessionApi(request(id,'/api/session/logout','POST',{'x-aviquiz-account':'a-stale-subject'}),env,opts);assert.equal(response.status,409);assert.equal(response.headers.get('x-aviquiz-account-changed'),'true');assert.equal(response.headers.get('set-cookie'),null);assert.ok(await sessionForRequest(request(id),env,opts));
 response=await worker.fetch(request(id,'/api/account/enroll','POST',{'x-aviquiz-account':'a-stale-subject'}),env);assert.equal(response.status,409);assert.equal(response.headers.get('x-aviquiz-account-changed'),'true');
 response=await sessionApi(request(id,'/api/session/logout','POST'),env,opts);assert.equal(response.status,200);assert.equal(response.headers.getSetCookie().length,2);assert.equal(await sessionForRequest(request(id),env,opts),null);
 response=await sessionApi(request(id),env,opts);assert.equal((await response.json()).authenticated,false);assert.equal(response.headers.get('set-cookie'),null);
 response=await sessionApi(request(randomId()),env,opts);assert.equal((await response.json()).authenticated,false);assert.equal(response.headers.get('set-cookie'),null);
 assert.equal(await verifierForEnvironment(env)(new Request(env.PUBLIC_ORIGIN,{headers:{authorization:'Bearer not-accepted'}})),null);
 await db.prepare('DELETE FROM auth_login_transactions').run();await db.prepare('DELETE FROM auth_sessions').run();
 console.log('Session tests passed: encrypted storage, PKCE/browser binding/replay protection, renewal/rotation/concurrency, absolute expiry, transient recovery, logout races and revocation retries ('+db.dialect+').');
}
if(import.meta.main){
 const db=createSqliteDatabase(':memory:');await db.batch([]);
 // Adapter has no exec, so apply each DDL statement individually.
 for(const sql of (await fs.readFile('drizzle/0005_auth_sessions.sql','utf8')).split(';').filter(x=>x.trim()))await db.prepare(sql).run();
 try{await runSessionTests(db);}finally{await db.close();}
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'aviquiz-key-tests-'));
 try{
  const file=path.join(directory,'key.json'),next=path.join(directory,'next.json');await createSessionKey(file);assert.equal((await fs.stat(file)).mode&0o777,0o600);
  await assert.rejects(()=>createSessionKey(file));await createSessionKey(next,{previous:file});
  const config=await loadSessionConfig({AUTH_SESSION_ENABLED:'true',AUTH_SESSION_KEYS_FILE:next});assert.equal(Object.keys(JSON.parse(config.AUTH_SESSION_KEYS).keys).length,2);
  await fs.chmod(file,0o644);await assert.rejects(()=>loadSessionConfig({AUTH_SESSION_ENABLED:'true',AUTH_SESSION_KEYS_FILE:file}));
  await assert.rejects(()=>createSessionKey(path.resolve('must-not-create.json')));
 }finally{await fs.rm(directory,{recursive:true,force:true});}
 console.log('Protected key creation, rotation, permissions and overwrite/source-tree refusal passed.');
 const {privateKey,publicKey}=await generateKeyPair('RS256'),key=await exportJWK(publicKey);key.kid='local';
 let fetches=0;
 const env={AUTH_ISSUER:'https://jwt-tests.example/pool',AUTH_CLIENT_ID:'test-public',AUTH_FETCH:async url=>{assert.equal(url,'https://jwt-tests.example/pool/.well-known/jwks.json');fetches++;return Response.json({keys:[key]});}};
 const validate=idTokenValidatorForEnvironment(env);
 const sign=(extra={})=>new SignJWT({sub:'person',token_use:'id',...extra}).setProtectedHeader({alg:'RS256',kid:'local'}).setIssuer(env.AUTH_ISSUER).setAudience(env.AUTH_CLIENT_ID).setIssuedAt().setExpirationTime('1h').sign(privateKey);
 assert.equal((await validate(await sign())).sub,'person');await validate(await sign());assert.equal(fetches,1);
 await assert.rejects(()=>sign({token_use:'access'}).then(validate));
 const wrongAudience=await new SignJWT({sub:'person',token_use:'id'}).setProtectedHeader({alg:'RS256',kid:'local'}).setIssuer(env.AUTH_ISSUER).setAudience('wrong-client').setIssuedAt().setExpirationTime('1h').sign(privateKey);
 await assert.rejects(()=>validate(wrongAudience));
 console.log('Trusted public JWKS retrieval, completed-key caching and signed ID-token audience/use checks passed without AWS calls.');
}

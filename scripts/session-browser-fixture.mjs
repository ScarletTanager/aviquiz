import {metricsReport} from '../worker/metrics.mjs';
import {statisticsApi} from '../worker/statistics-api.mjs';
import {quizEvent} from '../dist/statistics-history.mjs';
// Loopback-only browser fixture with an in-process fake OAuth provider. Never deployed.
import http from 'node:http';
import https from 'node:https';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomBytes,createHash} from 'node:crypto';
import {generateKeyPair,exportJWK,SignJWT} from 'jose';
import {createDatabase} from '../server/database/index.mjs';
import {migrateDatabase} from '../server/database/migrate.mjs';
import {createHttpServer} from '../server/http.mjs';
import {accountService} from '../worker/accounts.mjs';
const folder=await fs.mkdtemp(path.join(os.tmpdir(),'aviquiz-tab-fixture-'));
const config={DB_DRIVER:'sqlite',SQLITE_PATH:path.join(folder,'app.sqlite')};await migrateDatabase(config);const db=await createDatabase(config);
const {privateKey,publicKey}=await generateKeyPair('RS256'),jwk=await exportJWK(publicKey);jwk.kid='fixture';
const issuer='https://identity.fixture.test/pool',domain='https://login.fixture.test',client='fixture-public-client';
const people={a:{sub:'fixture-person-a',email:'a@example.org'},b:{sub:'fixture-person-b',email:'b@example.org'}};let selected='a';const codes=new Map(),refreshes=new Map(),users={};
for(const [name,p]of Object.entries(people))users[name]=await accountService(db).registerVerifiedUser({issuer,subject:p.sub,email:p.email,emailVerified:true});
await db.prepare("INSERT INTO app_grants(user_id,permission) VALUES (?,'users.invite')").bind(users.a).run();
if(process.argv.includes('--metrics'))await db.prepare("INSERT INTO app_grants(user_id,permission) VALUES (?,'system.admin')").bind(users.a).run();
async function tokens(person,nonce){
 const refresh=randomBytes(32).toString('base64url');refreshes.set(refresh,person);
 const id=await new SignJWT({sub:person.sub,email:person.email,email_verified:true,token_use:'id',...(nonce?{nonce}:{})}).setIssuer(issuer).setAudience(client).setProtectedHeader({alg:'RS256',kid:'fixture'}).setIssuedAt().setExpirationTime('1h').sign(privateKey);
 return Response.json({id_token:id,access_token:randomBytes(32).toString('base64url'),refresh_token:refresh,expires_in:3600});
}
const tripFixture=process.argv.includes('--trips')?await (await import('./serving-test-fixtures.mjs')).syntheticServing():null;
const env={...config,...(tripFixture?{EBD_BUCKET:tripFixture.bucket,SEASONAL_RELEASE:tripFixture.registry}:{}),METRICS_ENABLED:process.argv.includes('--metrics')?'true':'false',DB:db,DEPLOYMENT_TARGET:'standalone',PUBLIC_ORIGIN:'https://quiz.test',AUTH_ENABLED:'true',AUTH_SESSION_ENABLED:'true',AUTH_ISSUER:issuer,AUTH_DOMAIN:domain,AUTH_CLIENT_ID:client,AUTH_SESSION_KEYS:JSON.stringify({active:'fixture',keys:{fixture:randomBytes(32).toString('base64url')}}),AUTH_FETCH:async(url,options)=>{
 if(url===issuer+'/.well-known/jwks.json')return Response.json({keys:[jwk]});
 const body=new URLSearchParams(options.body);
 if(url===domain+'/oauth2/revoke'){refreshes.delete(body.get('token'));return new Response('');}
 if(url!==domain+'/oauth2/token')throw Error('Unexpected fixture dependency');
 if(body.get('grant_type')==='refresh_token'){const person=refreshes.get(body.get('refresh_token'));if(!person)return Response.json({error:'invalid_grant'},{status:400});refreshes.delete(body.get('refresh_token'));return tokens(person);}
 const value=codes.get(body.get('code'));codes.delete(body.get('code'));
 if(!value||createHash('sha256').update(body.get('code_verifier')||'').digest('base64url')!==value.challenge)return Response.json({error:'invalid_grant'},{status:400});
 return tokens(value.person,value.nonce);
}};
const bird=JSON.parse(await fs.readFile(new URL('../dist/data.json',import.meta.url),'utf8')).birds[0];
const event={...quizEvent({medium:'photo',site:'BG',family:'all',mode:'regular',filter:'none',eligibleSpecies:1},[{bird,correct:true}],crypto.randomUUID()),stream:crypto.randomUUID(),sequence:1};
const seeded=await statisticsApi(new Request('https://quiz.test/api/statistics/quiz',{method:'POST',headers:{origin:'https://quiz.test','content-type':'application/json'},body:JSON.stringify(event)}),env,{verifyIdentity:async()=>({issuer,subject:people.a.sub,email:people.a.email,emailVerified:true})});if(!seeded.ok)throw Error('Fixture statistics seed failed');
let application;
const handler=async(req,res)=>{
 try{
  const url=new URL(req.url,'http://127.0.0.1');
  if(url.pathname==='/__fixture/metrics-summary'&&process.argv.includes('--metrics')){res.setHeader('content-type','application/json');res.end(JSON.stringify(await metricsReport(db,7,Date.now()+86400000)));return;}
  if(url.pathname==='/__fixture/person'){if(!people[url.searchParams.get('id')])throw Error();selected=url.searchParams.get('id');res.end('{}');return;}
  if(url.pathname==='/__fixture/authorize'){
   const code=randomBytes(24).toString('base64url');codes.set(code,{person:people[selected],nonce:url.searchParams.get('nonce'),challenge:url.searchParams.get('code_challenge')});
   const callback=new URL(env.PUBLIC_ORIGIN+'/auth/callback');callback.search=new URLSearchParams({state:url.searchParams.get('state'),code});res.setHeader('content-type','application/json');res.end(JSON.stringify({callback:callback.href}));return;
  }
  const upstream=http.request({host:'127.0.0.1',port:application.address().port,path:req.url,method:req.method,headers:{...req.headers,host:new URL(env.PUBLIC_ORIGIN).host}},response=>{res.writeHead(response.statusCode,response.headers);response.pipe(res);});upstream.on('error',()=>{res.writeHead(503);res.end();});req.pipe(upstream);
 }catch{res.writeHead(500);res.end('Fixture request failed');}
};
const bridge=http.createServer(handler);await new Promise(resolve=>bridge.listen(0,'127.0.0.1',resolve));
const key=path.join(folder,'localhost.key'),cert=path.join(folder,'localhost.crt');
if(spawnSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost','-keyout',key,'-out',cert],{stdio:'ignore'}).status!==0)throw Error('Local test certificate creation failed');
await fs.chmod(key,0o600);
const tls=https.createServer({key:await fs.readFile(key),cert:await fs.readFile(cert)},handler);await new Promise(resolve=>tls.listen(0,'127.0.0.1',resolve));
env.PUBLIC_ORIGIN='https://localhost:'+tls.address().port;
application=createHttpServer(env);await new Promise(resolve=>application.listen(0,'127.0.0.1',resolve));
console.log(JSON.stringify({fixtureReady:true,port:bridge.address().port,origin:env.PUBLIC_ORIGIN}));
let closing=false;async function stop(){if(closing)return;closing=true;bridge.closeAllConnections();tls.closeAllConnections();application.closeAllConnections();await Promise.all([new Promise(r=>tls.close(r)),new Promise(r=>bridge.close(r)),new Promise(r=>application.close(r))]);await db.close();if(tripFixture)await fs.rm(tripFixture.objects,{recursive:true,force:true});await fs.rm(folder,{recursive:true,force:true});}
process.on('SIGTERM',()=>stop().then(()=>process.exit(0)));process.on('SIGINT',()=>stop().then(()=>process.exit(0)));

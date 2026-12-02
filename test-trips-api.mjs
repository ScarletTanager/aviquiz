import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {tripsApi} from './worker/trips-api.mjs';
import {api} from './dist/server/index.js';
import {accountService} from './worker/accounts.mjs';
const trip={v:2,title:'A private trip',stops:[{place:'US-NC-037',name:'Chatham County',date:'2026-09-20',trail:['world','continent:North America','US','US-NC','US-NC-037']},{place:'CO',name:'Colombia',date:'2026-09-20',trail:['world','continent:South America','CO']}],single:true,extras:[]};
export async function runTripTests(db){
 const claims=subject=>({issuer:'https://trips.fixture.test/pool',subject,email:subject+'@example.org',emailVerified:true});
 const service=accountService(db),owner=await service.registerVerifiedUser(claims('trips-owner')),other=await service.registerVerifiedUser(claims('trips-other'));
 await db.prepare("INSERT INTO app_grants(user_id,permission) VALUES (?,'system.admin')").bind(other).run();
 const fixture=await (await import('./scripts/serving-test-fixtures.mjs')).syntheticServing();
 const env={EBD_BUCKET:fixture.bucket,SEASONAL_RELEASE:fixture.registry,DB:db,DB_DRIVER:db.dialect,DEPLOYMENT_TARGET:'standalone'};
 const call=async(path,{as='trips-owner',method='GET',body,headers={},dispatch=tripsApi}={})=>{
  const request=new Request('https://quiz.test/api/trips'+path,{method,headers:{...(body?{'origin':'https://quiz.test','content-type':'application/json'}:{}),...headers},...(body?{body:JSON.stringify(body)}:{})});
  const response=await dispatch(request,env,{verifyIdentity:async()=>as?claims(as):null});return {status:response.status,body:await response.json()};
 };
 const write=(revision=0,visibility='private',value=trip)=>({revision,visibility,trip:value});
 assert.equal((await call('',{as:null})).status,401);
 const id=crypto.randomUUID();let result=await call('/'+id,{method:'PUT',body:write(),dispatch:api});assert.equal(result.status,201);assert.equal(result.body.saved.visibility,'private');
 assert.equal((await call('/'+id,{as:null})).status,404);
 assert.equal((await call('/'+id,{as:'trips-other'})).status,404);
 for(const method of ['PUT','DELETE'])assert.equal((await call('/'+id,{as:'trips-other',method,body:write(1,'public')})).status,404);
 assert.equal((await call('/'+crypto.randomUUID(),{as:null,method:'PUT',body:write()})).status,401);
 assert.equal((await call('/'+id,{method:'PUT',body:write(1),headers:{origin:'https://elsewhere.test'}})).status,403);
 assert.equal((await call('/'+id,{method:'PUT',body:write(1),headers:{'x-trip-owner':other}})).status,409);
 assert.equal((await call('/'+id,{method:'PUT',body:write(1,'public',{...trip,stops:[{place:'forged',date:'2026-01-01'}]})})).status,400);
 assert.equal((await call('/'+id,{method:'PUT',body:write(1,'public',{...trip,title:'x'.repeat(20000)})})).status,400);
 result=await call('/'+id,{method:'PUT',body:write(1,'public')});assert.equal(result.status,200);
 const publicView=await call('/'+id,{as:null,dispatch:api});assert.equal(publicView.status,200);assert.equal(publicView.body.owner,false);assert.deepEqual(publicView.body.saved.trip,trip);
 assert.equal(JSON.stringify(publicView.body).includes(owner),false);
 assert.equal((await call('/'+id,{method:'PUT',body:write(1)})).status,409);
 const updates=await Promise.all(Array.from({length:4},()=>call('/'+id,{method:'PUT',body:write(2,'public')})));
 assert.equal(updates.filter(r=>r.status===200).length,1);assert.equal(updates.filter(r=>r.status===409).length,3);
 assert.equal((await call('/'+id,{method:'PUT',body:write(3,'private')})).status,200);
 assert.equal((await call('/'+id,{as:null})).status,404);
 // A real audit failure must roll back the trip mutation as well.
 const failingDB={...db,batch:statements=>db.batch([...statements,db.prepare("INSERT INTO audit_events(id,actor_user_id,action,resource_type,resource_id,details_json,created_at) VALUES ('trip-failure-test','missing-account','trip.test','route','x','{}','now')")])};
 const response=await tripsApi(new Request('https://quiz.test/api/trips/'+id,{method:'PUT',headers:{origin:'https://quiz.test','content-type':'application/json'},body:JSON.stringify(write(4,'public'))}),{...env,DB:failingDB},{verifyIdentity:async()=>claims('trips-owner')});assert.equal(response.status,503);
 assert.equal((await call('/'+id)).body.saved.revision,4);
 const creates=await Promise.all(Array.from({length:18},()=>call('/'+crypto.randomUUID(),{method:'PUT',body:write()})));
 assert.equal(creates.filter(r=>r.status===201).length,9);assert.equal(creates.filter(r=>r.status===409).length,9);
 let list=await call('');assert.equal(list.body.trips.length,10);assert.ok(list.body.trips.every(r=>r.visibility==='private'));
 assert.equal((await call('',{as:'trips-other'})).body.trips.length,0);
 assert.equal((await call('/'+id,{method:'PUT',body:write(4,'public')})).status,200); // Edits allowed at cap.
 const deletions=await Promise.all([call('/'+id,{method:'DELETE',body:{revision:5}}),call('/'+id,{method:'DELETE',body:{revision:5}})]);
 assert.equal(deletions.filter(r=>r.status===200).length,1);
 const audits=(await db.prepare("SELECT * FROM audit_events WHERE action='trip.delete' AND resource_id=?").bind(id).all()).results;assert.equal(audits.length,1);
 assert.equal((await call('/'+id,{as:null})).status,404);
 assert.equal((await call('/'+crypto.randomUUID(),{method:'PUT',body:write()})).status,201);
 assert.equal((await call('')).body.trips.length,10);
 assert.equal(Number((await db.prepare('SELECT COUNT(*) n FROM saved_trips WHERE owner_user_id=?').bind(owner).first()).n),10);
 const noIdentity=await tripsApi(new Request('https://quiz.test/api/trips/'+id),env,{verifyIdentity:async()=>{throw new Error('provider failure');}});assert.equal(noIdentity.status,503);
 // Adding a geography package enables trip stops without a trip-catalog edit.
 const {compileServingRelease}=await import('./scripts/serving-release.mjs');
 const added={...fixture.originals[0],package:{geography:'BR-SP',revision:'future-fixture'},nodes:[{id:'BR-SP',name:'São Paulo',kind:'subnational1',parent:'BR'},{id:'L999901',name:'New shared hotspot',kind:'hotspot',parent:'BR-SP'}]};
 added.index={...added.index,places:Object.fromEntries(added.nodes.map(n=>[n.id,Object.values(fixture.originals[0].index.places)[0]]))};
 env.SEASONAL_RELEASE=await compileServingRelease([...fixture.originals,added],{objects:fixture.objects,navigation:JSON.parse(await fs.readFile('dist/geography-seed.json','utf8')).nodes});
 const future={...trip,stops:[{place:'L999901',name:'Untrusted client label',date:'2026-09-20',trail:[]}]};
 const futureSave=await call('/'+crypto.randomUUID(),{as:'trips-other',method:'PUT',body:write(0,'private',future)});assert.equal(futureSave.status,201);assert.equal(futureSave.body.saved.trip.stops[0].name,'New shared hotspot');assert.ok(futureSave.body.saved.trip.stops[0].trail.includes('BR-SP'));
 await fs.rm(fixture.objects,{recursive:true,force:true});
 console.log('Passed trips '+db.dialect+': private-by-default, owner-only including admin denial, public guest access, account guard, validation, CAS conflicts, atomic audit, concurrent ten-trip cap, deletion and slot reuse.');
}
if(process.argv.includes('--sqlite')){
 const {createSqliteDatabase}=await import('./server/database/sqlite.mjs');
 // Use the migration runner for the same schema used by the application.
 const {migrateDatabase}=await import('./server/database/migrate.mjs');const os=await import('node:os'),path=await import('node:path');const dir=await fs.mkdtemp(path.join(os.tmpdir(),'trip-tests-'));
 const config={DB_DRIVER:'sqlite',SQLITE_PATH:path.join(dir,'trips.sqlite')};
 try{await migrateDatabase(config);const actual=createSqliteDatabase(config.SQLITE_PATH);try{await runTripTests(actual);}finally{await actual.close();}}finally{await fs.rm(dir,{recursive:true,force:true});}
}

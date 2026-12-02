import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createEbirdLocations} from './server/ebird-locations.mjs';
import {locationCache} from './server/location-cache.mjs';
import {createSqliteDatabase} from './server/database/sqlite.mjs';
import {migrateDatabase} from './server/database/migrate.mjs';
import {geographyApi} from './worker/geography-api.mjs';
import {seasonRange,monthRange,geographyPool,geographySelection,calendarWindow} from './dist/geography-core.mjs';
const seed=JSON.parse(await fs.readFile('dist/geography-seed.json')),catalog=JSON.parse(await fs.readFile('dist/route-pilot.json')),data=JSON.parse(await fs.readFile('dist/data.json'));
assert.equal(monthRange(2028,2).end,'2028-02-29');assert.equal(monthRange(2027,2).end,'2027-02-28');
assert.deepEqual(seasonRange('2026-12-31','2027-01-02'),['12-31','01-01','01-02']);
assert.throws(()=>seasonRange('2027-02-29','2027-03-01'));assert.throws(()=>seasonRange('2027-03-01','2027-02-01'));assert.throws(()=>seasonRange('2026-01-01','2027-03-01'));
const scope=seed.nodes.find(n=>n.id==='CO-CAL');
const feb=geographyPool({scope,nodes:seed.nodes,catalog,birds:data.birds,start:'2027-02-01',end:'2027-02-28',single:true});assert.equal(feb.places.length,3);assert.ok(feb.pool.length>0);
const march=geographyPool({scope,nodes:seed.nodes,catalog,birds:data.birds,start:'2027-03-01',end:'2027-03-31',single:true});assert.equal(march.pool.length,0);
assert.equal(geographyPool({scope,nodes:seed.nodes,catalog,birds:data.birds,start:'2027-02-28',end:'2027-03-01',single:true}).pool.length,0);
assert.throws(()=>geographySelection(new URLSearchParams('geo=CO&from=2027-02-01&to=2027-02-28&questions=-1')));
export async function runLocationCacheTests(db){
 let calls=0,clock=Date.now(),fail=false,release=null,pause=false;
 const fetcher=async(url,options)=>{calls++;if(pause)await new Promise(resolve=>{release=resolve;});assert.equal(new URL(url).host,'api.ebird.org');assert.equal(options.headers['x-ebirdapitoken'],'test-key');assert.equal(options.redirect,'manual');if(fail)return new Response('',{status:429,headers:{'retry-after':'120'}});return Response.json([{code:'CO-CAL',name:'Caldas'}]);};
 const store=locationCache(db),parent={id:'CO',kind:'country'};
 let provider=createEbirdLocations({apiKey:'test-key',fetcher,store,now:()=>clock});
 const first=await provider.read('regions',parent);assert.equal(first.rows[0].id,'CO-CAL');assert.equal(calls,1);
 clock+=365*86400000;provider=createEbirdLocations({apiKey:'test-key',fetcher,store,now:()=>clock});
 assert.equal((await provider.read('regions',parent)).fromCache,true);assert.equal(calls,1); // restart and one year do not expire metadata.
 pause=true;const refreshing=provider.read('regions',parent,{refresh:true});while(!release)await new Promise(r=>setImmediate(r));
 const during=await provider.read('regions',parent);assert.equal(during.rows[0].name,'Caldas');assert.equal(calls,2);release();pause=false;await refreshing;
 fail=true;await assert.rejects(()=>provider.read('regions',parent,{refresh:true}));assert.equal(calls,3);
 assert.equal((await provider.read('regions',parent)).rows[0].name,'Caldas');assert.equal(calls,3);
 await assert.rejects(()=>provider.read('regions',parent,{refresh:true}));assert.equal(calls,3); // respect rate-limit backoff
 await assert.rejects(()=>provider.read('regions',{id:'https://evil.test',kind:'country'}));
 const serialized=(await db.prepare("SELECT body_json FROM location_metadata_cache WHERE cache_key='regions:CO'").first()).body_json;assert.ok(!serialized.includes('test-key'));
 // A redirect must neither be followed nor replace last-good metadata. This
 // mode is supported by Workers, which rejects redirect:'error' before I/O.
 let redirects=0;
 const redirectProvider=createEbirdLocations({apiKey:'test-key',store,fetcher:async(url,options)=>{redirects++;assert.equal(options.redirect,'manual');return new Response(null,{status:302,headers:{location:'https://untrusted.example'}});}});
 await assert.rejects(()=>redirectProvider.read('regions',parent,{refresh:true}));assert.equal(redirects,1);
 assert.equal((await redirectProvider.read('regions',parent)).rows[0].name,'Caldas');
 console.log(`Passed ${db.dialect}: persistent metadata cache across restart/age, explicit refresh, retained last-good data, 429 backoff, fixed endpoint validation and no cached key.`);
}
if(import.meta.main){
 const folder=await fs.mkdtemp(path.join(os.tmpdir(),'aviquiz-geo-'));const config={DB_DRIVER:'sqlite',SQLITE_PATH:path.join(folder,'test.sqlite')};let db;
 try{
  await migrateDatabase(config);db=createSqliteDatabase(config.SQLITE_PATH);await runLocationCacheTests(db);
  const actor=crypto.randomUUID();await db.prepare('INSERT INTO app_users (id,email,created_at) VALUES (?,?,?)').bind(actor,'geo-admin@example.org',new Date().toISOString()).run();
  await db.prepare('INSERT INTO app_identities VALUES (?,?,?)').bind('https://identity.example','geo-admin',actor).run();await db.prepare("INSERT INTO app_grants VALUES (?,'system.admin')").bind(actor).run();
  let upstream=0;const env={DB:db,DB_DRIVER:'sqlite',LOCATION_DIRECTORY:{async read(kind,parent){upstream++;return {rows:kind==='countries'?[{id:'CO',name:'Colombia',kind:'country'}]:[{id:'CO-ANT',name:'Antioquia',parent:'CO',kind:'subnational1'}],fetchedAt:'2026-11-20T00:00:00Z'};}}};
  const request=(parent='CO',refresh=false,origin='https://quiz.example')=>new Request('https://quiz.example/api/geography'+(refresh?'/refresh':'')+'?'+new URLSearchParams({parent}),{method:refresh?'POST':'GET',headers:refresh?{origin,'content-type':'application/json'}:{},...(refresh?{body:'{}'}:{})});
  assert.equal((await geographyApi(request('https://evil.test'),env)).status,400);assert.equal(upstream,0);
  assert.equal((await geographyApi(request('CO',true),env,{verifyIdentity:async()=>null})).status,403);assert.equal(upstream,0);
  const verifyIdentity=async()=>({issuer:'https://identity.example',subject:'geo-admin'});
  assert.equal((await geographyApi(request('CO',true,'https://evil.test'),env,{verifyIdentity})).status,403);
  const refreshed=await geographyApi(request('CO',true),env,{verifyIdentity});assert.equal(refreshed.status,200);assert.equal(upstream,1);
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM audit_events WHERE action='geography.refresh'").first()).n,1);
  assert.equal((await geographyApi(request('CO-ANT'),env)).status,200);
  // Cloudflare/D1 startup has no Node-injected provider. It must use the same
  // persistent cache without fetching or exposing its runtime key.
  const d1={...db,dialect:undefined};const d1Env={DB:d1,EBIRD_API_KEY:'private-test-key'};
  const d1Response=await geographyApi(request('CO'),d1Env);assert.equal(d1Response.status,200);const cachedBody=await d1Response.json();assert.equal(cachedBody.source,'ebird-cache');assert.ok(!JSON.stringify(cachedBody).includes('private-test-key'));
 }finally{await db?.close();await fs.rm(folder,{recursive:true,force:true});}
 console.log('Passed geography seasons/leap years/range coverage, media pool, bounded inputs, public browsing, admin-only refresh and audit. No live eBird or AWS calls.');
}

// Exercise the actual launcher module with a minimal DOM and local metadata.
if(import.meta.main){
 const {default:vm}=await import('node:vm');
 class Element{
  constructor(){this.value='';this.hidden=false;this.disabled=false;this.checked=false;this.children=[];this.listeners={};this.attributes={};this.textContent='';}
  append(...children){this.children.push(...children);}replaceChildren(...children){this.children=children;}
  closest(){return this;}addEventListener(name,fn){this.listeners[name]=fn;}setAttribute(k,v){this.attributes[k]=v;}
 }
 const ids=[...((await fs.readFile('dist/explore.html','utf8')).matchAll(/id="([^"]+)"/g))].map(m=>m[1]),elements=Object.fromEntries(ids.map(id=>[id,new Element()]));
 elements['geo-family'].value='all';elements['geo-count'].value='20';
 let assigned='';const location={search:'?from=2027-02-01&to=2027-02-28',assign(url){assigned=url;}};
 const browserNodes=[...seed.nodes,{id:'EC-P',name:'Pichincha',kind:'subnational1',parent:'EC'},{id:'L9999999999',name:'Ecuador test hotspot',kind:'hotspot',parent:'EC-P'}];
 const {seasonalApi:sharedApi}=await import('./worker/seasonal-api.mjs');
 const {testServingEnvironment}=await import('./scripts/serving-test-fixtures.mjs');
 const common=await testServingEnvironment(),seasonalPackages=common.packages;
 const {packageCoverage}=await import('./dist/coverage-core.mjs');
 const coverage=packageCoverage(seasonalPackages,browserNodes);
 const describe=n=>({...n,supported:coverage.navigable.has(n.id),quizSupported:coverage.places.has(n.id)});
 const {fileEbdBucket}=await import('./server/ebd-files.mjs');const commonBucket=common.bucket;
 const apiRequest=[];let ncFixture=null;let commonMode=false;let holdParent=null;let failParent=null;const releaseHeld=[];
 const fetcher=async url=>{
  if(url==='/api/geography/catalog')return {ok:true,json:async()=>({families:[]})};if(url.startsWith('/api/geography/quiz')&&commonMode)return sharedApi(new Request('https://quiz.example'+url),common.env);if(url.startsWith('/api/geography/quiz'))return ncFixture?{status:200,ok:true,json:async()=>JSON.parse(JSON.stringify(ncFixture))}:{status:404,ok:false};
  if(url==='/geography-seed.json')return {ok:true,json:async()=>seed};if(url==='/route-pilot.json')return {ok:true,json:async()=>catalog};if(url==='/data.json')return {ok:true,json:async()=>data};
  if(url==='/api/account')return {ok:true,json:async()=>({kind:'guest'})};
  const u=new URL(url,'https://quiz.example'),id=u.searchParams.get('parent'),type=u.searchParams.get('type'),parent=browserNodes.find(n=>n.id===id);apiRequest.push(id+':'+type);
  if(id===holdParent)await new Promise(resolve=>releaseHeld.push(resolve));
  if(id===failParent){failParent=null;return {ok:false,status:503,json:async()=>({error:'Locations temporarily unavailable.',code:'AQ-STORE-002',requestId:'11111111-1111-4111-8111-111111111111'})};}
  const ancestors=[];let n=parent;while(n){ancestors.unshift(n);n=browserNodes.find(x=>x.id===n.parent);}
  return {ok:true,json:async()=>({parent:describe(parent),ancestors:ancestors.map(describe),children:browserNodes.filter(n=>n.parent===id&&(type==='hotspots'?['hotspot','site'].includes(n.kind):!['hotspot','site'].includes(n.kind))).map(describe),notice:'Pilot directory',fetchedAt:null})};
 };
 const document={getElementById:id=>elements[id],createElement:()=>new Element(),createDocumentFragment:()=>new Element(),createTextNode:text=>({textContent:text})};
 const history={pushState(a,b,url){location.search=new URL(url,'https://quiz.example').search;}};
 const windowEvents={};
 const sharedQuiz=(await import('./dist/geography-data.mjs')).geographyQuiz;
 const context=vm.createContext({geographyQuiz:options=>sharedQuiz(options,fetcher),apiFailure:(await import('./dist/api-errors.mjs')).apiFailure,t:(await import("./dist/i18n.mjs")).t,locale:"en",document,location,history,fetch:fetcher,accountFetch:fetcher,URLSearchParams,Intl,Date,console,window:{addEventListener(name,fn){windowEvents[name]=fn;}},familyName:(await import('./dist/quiz.mjs')).familyName,familyLabel:(await import('./dist/quiz.mjs')).familyLabel,geographyPool,monthRange,seasonRange,calendarWindow});
 const source=(await fs.readFile('dist/geography-ui.mjs','utf8')).replace(/^import .*;\n/gm,'');
 await vm.runInContext('(async()=>{'+source+'})()',context);
 const leaves=e=>e.children.flatMap(n=>n instanceof Element?[n,...leaves(n)]:[]);
 const lists=()=>leaves(elements['geo-children']).filter(e=>e.listeners.change);
 async function choose(name){const select=lists().find(e=>leaves(e).some(o=>o.textContent===name));assert.ok(select,name);select.value=leaves(select).find(o=>o.textContent===name).value;await select.listeners.change();await new Promise(resolve=>setImmediate(resolve));}
 assert.equal(lists().length,1);assert.equal(lists()[0].size,seed.nodes.filter(n=>n.parent==='world').length);
 await choose('South America');assert.equal(lists().length,2);assert.equal(lists()[1].size,20);
 // Reproduce Chromium's first-click behavior: value changes without change.
 const country=lists()[1];country.value='CO';assert.ok(country.listeners.click);await country.listeners.click();await new Promise(resolve=>setImmediate(resolve));
 const coLoads=()=>apiRequest.filter(q=>q==='CO:regions').length;
 assert.equal(coLoads(),1);await lists()[1].listeners.change();await lists()[1].listeners.click();assert.equal(coLoads(),1,'change plus click must not duplicate the committed request');
 assert.equal(lists().length,3);assert.ok(!apiRequest.includes('CO:hotspots'));await choose('Caldas');assert.ok(apiRequest.includes('CO-CAL:hotspots'));assert.equal(lists().length,4);
 assert.equal(lists()[0].value,'continent:South America');assert.equal(lists()[1].value,'CO');assert.equal(lists()[2].value,'CO-CAL');
 assert.ok(lists().slice(1).every(e=>e.size===20));
 // Caldas has no further administrative level, but still reveals its sites.
 assert.ok(leaves(lists()[3]).some(e=>e.label==='Hotspots / pilot sites'));
 const firstSite=seed.nodes.find(n=>n.parent==='CO-CAL'&&['hotspot','site'].includes(n.kind));
 await choose(firstSite.name);assert.equal(lists().length,4); // no empty leaf column
 await choose('Caldas');
 assert.equal(elements['geo-start-quiz'].disabled,true);
 elements['geo-sample'].checked=true;await elements['geo-sample'].listeners.change();assert.equal(elements['geo-start-quiz'].disabled,false);
 elements['geo-start-quiz'].listeners.click();assert.ok(assigned.startsWith('/play?'));assert.match(assigned,/geo=CO-CAL/);assert.match(assigned,/from=2000-02-01/);
 elements['geo-all-species'].checked=true;elements['geo-all-species'].listeners.change();
 assert.equal(elements['geo-count'].readOnly,true);
 const launcherPool=geographyPool({scope,nodes:seed.nodes,catalog,birds:data.birds,start:'2027-02-01',end:'2027-02-28',single:false}).pool;
 assert.equal(Number(elements['geo-count'].value),launcherPool.length);
 const normalizedFamily=b=>b.family.replace(/\s*\(\d+\)\s*$/,'').trim();
 const represented=new Set(launcherPool.map(normalizedFamily));
 const familyValues=()=>elements['geo-family'].children.map(o=>o.value).filter(v=>v!=='all');
 assert.deepEqual(new Set(familyValues()),represented);
 const absent=data.birds.map(normalizedFamily).find(f=>!represented.has(f));assert.ok(absent);
 elements['geo-show-all-families'].checked=true;await elements['geo-show-all-families'].listeners.change();assert.ok(familyValues().includes(absent));
 elements['geo-family'].value=absent;await elements['geo-family'].listeners.change();assert.equal(elements['geo-start-quiz'].disabled,true);
 elements['geo-show-all-families'].checked=false;await elements['geo-show-all-families'].listeners.change();assert.equal(elements['geo-family'].value,'all');assert.equal(elements['geo-start-quiz'].disabled,false);
 assert.deepEqual(new Set(familyValues()),represented);

 elements['geo-start-quiz'].listeners.click();assert.equal(new URL(assigned,'https://quiz.example').searchParams.get('allSpecies'),'true');
 const family=launcherPool[0].family.replace(/\s*\(\d+\)\s*$/,'').trim();elements['geo-family'].value=family;await elements['geo-family'].listeners.change();
 assert.equal(Number(elements['geo-count'].value),launcherPool.filter(b=>b.family.replace(/\s*\(\d+\)\s*$/,'').trim()===family).length);
 elements['geo-all-species'].checked=false;elements['geo-all-species'].listeners.change();assert.equal(elements['geo-count'].readOnly,false);
 elements['geo-count'].value='17';elements['geo-family'].value='all';await elements['geo-family'].listeners.change();assert.equal(elements['geo-count'].value,'17');
 // NC responses are fetched before family filtering, so selecting one family
 // must not remove the other represented families from the selector.
 const ncFirst=launcherPool[0],ncSecond=launcherPool.find(b=>normalizedFamily(b)!==normalizedFamily(ncFirst));
 ncFixture={species:[ncFirst,ncSecond],pool:[ncFirst,ncSecond],sampledSeasons:9,notice:'Test NC serving response'};
 await elements['geo-family'].listeners.change();assert.equal(familyValues().length,2);
 elements['geo-family'].value=normalizedFamily(ncFirst);await elements['geo-family'].listeners.change();assert.equal(familyValues().length,2);
 assert.equal(elements['geo-start-quiz'].disabled,false);
 ncFixture=null;elements['geo-family'].value='all';await elements['geo-family'].listeners.change();


 elements['geo-start'].value='2027-06-01';elements['geo-end'].value='2027-06-30';elements['geo-end'].listeners.change();assert.equal(elements['geo-start-quiz'].disabled,true);
 elements['geo-month'].value='2';elements['geo-apply-month'].listeners.click();assert.equal(elements['geo-end'].value,'2000-02-29');
 elements['geo-start-month'].value='12';elements['geo-start-month'].listeners.change();elements['geo-start-day'].value='31';elements['geo-start-day'].listeners.change();
 elements['geo-end-month'].value='1';elements['geo-end-month'].listeners.change();elements['geo-end-day'].value='2';elements['geo-end-day'].listeners.change();
 assert.equal(elements['geo-start'].value,'1999-12-31');assert.equal(elements['geo-end'].value,'2000-01-02');

 await choose('North America');assert.equal(lists().length,2);assert.equal(lists()[1].value,'');assert.equal(elements['geo-configuration'].hidden,true);
 assert.ok(leaves(lists()[0]).some(e=>e.textContent==='South America')); // continents always available
 const search=leaves(elements['geo-children']).find(e=>e.type==='search');search.value='united';search.listeners.input();assert.ok(leaves(lists()[1]).some(e=>e.value==='US'));
 // Unsupported continents/countries are visible but disabled, and synthetic
 // change events cannot bypass that state or trigger directory calls.
 const africa=leaves(lists()[0]).find(e=>e.value==='continent:Africa');assert.equal(africa.disabled,true);
 await choose('South America');
 const ecuador=leaves(lists()[1]).find(e=>e.value==='EC');assert.equal(ecuador.disabled,true);
 const callsBefore=apiRequest.length;await choose('Ecuador');assert.equal(apiRequest.length,callsBefore);assert.equal(lists().length,2);
 // A failed choice remains retryable by clicking the same visible selection.
 failParent='CO';const failedCountry=lists()[1];failedCountry.value='CO';await failedCountry.listeners.click();assert.equal(lists().length,2);assert.ok(elements['geo-loading'].textContent);
 assert.equal(elements['geo-retry'].hidden,false);assert.ok(elements['geo-loading'].textContent.includes('AQ-STORE-002'));assert.equal(lists()[1].value,'CO');await elements['geo-retry'].listeners.click();assert.equal(lists().length,3);assert.equal(elements['geo-retry'].hidden,true);
 await choose('North America');await choose('South America');
 const keyboardCountry=lists()[1];keyboardCountry.value='CO';await keyboardCountry.listeners.keyup({key:'Enter'});assert.equal(lists().length,3);
 const afterKeyboard=coLoads();await lists()[1].listeners.keyup({key:' '});assert.equal(coLoads(),afterKeyboard);
 // Restore a deep linked leaf, rebuilding all its ancestor lists.
 location.search='?geo='+firstSite.id+'&from=2027-02-01&to=2027-02-28&trail='+encodeURIComponent('world,continent:South America,CO,CO-CAL,'+firstSite.id);
 await windowEvents.popstate();assert.equal(lists().length,4);assert.equal(lists()[3].value,firstSite.id);assert.equal(lists()[0].value,'continent:South America');
 // A slow response from the previous branch cannot append a stale column.
 holdParent='CO';const oldSelection=choose('Colombia');await new Promise(resolve=>setImmediate(resolve));
 await choose('North America');holdParent=null;releaseHeld.forEach(resolve=>resolve());await oldSelection;
 assert.equal(lists().length,2);assert.equal(lists()[0].value,'continent:North America');assert.equal(elements['geo-configuration'].hidden,true);
 assert.equal(elements['geo-refresh'].hidden,true);assert.equal(elements['account-trip-options'].hidden,true);
 commonMode=true;
 const existing=new Set(browserNodes.map(n=>n.id));
 for(const p of seasonalPackages)for(const n of p.nodes)if(!existing.has(n.id)){browserNodes.push(n);existing.add(n.id);}
 elements['geo-family'].value='all';elements['geo-all-species'].checked=true;
 elements['geo-start'].value='2026-09-01';elements['geo-end'].value='2026-09-30';
 await choose('South America');await choose('Colombia');
 for(let i=0;i<100&&elements['geo-start-quiz'].disabled;i++)await new Promise(resolve=>setTimeout(resolve,10));
 assert.equal(elements['geo-start-quiz'].disabled,false);assert.ok(Number(elements['geo-count'].value)>0);elements['geo-start-quiz'].listeners.click();assert.equal(new URL(assigned,'https://quiz.example').searchParams.get('geo'),'CO');
 await choose('North America');await choose('United States of America');await choose('North Carolina');
 for(let i=0;i<100&&elements['geo-start-quiz'].disabled;i++)await new Promise(resolve=>setTimeout(resolve,10));
 assert.equal(elements['geo-start-quiz'].disabled,false);assert.ok(Number(elements['geo-count'].value)>0);elements['geo-start-quiz'].listeners.click();assert.equal(new URL(assigned,'https://quiz.example').searchParams.get('geo'),'US-NC');
 console.log('Actual launcher generated links for CO and US-NC from shared packages, with all-species question sizing.');
 console.log('Passed actual launcher UI: World/continent/country/department drilldown, sample consent, date handoff, unsupported-season disable, leap-month shortcut, and guest/admin control visibility.');
}

if(import.meta.main){
 // The live directory provider also shares only completed values across Worker
 // requests. An unfinished fetch in one scope cannot poison another invocation.
 let release,started,calls=0;
 const gate=new Promise(resolve=>{release=resolve;}),ready=new Promise(resolve=>{started=resolve;});
 const provider=createEbirdLocations({apiKey:'fixture-key',fetcher:async()=>{if(++calls===1){started();await gate;}return Response.json([{code:'CO-GUV',name:'Guaviare'}]);}});
 const parent={id:'CO',kind:'country'},firstScope={},secondScope={};
 const abandoned=provider.read('regions',parent,{scope:firstScope});await ready;
 let timer;
 try{
  const next=await Promise.race([provider.read('regions',parent,{scope:secondScope}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Directory request waited on another scope')),1500);})]);
  assert.equal(next.rows[0].id,'CO-GUV');assert.equal(calls,2);
 }finally{clearTimeout(timer);release();await abandoned;}
 assert.equal((await provider.read('regions',parent,{scope:{}})).fromCache,true);assert.equal(calls,2);
 console.log('Passed directory request isolation after abandoned fetch and completed metadata reuse across scopes.');
}

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {resolveDataProvenance,dataProvenanceMarkup} from './scripts/data-provenance.mjs';
import {compileServingRelease} from './scripts/serving-release.mjs';
import application from './dist/server/index.js';
import {syntheticServing} from './scripts/serving-test-fixtures.mjs';
const registry=JSON.parse(await fs.readFile('worker/seasonal-packages.json','utf8')),config=JSON.parse(await fs.readFile('data/data-provenance.json','utf8'));
const current=resolveDataProvenance(registry,config);
assert.deepEqual(current.ebdSources,[{id:'relSep2026',releaseMonth:'2026-09'}]);
assert.deepEqual(current.geographies.map(g=>g.geography),['CO','US-NC']);
assert.deepEqual(JSON.parse(await fs.readFile('dist/data-provenance.json','utf8')),current);
const served=await application.fetch(new Request('https://quiz.example/data-provenance.json'),{});assert.equal(served.status,200);assert.deepEqual(await served.json(),current);
const missing=structuredClone(registry);missing.packages[0].package.revision='unknown';assert.throws(()=>resolveDataProvenance(missing,config),/Missing EBD source/);
const mixed=structuredClone(registry);mixed.packages[0].package.release='relMar2027';
assert.throws(()=>resolveDataProvenance(mixed,config),/Missing EBD source/);
const next=structuredClone(config);next.ebdSources.relMar2027={releaseMonth:'2027-03'};
assert.equal(resolveDataProvenance(mixed,next).ebdSources.length,2);
const bad=structuredClone(next);bad.ebdSources.relMar2027.releaseMonth='2027-99';assert.throws(()=>resolveDataProvenance(mixed,bad),/Invalid EBD release month/);
for(const language of ['en','es-CO']){
 const resources={common:JSON.parse(await fs.readFile('locales/'+language+'/common.json','utf8'))};
 const markup=dataProvenanceMarkup(current,language,resources);
 assert.ok(markup.includes('datetime="2026-09"'));assert.ok(markup.includes('data-ebd-release="relSep2026"'));
 assert.ok(markup.includes(language==='en'?'September 2026':'septiembre de 2026'));
 for(const name of ['index','play','explore','invite','review','metrics','releases']){
  const html=await fs.readFile('dist/'+name+(language==='en'?'':'.'+language)+'.html','utf8');
  assert.ok(html.includes(markup),name+' has localized source provenance');
 }
}
const fixture=await syntheticServing();try{
 for(const p of fixture.originals)p.package.release='relSep2026';
 const compiled=await compileServingRelease(fixture.originals,{objects:fixture.objects});
 assert.ok(compiled.packages.every(p=>p.package.release==='relSep2026'));
 assert.equal(resolveDataProvenance(compiled,{...config,legacyPackages:{}}).ebdSources[0].id,'relSep2026');
}finally{await fs.rm(fixture.objects,{recursive:true,force:true});}
console.log('Passed source provenance: installed package identity, pinned legacy provenance, mixed EBD releases, missing-source failure, localized footers and compiler preservation.');

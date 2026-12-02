// Public, nonsecret dataset identity, versioned independently of application semver.
import assert from 'node:assert/strict';
export function resolveDataProvenance(registry,config){
 assert.equal(config.schema,'aviquiz-data-provenance-config-v1','Unsupported data provenance configuration');
 const geographies=registry.packages.map(({package:p})=>{
  // Legacy v1 registries dropped the source release. Pin their immutable package
  // revisions explicitly; never guess a date for an unfamiliar package.
  const id=p.release||config.legacyPackages?.[p.revision],source=config.ebdSources?.[id];
  assert.ok(typeof id==='string'&&source,'Missing EBD source provenance for '+p.geography);
  assert.match(source.releaseMonth,/^\d{4}-(0[1-9]|1[0-2])$/,'Invalid EBD release month');
  return {geography:p.geography,ebdRelease:id};
 }).sort((a,b)=>a.geography.localeCompare(b.geography));
 const ids=[...new Set(geographies.map(g=>g.ebdRelease))].sort();
 assert.ok(ids.length,'No installed data source');
 return {schema:'aviquiz-data-provenance-v1',servingRevision:registry.revision,ebdSources:ids.map(id=>({id,releaseMonth:config.ebdSources[id].releaseMonth})),geographies};
}
const escape=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function dataProvenanceMarkup(provenance,language,resources){
 const message=key=>{const value=resources.common?.[key];assert.equal(typeof value,'string','Missing provenance message: '+key);return escape(value);};
 const dates=provenance.ebdSources.map(s=>'<time datetime="'+escape(s.releaseMonth)+'" data-ebd-release="'+escape(s.id)+'">'+escape(new Intl.DateTimeFormat(language,{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(s.releaseMonth+'-01T00:00:00Z')))+'</time>').join(', ');
 return '<details class="data-provenance"><summary>'+message('dataSourceSummary').replace('{{versions}}',dates)+'</summary><p>'+message('taxonomySourceNote')+'</p></details>';
}

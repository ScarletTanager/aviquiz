import assert from 'node:assert/strict';
import {mkdtemp,symlink,rm,writeFile,chmod} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {remoteCleanup} from './server/remote-metrics-maintenance.mjs';
import {metricsApi} from './worker/metrics.mjs';
const key='a'.repeat(43),url='https://example.org/api/metrics/maintenance',env={METRICS_MAINTENANCE_KEY:key};
const call=(headers={},method='POST',body='{}',suffix='')=>metricsApi(new Request(url+suffix,{method,headers:{'content-type':'application/json',...headers},...(method==='POST'?{body}:{})}),env);
assert.equal((await call()).status,403);
assert.equal((await call({'x-aviquiz-maintenance-key':'b'.repeat(43)})).status,403);
assert.equal((await call({},'GET')).status,405);
assert.equal((await call({'x-aviquiz-maintenance-key':key},'POST','{}','?database=prod')).status,400);
assert.equal((await call({'x-aviquiz-maintenance-key':key},'POST','{"report":true}')).status,400);
const config={origin:'https://sandy-colombia-bird-quiz.scarlet-tanager.chatgpt.site',maintenanceKey:key,siteServiceToken:'test-service-token'};
let calls=0;
const fetcher=async(url,opts)=>{calls++;assert.equal(url,config.origin+'/api/metrics/maintenance');assert.equal(opts.redirect,'error');assert.equal(opts.body,'{}');assert.equal(opts.headers['x-aviquiz-maintenance-key'],key);return Response.json({cleaned:true,deleted:4});};
assert.equal((await remoteCleanup(config,{fetcher})).deleted,4);
await assert.rejects(remoteCleanup({...config,origin:'https://aviquiz.org'},{fetcher}));assert.equal(calls,1);
await assert.rejects(remoteCleanup(config,{fetcher:async()=>new Response('private provider body',{status:403})}));
await assert.rejects(remoteCleanup(config,{fetcher:async()=>Response.json({cleaned:true,deleted:-1})}));
// systemd invokes the runner through the versioned current symlink.
const root=await mkdtemp(join(tmpdir(),'aviquiz-maintenance-'));
try{await symlink(resolve('server/remote-metrics-maintenance.mjs'),join(root,'runner.mjs'));const child=spawnSync(process.execPath,[join(root,'runner.mjs')],{encoding:'utf8'});assert.equal(child.status,1);assert.match(child.stderr,/AQ-METRICS-003/);
 const configPath=join(root,'credential');await writeFile(configPath,'{}',{mode:0o440});const readOnly=spawnSync(process.execPath,[join(root,'runner.mjs'),configPath],{encoding:'utf8'});assert.equal(JSON.parse(readOnly.stderr).reason,'configuration');
 await chmod(configPath,0o644);const publicFile=spawnSync(process.execPath,[join(root,'runner.mjs'),configPath],{encoding:'utf8'});assert.equal(JSON.parse(publicFile.stderr).reason,'file_permissions');}finally{await rm(root,{recursive:true,force:true});}
console.log('Metrics maintenance authorization and remote runner checks passed.');

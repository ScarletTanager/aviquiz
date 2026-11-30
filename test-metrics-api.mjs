import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {metricsApi,metricsReport,collectMetrics,maintainMetrics} from './worker/metrics.mjs';
import {accountService} from './worker/accounts.mjs';
import {createDatabase} from './server/database/index.mjs';
import {migrateDatabase} from './server/database/migrate.mjs';
const DAY=86400000;
export async function runMetricsTests(db){
 const now=Date.UTC(2026,10,30,12),visitor={id:crypto.randomUUID(),created:now-20*DAY},origin='https://quiz.example';
 const env={DB:db,DB_DRIVER:db.dialect,METRICS_ENABLED:'true'};
 const body=events=>({schema:1,consent:2,visitor,events});
 const call=(payload,extra={})=>metricsApi(new Request(origin+'/api/metrics/collect',{method:'POST',headers:{origin,'content-type':'application/json',...extra},body:JSON.stringify(payload)}),env,{now});
 const visit=at=>({id:crypto.randomUUID(),type:'visit',at});
 const quiz=crypto.randomUUID(),at=now-DAY;
 const start={id:quiz+'/start',type:'quiz.started',quiz,length:2,at};
 const question={id:quiz+'/q/1',type:'question.practiced',quiz,question:1,at};
 const finish={id:quiz+'/finish',type:'quiz.finished',quiz,at};
 assert.equal((await call(body([visit(at),start]))).status,200);
 assert.equal((await call(body([question,finish]))).status,200);
 assert.equal((await call(body([question,finish]))).status,200);
 let report=await metricsReport(db,7,now);assert.equal(report.totals.starts,1);assert.equal(report.totals.completed,1);assert.equal(report.totals.questions,1);assert.equal(report.totals.visitors,1);assert.equal(report.totals.practitioners,1);
 assert.equal(report.series.length,7);assert.equal(report.endExclusive,'2026-11-30');
 // One profile on two dates is still one period visitor, never a sum of daily uniques.
 await call(body([visit(now-DAY+1000)]));
 const future=now+DAY;await collectMetrics(db,body([visit(now)]),{now});
 report=await metricsReport(db,7,future);assert.equal(report.totals.visitors,1);assert.equal(report.series.reduce((n,r)=>n+r.visitors,0),2);
 // Replay under concurrency does not inflate counts.
 const other=crypto.randomUUID(),otherStart={...start,id:other+'/start',quiz:other};
 await Promise.all([call(body([otherStart])),call(body([otherStart]))]);
 report=await metricsReport(db,30,now);assert.equal(report.totals.starts,2);
 const skipFinish={id:other+'/finish',type:'quiz.finished',quiz:other,at};await call(body([skipFinish]));
 report=await metricsReport(db,30,now);assert.equal(report.totals.finishes,2);assert.equal(report.totals.completed,1);
 // Unknown fields and identifiers are rejected before persistence.
 assert.equal((await call({...body([visit(at)]),email:'private@example.org'})).status,400);
 assert.equal((await call(body([{...question,answer:'secret',correct:true}]))).status,400);
 assert.equal((await call({...body([visit(at)]),consent:1})).status,400);
 assert.equal((await call(body([visit(now-2*DAY)])) ).status,400);
 assert.equal((await call(body([visit(at)]),{origin:'https://evil.example'})).status,403);
 assert.equal((await metricsApi(new Request(origin+'/api/metrics/collect',{method:'POST'}),{...env,METRICS_ENABLED:'false'})).status,200);
 // All effects in a batch roll back on a conflicting canonical event.
 const before=await metricsReport(db,30,now),newStart={...start,quiz:crypto.randomUUID()};newStart.id=newStart.quiz+'/start';
 const conflict=await call(body([newStart,{...question,at:at+1}]));assert.equal(conflict.status,409);
 assert.deepEqual((await metricsReport(db,30,now)).totals,before.totals);
 const service=accountService(db),prefix=crypto.randomUUID();
 const claims=[0,1,2].map(i=>({issuer:'https://metrics.example',subject:prefix+i,email:'metrics'+i+'@example.org',emailVerified:true}));
 const users=[];for(const c of claims)users.push(await service.registerVerifiedUser(c));
 await db.prepare('INSERT INTO app_grants(user_id,permission) VALUES (?,?)').bind(users[0],'system.admin').run();
 await service.setGrant(users[0],users[2],'metrics.view',true);
 const view=(actor,query='days=30')=>metricsApi(new Request(origin+'/api/metrics/report?'+query),env,{now,verifyIdentity:async()=>actor===null?null:claims[actor]});
 assert.equal((await view(null)).status,401);assert.equal((await view(1)).status,403);assert.equal((await view(0)).status,200);assert.equal((await view(2)).status,200);
 await service.setGrant(users[0],users[2],'metrics.view',false);assert.equal((await view(2)).status,403);
 assert.equal((await view(0,'days=999')).status,400);assert.equal((await view(0,'days=7&visitor=x')).status,400);
 const visible=await (await view(0)).text();assert.ok(!visible.includes(visitor.id)&&!visible.includes(users[0])&&!visible.includes('email'));
 await db.prepare("UPDATE app_users SET status='disabled' WHERE id=?").bind(users[0]).run();assert.equal((await view(0)).status,401);
 const maintenanceKey='k'.repeat(43);
 const response=await metricsApi(new Request(origin+'/api/metrics/maintenance',{method:'POST',headers:{'content-type':'application/json','x-aviquiz-maintenance-key':maintenanceKey},body:'{}'}),{...env,METRICS_ENABLED:'false',METRICS_MAINTENANCE_KEY:maintenanceKey},{now:now+121*DAY,verifyIdentity:()=>{throw Error('Maintenance must not resolve a user');}});
 assert.equal(response.status,200);const cleaned=await response.json();assert.equal(cleaned.cleaned,true);assert.ok(cleaned.deleted>0);

 assert.equal(Number((await db.prepare('SELECT COUNT(*) n FROM metrics_presence').first()).n),0);
 assert.equal(Number((await db.prepare('SELECT COUNT(*) n FROM metrics_quizzes').first()).n),0);
 assert.equal(Number((await db.prepare('SELECT COUNT(*) n FROM metrics_questions').first()).n),0);
 assert.equal(Number((await db.prepare('SELECT COUNT(*) n FROM metrics_receipts').first()).n),0);
 assert.ok(Number((await db.prepare('SELECT COUNT(*) n FROM metrics_totals').first()).n)>0);
 await maintainMetrics(env,{now:now+3*366*DAY});assert.equal(Number((await db.prepare('SELECT COUNT(*) n FROM metrics_totals').first()).n),0);
 console.log('Passed '+db.dialect+' metrics: exact distincts, consent/schema, optional collection, practice versus skips, idempotence/concurrency, atomic rollback, viewer grants/revocation, safe reports and retention.');
}
if(import.meta.main){
 const {DatabaseSync}=await import('node:sqlite');const legacy=new DatabaseSync(':memory:');legacy.exec('PRAGMA foreign_keys=ON;');
 for(const name of (await fs.readdir('drizzle')).filter(x=>/^000[0-5]_.*\.sql$/.test(x)).sort())legacy.exec(await fs.readFile('drizzle/'+name,'utf8'));
 legacy.exec("INSERT INTO app_users(id,email,created_at) VALUES ('legacy','fixture@example.org','2026-11-01');INSERT INTO app_grants VALUES ('legacy','system.admin');INSERT INTO app_grants VALUES ('legacy','users.invite');");
 legacy.exec(await fs.readFile('drizzle/0006_site_metrics.sql','utf8'));
 assert.deepEqual(legacy.prepare('SELECT permission FROM app_grants ORDER BY permission').all().map(x=>x.permission),['system.admin','users.invite']);legacy.close();
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'aviquiz-metrics-'));const cfg={DB_DRIVER:'sqlite',SQLITE_PATH:path.join(root,'db.sqlite')};await migrateDatabase(cfg);const db=await createDatabase(cfg);try{await runMetricsTests(db);}finally{await db.close();await fs.rm(root,{recursive:true,force:true});}}

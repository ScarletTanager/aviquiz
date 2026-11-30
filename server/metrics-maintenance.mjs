import {createDatabase} from './database/index.mjs';
import {maintainMetrics} from '../dist/server/index.js';
// Separate from user/account snapshot transfer; uses the normal protected runtime.
if(import.meta.main){let db;try{db=await createDatabase(process.env);await maintainMetrics({DB:db,DB_DRIVER:db.dialect});console.log(JSON.stringify({event:'metrics_cleanup_completed'}));}catch{console.error('AQ-METRICS-003: Metrics cleanup failed. Check migration, grants and database availability; no identifiers were logged.');process.exitCode=1;}finally{await db?.close();}}

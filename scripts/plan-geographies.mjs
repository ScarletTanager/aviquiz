// Generate a pinned, nonsecret geography update plan from explicit package paths.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {PLAN_SCHEMA,GEOGRAPHY_ID} from './geography-deployment.mjs';
import {validateServingManifest} from './serving-release.mjs';
const values={},packages=[];
for(let i=2;i<process.argv.length;i+=2){const flag=process.argv[i],value=process.argv[i+1];if(!value)throw Error('Option value required');if(flag==='--package')packages.push(path.resolve(value));else if(['--base-registry','--base-objects','--output'].includes(flag)&&!values[flag])values[flag]=path.resolve(value);else throw Error('Unknown or repeated option: '+flag);}
if(!packages.length||!values['--output']||!!values['--base-registry']!==!!values['--base-objects'])throw Error('Usage: node scripts/plan-geographies.mjs --package DIR [--package DIR] --output FILE [--base-registry FILE --base-objects DIR]');
const output=values['--output'],relative=file=>path.relative(path.dirname(output),file)||'.',plan={schema:PLAN_SCHEMA};
if(values['--base-registry']){const registry=validateServingManifest(JSON.parse(await fs.readFile(values['--base-registry'],'utf8')));plan.base={registry:relative(values['--base-registry']),objects:relative(values['--base-objects']),revision:registry.revision};}
plan.updates=[];
for(const folder of packages){const bytes=await fs.readFile(path.join(folder,'package.json')),pkg=JSON.parse(bytes);if(pkg.schema!=='aviquiz-seasonal-package-v1'||!GEOGRAPHY_ID.test(pkg.geography))throw Error('Invalid processing package metadata');if(plan.updates.some(p=>p.geography===pkg.geography))throw Error('Duplicate geography');plan.updates.push({geography:pkg.geography,package:relative(folder),packageSha256:createHash('sha256').update(bytes).digest('hex')});}
plan.updates.sort((a,b)=>a.geography.localeCompare(b.geography));
await fs.writeFile(output,JSON.stringify(plan,null,2)+'\n',{flag:'wx',mode:0o600});console.log(JSON.stringify({plan:output,updated:plan.updates.map(p=>p.geography),baseRevision:plan.base?.revision||null,activated:false}));

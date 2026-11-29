import {AppFault,retryRead,requestContext} from '../shared/diagnostics.mjs';
import {t} from '../dist/i18n.mjs';
// Server-only, fixed eBird metadata endpoints. No arbitrary URL/observation proxy.
export function createEbirdLocations({apiKey,fetcher=fetch,now=Date.now,store}={}){
  if(!apiKey)return null;
  const cache=new Map(),pending=new Map(),scopes=new WeakMap();let hour=0,requests=0,cooldown=0;
  async function read(kind,parent,{refresh=false,scope,diagnostics}={}){
    let stage='input-validation',httpStatus=null;const context=diagnostics||requestContext();
    try{
    const countries=kind==='countries'&&parent.id==='world';
    if(!countries&&!/^[A-Z]{2}(?:-[A-Za-z0-9]+){0,2}$/.test(parent.id))throw Error(t("server-ebird-locations:unsupported_region_7c4ff281"));
    const type=parent.kind==='country'?'subnational1':parent.kind==='subnational1'?'subnational2':null;
    if(kind==='regions'&&!type)return {rows:[],fetchedAt:null,fromCache:true};
    if(!['regions','hotspots','countries'].includes(kind))throw Error(t("server-ebird-locations:unsupported_lookup_b87c9ea8"));
    const key=kind+':'+parent.id;
    // Completed metadata and throttling state are reusable. Unfinished network
    // work must not cross Worker request lifetimes.
    let inflight=pending;if(scope){if(!scopes.has(scope))scopes.set(scope,new Map());inflight=scopes.get(scope);}
    stage='cache-read';
    const cached=cache.get(key)||await store?.get(key);
    if(cached&&(!Array.isArray(cached.rows)||cached.rows.length>25000||!cached.rows.every(row=>row&&typeof row.name==='string'&&row.name.length<=400&&row.name.trim()&&typeof row.id==='string'&&(kind==='hotspots'?/^L[0-9]+$/.test(row.id):countries?/^[A-Z]{2}$/.test(row.id):new RegExp('^'+parent.id+'-[A-Za-z0-9]+$').test(row.id)))||typeof cached.fetchedAt!=='string'||!Number.isFinite(Date.parse(cached.fetchedAt))))throw new AppFault('AQ-CACHE-001',{operation:'directory.cache.validation'});
    if(cached&&!refresh){cache.set(key,cached);return {...cached,fromCache:true};}
    if(inflight.has(key))return inflight.get(key);
    if(now()<cooldown)throw new AppFault('AQ-LOC-001',{operation:'directory.cooldown',details:{retryAfterSeconds:Math.min(86400,Math.max(1,Math.ceil((cooldown-now())/1000)))}});
    const bucket=Math.floor(now()/3600000);if(bucket!==hour){hour=bucket;requests=0;}
    if(requests>=60)throw new AppFault('AQ-LOC-001',{operation:'directory.quota',details:{retryAfterSeconds:Math.max(1,3600-Math.floor(now()%3600000/1000))}});
    const promise=(async()=>{
      const path=countries?'ref/region/list/country/world':kind==='regions'?`ref/region/list/${type}/${parent.id}`:`ref/hotspot/${parent.id}`;
      const value=await retryRead(async()=>{
      stage='upstream-fetch';
      if(requests>=60)throw new AppFault('AQ-LOC-001',{operation:'directory.quota',details:{retryAfterSeconds:Math.max(1,3600-Math.floor(now()%3600000/1000))}});requests++;
      // Workers does not implement redirect:'error'. Manual mode also keeps the
      // API key on this fixed host; non-2xx responses below are never followed.
      const response=await fetcher('https://api.ebird.org/v2/'+path+'?fmt=json',{headers:{'x-ebirdapitoken':apiKey},redirect:'manual',signal:AbortSignal.timeout(8000)});
      httpStatus=response.status;stage='upstream-response';
      if(response.status===429){const header=response.headers.get('retry-after');const retry=header?Number(header):NaN;const delay=Number.isFinite(retry)?retry*1000:Number.isFinite(Date.parse(header))?Date.parse(header)-now():60000;cooldown=now()+Math.max(30000,delay);throw new AppFault('AQ-LOC-001',{operation:'directory.cooldown',details:{upstreamStatus:429,retryAfterSeconds:Math.min(86400,Math.max(1,Math.ceil((cooldown-now())/1000)))}});}
      if(!response.ok)throw new AppFault([408,500,502,503,504].includes(response.status)?'AQ-LOC-002':'AQ-LOC-003',{operation:'directory.upstream',details:{upstreamStatus:response.status}});
      const reader=response.body.getReader();let size=0,parts=[];
      while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>3*1024*1024){await reader.cancel();throw new AppFault('AQ-LOC-003',{operation:'directory.response_limit'});}parts.push(value);}
      const bytes=new Uint8Array(size);let offset=0;for(const p of parts){bytes.set(p,offset);offset+=p.length;}
      stage='response-validation';
      let values;try{values=JSON.parse(new TextDecoder().decode(bytes));}catch(cause){throw new AppFault('AQ-LOC-003',{cause,operation:'directory.response_validation'});}if(!Array.isArray(values)||values.length>25000)throw new AppFault('AQ-LOC-003',{operation:'directory.response_validation'});
      stage='response-validation';
      const rows=values.map(value=>kind!=='hotspots'?{id:value.code,name:value.name,kind:countries?'country':type,parent:parent.id}:{id:value.locId,name:value.locName,kind:'hotspot',parent:parent.id,country:value.countryCode,subnational1:value.subnational1Code,subnational2:value.subnational2Code});
      if(rows.some(v=>typeof v.name!=='string'||v.name.length>400||!v.name.trim()||!(kind!=='hotspots'?(countries?/^[A-Z]{2}$/.test(v.id):new RegExp('^'+parent.id+'-[A-Za-z0-9]+$').test(v.id)):/^L\d+$/.test(v.id))))throw new AppFault('AQ-LOC-003',{operation:'directory.response_validation'});
      return {rows,fetchedAt:new Date(now()).toISOString()};
      },{context,fallback:'AQ-LOC-004',operation:'directory.upstream',details:{parent:parent.id,directoryType:kind}});
      stage='cache-write';await store?.put(key,value);if(!cache.has(key)&&cache.size>=200)cache.delete(cache.keys().next().value);cache.set(key,value);return {...value,fromCache:false};
    })();inflight.set(key,promise);try{return await promise;}finally{inflight.delete(key);}
    }catch(error){
     const code=stage==='cache-read'?'AQ-CACHE-001':stage==='cache-write'?'AQ-CACHE-002':stage==='response-validation'?'AQ-LOC-003':'AQ-LOC-004';
     const failure=error instanceof AppFault?error:new AppFault(code,{cause:error,operation:'directory.'+stage.replaceAll('-','_')});failure.locationStage=stage;failure.locationStatus=httpStatus;throw failure;
    }
  }
  return {read};
}

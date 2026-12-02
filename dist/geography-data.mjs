import {apiFailure} from './api-errors.mjs';
import {t} from './i18n.mjs';
import {geographyPool} from './geography-core.mjs';
let pilot;
export async function geographyQuiz({place,name,start,end,single=false,ancestors=[]},fetcher=fetch){
 const response=await fetcher('/api/geography/quiz?'+new URLSearchParams({place,from:start,to:end,single:String(single),family:'all'}));
 if(response.status!==404){let result;try{result=await response.json();}catch{throw apiFailure(response,null,t('common:requestRetry'));}if(!response.ok)throw apiFailure(response,result,t('common:requestRetry'));return result;}
 // The same limited legacy fallback used by /explore, only after an explicit 404.
 // Storage/provider failures must not become an empty or successful pilot list.
 pilot??=Promise.all(['/geography-seed.json','/route-pilot.json','/data.json'].map(async path=>{const r=await fetcher(path);if(!r.ok)throw Error(t('common:requestRetry'));return r.json();})).catch(error=>{pilot=null;throw error;});
 const [seed,catalog,data]=await pilot;
 const scope={id:place,name:name||place};
 const merged=new Map([...seed.nodes,...ancestors,scope].map(n=>[n.id,n]));
 // Preserve pilotIds and ancestry when the caller supplies only id/name.
 merged.set(place,{...seed.nodes.find(n=>n.id===place),...ancestors.find(n=>n.id===place),...scope});
 const result=geographyPool({scope:merged.get(place),nodes:[...merged.values()],catalog,birds:data.birds,start,end,single});
 return {...result,species:result.pool,pilot:true};
}

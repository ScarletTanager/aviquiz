import {tripMessage as tr} from './trip-messages.mjs';
import legacy from './trip-legacy-places.mjs';
import {calendarWindow} from './geography-core.mjs';
export const MAX_TRIP_STOPS=24;
export const EMPTY_TRIP={v:2,title:'',stops:[],single:false,extras:[]};
export function validateTrip(value){
 if(![1,2].includes(value?.v)||typeof value.title!=='string'||!value.title.trim()||value.title.length>60||/[\u0000-\u001f\u007f]/.test(value.title)||!Array.isArray(value.stops)||!value.stops.length||value.stops.length>MAX_TRIP_STOPS||typeof value.single!=='boolean'||!Array.isArray(value.extras)||value.extras.length>24)throw Error(tr('invalid'));
 const stops=value.stops.map(stop=>{
  const mapped=value.v===1?legacy[stop?.place]:null;
  if(value.v===1&&!mapped)throw Error(tr('invalid'));
  const place=mapped?.place||stop?.place,name=mapped?.name||stop?.name||place,trail=mapped?.trail||stop?.trail||[];
  if(typeof place!=='string'||!place||place.length>100||/[\u0000-\u0020\u007f]/.test(place)||typeof name!=='string'||name.length>2000||!Array.isArray(trail)||trail.length>8||trail.some(id=>typeof id!=='string'||id.length>100)||typeof stop.date!=='string'||!/^\d{4}-\d\d-\d\d$/.test(stop.date)||!Number.isFinite(Date.parse(stop.date))||new Date(stop.date).toISOString().slice(0,10)!==stop.date||stop.date.slice(0,4)<'1900')throw Error(tr('invalid'));
  return {place,name,date:stop.date,trail};
 });
 if(value.extras.some(x=>typeof x!=='string'||x.length>200))throw Error(tr('invalid'));
 return {v:2,title:value.title.trim(),stops,single:value.single,extras:[...new Set(value.extras)]};
}
export function decodeTrip(hash){const prefix=/^#(?:trip|route)=/.exec(hash);if(!prefix||hash.length>10000)throw Error(tr('invalid'));return validateTrip(JSON.parse(decodeURIComponent(hash.slice(prefix[0].length))));}
export function tripDateWindow(date){return calendarWindow(date,date);}
// Keep v2's ISO serialization for older clients; the leap-year anchor is not a
// trip year and is never displayed. Geography queries use the same convention.
export function nextTripDate(date){
 if(!date)return '';
 try{const {start}=tripDateWindow(date);const md=new Date(Date.parse(start)+86400000).toISOString().slice(5,10);return tripDateWindow(md).start;}catch{return '';}
}
// One row per species, retaining photos selected for each stop's own seasonal window.
export function mergeTripSpecies(results){
 const rows=new Map();
 for(const {stop,result}of results)for(const bird of result.species){
  const key=bird.id,current=rows.get(key)||{key,name:bird.name,bird:null,evidence:[],rank:bird.taxonOrder??Infinity};
  if(bird.photos.length){if(!current.bird)current.bird={...bird,photos:[]};const ids=new Set(current.bird.photos.map(p=>p.id));for(const p of bird.photos)if(!ids.has(p.id)){current.bird.photos.push(p);ids.add(p.id);}}
  if(!current.evidence.includes(stop.name))current.evidence.push(stop.name);rows.set(key,current);
 }
 return [...rows.values()].sort((a,b)=>a.rank-b.rank||a.name.localeCompare(b.name));
}

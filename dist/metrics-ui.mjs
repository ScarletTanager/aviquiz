import {accountFetch} from './auth-session.mjs';
import {t,locale} from './i18n.mjs';
import {apiFailure} from './api-errors.mjs';
const $=id=>document.getElementById(id),number=new Intl.NumberFormat(locale),date=new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeZone:'UTC'});
const label=key=>({visits:t('metrics:visits'),visitors:t('metrics:visitors'),practitioners:t('metrics:practitioners'),starts:t('metrics:starts'),completed:t('metrics:completed'),questions:t('metrics:questions')})[key];
let generation=0,charts=[],controller,timer;
const fields=['visits','visitors','practitioners','starts','completed','questions'];
function clear(){generation++;controller?.abort();charts.forEach(c=>c.destroy());charts=[];$('metrics-content').hidden=true;$('metrics-cards').replaceChildren();$('metrics-rows').replaceChildren();}
async function load(){
 clear();const gen=generation;controller=new AbortController();$('metrics-status').textContent=t('metrics:checking');
 try{
  const r=await accountFetch('/api/metrics/report?days='+$('metrics-period').value,{cache:'no-store',signal:controller.signal});
  if(gen!==generation)return;
  const data=await r.json();if(gen!==generation)return;
  if(!r.ok){if(r.status===401||r.status===403){$('metrics-status').textContent=(r.status===401?t('metrics:signIn'):t('metrics:denied'));return;}throw apiFailure(r,data,t('metrics:reportFailed'));}
  $('metrics-status').textContent='';$('metrics-range').textContent=t('metrics:range',{start:date.format(new Date(data.start+'T00:00:00Z')),end:date.format(new Date(Date.parse(data.endExclusive+'T00:00:00Z')-86400000))});
  $('metrics-coverage').textContent=data.firstObserved?t('metrics:availableSince',{date:date.format(new Date(data.firstObserved+'T00:00:00Z'))}):t('metrics:empty');
  for(const field of fields){const card=document.createElement('div'),title=document.createElement('dt'),value=document.createElement('dd');title.textContent=label(field);value.textContent=number.format(data.totals[field]);card.append(title,value);$('metrics-cards').append(card);}
  for(const row of data.series){const tr=document.createElement('tr');for(const value of [row.day,...fields.map(k=>row[k]),row.finishes]){const td=document.createElement('td');td.textContent=value===null?'—':typeof value==='number'?number.format(value):date.format(new Date(value+'T00:00:00Z'));tr.append(td);}$('metrics-rows').append(tr);}
  $('metrics-empty').hidden=!!data.firstObserved;$('metrics-content').hidden=false;$('metrics-chart-status').textContent='';
  try{
   const lib=await import('./chart.mjs');if(gen!==generation)return;
   const {Chart,LineController,LineElement,PointElement,CategoryScale,LinearScale,Legend,Tooltip}=lib;Chart.register(LineController,LineElement,PointElement,CategoryScale,LinearScale,Legend,Tooltip);
   for(const [id,keys]of [['metrics-practice',['starts','completed','questions']],['metrics-audience',['visitors','practitioners']]]){
    charts.push(new Chart($(id),{type:'line',data:{labels:data.series.map(r=>date.format(new Date(r.day+'T00:00:00Z'))),datasets:keys.map((key,i)=>({label:label(key),data:data.series.map(r=>r[key]),borderColor:['#23664d','#bf542e','#4f6585'][i],pointRadius:0,borderDash:i===1?[6,3]:i===2?[2,3]:[],borderWidth:2}))},options:{animation:false,responsive:true,scales:{y:{beginAtZero:true,ticks:{precision:0}}},plugins:{legend:{position:'bottom'}}}}));
   }
  }catch{if(gen===generation)$('metrics-chart-status').textContent=t('metrics:chartFailed');}
 }catch(error){if(gen===generation&&error.name!=='AbortError')$('metrics-status').textContent=error.message||t('metrics:reportFailed');}
}
$('metrics-period').addEventListener('change',()=>void load());$('metrics-refresh').addEventListener('click',()=>void load());
window.addEventListener('aviquiz-account-changed',()=>{clear();void load();});
window.addEventListener('focus',()=>void load());
window.addEventListener('pagehide',()=>{clear();clearInterval(timer);});
timer=setInterval(()=>{if(document.visibilityState==='visible')void load();},60000);
void load();

import {STATISTICS_CONSENT_KEY,RECENT_QUIZZES_KEY} from './statistics-history.mjs';
import {SITE_CONSENT_KEY,productMetrics} from './product-metrics.mjs';
const $=id=>document.getElementById(id),initialized=new WeakSet();
export function initializeStorageConsent(){
 const dialog=typeof document==='undefined'?null:$('statistics-consent');
 if(!dialog||initialized.has(dialog))return;
 initialized.add(dialog);
 const read=()=>{try{return JSON.parse(localStorage.getItem(SITE_CONSENT_KEY));}catch{return null;}};
 const sync=()=>{
  const choice=read();let prior;try{prior=localStorage.getItem(STATISTICS_CONSENT_KEY);}catch{}
  if($('consent-statistics'))$('consent-statistics').checked=(choice?.statistics||prior)==='allow';
  if($('consent-analytics'))$('consent-analytics').checked=choice?.analytics!=='decline';
 };
 const choose=(statistics,analytics)=>{
  const value={version:2,statistics,analytics};
  try{localStorage.setItem(STATISTICS_CONSENT_KEY,statistics);localStorage.setItem(SITE_CONSENT_KEY,JSON.stringify(value));if(statistics==='decline')localStorage.removeItem(RECENT_QUIZZES_KEY);}catch{}
  dialog.close();sync();window.dispatchEvent(new CustomEvent('aviquiz-statistics-consent',{detail:statistics}));window.dispatchEvent(new CustomEvent('aviquiz-site-consent',{detail:value}));
 };
 $('statistics-allow').addEventListener('click',()=>choose($('consent-statistics')?.checked?'allow':'decline',$('consent-analytics')?.checked?'allow':'decline'));
 $('statistics-decline').addEventListener('click',()=>choose('decline','decline'));
 dialog.addEventListener('cancel',event=>{event.preventDefault();if(read()?.version===2){dialog.close();sync();return;}let prior;try{prior=localStorage.getItem(STATISTICS_CONSENT_KEY);}catch{}choose(prior==='allow'?'allow':'decline','decline');});
 $('statistics-storage-details').addEventListener('click',()=>{if(!$('statistics-details').open)$('statistics-details').showModal();});
 const open=()=>{sync();if(!dialog.open)dialog.showModal();};
 $('privacy-settings')?.addEventListener('click',open);
 window.addEventListener('storage',e=>{if(e.key===SITE_CONSENT_KEY){sync();if(read()?.version===2&&dialog.open)dialog.close();}});
 sync();const choice=read();
 if(choice?.version!==2||!['allow','decline'].includes(choice.analytics)||!['allow','decline'].includes(choice.statistics))open();
 void productMetrics?.initialize();
}
initializeStorageConsent();

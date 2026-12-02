import {tripMessage as tr} from './trip-messages.mjs';
import {accountFetch} from './auth-session.mjs';
import {t,locale} from './i18n.mjs';
import {EMPTY_TRIP,MAX_TRIP_STOPS,validateTrip,decodeTrip,tripDateWindow,nextTripDate,mergeTripSpecies} from './trip-core.mjs';
import {geographyQuiz} from './geography-data.mjs';
import {routePhotoBirds} from './routes.mjs';

export async function createRouteEditor({birds,startQuiz}){
  const $=id=>document.getElementById(id);
  const make=(tag,text)=>{const el=document.createElement(tag);if(text!==undefined)el.textContent=text;return el;};
  let draft=structuredClone(EMPTY_TRIP), viewing=null, linkHash='', rows=[], problem='';
  const dateLabel=date=>new Intl.DateTimeFormat(locale,{month:'short',day:'numeric',timeZone:'UTC'}).format(new Date(tripDateWindow(date).start+'T00:00:00Z'));
  const storageKey='aviquiz.saved-trip.v1'; // gitleaks:allow -- Public browser storage key, not a credential.
  let account=null,known=false,savedTrips=[],editing=null,busy=false,sequence=0,opened='',actionError='',identityEpoch=0;
  const selected=new Set();
  function guestTrip(){try{const raw=localStorage.getItem(storageKey);return raw?validateTrip(JSON.parse(raw)):null;}catch{throw Error(tr('storageError'));}}
  async function request(path,options={}){
    const epoch=identityEpoch;
    const headers={'content-type':'application/json',...(account?{'x-trip-owner':account.userId}:{}),...options.headers};
    let response;try{response=await accountFetch(path,{...options,headers});}catch{throw Error(tr('unavailable'));}
    let data;try{data=await response.json();}catch{throw Error(tr('unavailable'));}
    if(options.method&&epoch!==identityEpoch)throw Error(tr('accountChanged'));
    if(!response.ok)throw Error(data.error||tr('unavailable'));return data;
  }
  function library(){
    $('trip-library').hidden=false;
    $('trip-library-help').textContent=tr(account?'memberHelp':'guestHelp');
    const host=$('trip-library-list');host.replaceChildren();
    $('trip-delete').hidden=$('trip-publish').hidden=!account;
    $('trip-delete').disabled=$('trip-publish').disabled=busy||!selected.size;
    $('trip-new').disabled=$('trip-retry').disabled=busy;
    if(!known){host.append(make('p',tr('accountUnknown')));return;}
    if(!account){
      const trip=guestTrip();if(!trip){host.append(make('p',tr('empty')));return;}
      host.append(make('h3',trip.title));const stops=make('ol');for(const stop of trip.stops)stops.append(make('li',`${stop.name||stop.place} · ${dateLabel(stop.date)}`));host.append(stops);
      host.append(button(tr('openGuest'),()=>{draft=structuredClone(trip);viewing=null;editing=null;linkHash='';opened='';history.replaceState(null,'','/trips');markChanged();render();}),button(tr('deleteGuest'),()=>run(async()=>{if(!confirm(tr('deleteConfirm')))return;localStorage.removeItem(storageKey);library();$('trip-library-status').textContent=tr('deleted');})));
      return;
    }
    if(!savedTrips.length){host.append(make('p',tr('empty')));return;}
    const wrapper=make('div');wrapper.className='route-table';const table=make('table');table.className='species-table';const head=make('thead'),hr=make('tr');
    for(const key of ['select','name','status','updated']){const th=make('th',key==='select'?'':tr(key));th.scope='col';hr.append(th);}head.append(hr);table.append(head);const body=make('tbody');
    for(const saved of savedTrips){
      const row=make('tr'),check=make('input');check.type='checkbox';check.checked=selected.has(saved.id);check.disabled=busy;check.setAttribute('aria-label',tr('select',{name:saved.trip.title}));
      check.addEventListener('change',()=>{if(check.checked)selected.add(saved.id);else selected.delete(saved.id);$('trip-delete').disabled=$('trip-publish').disabled=busy||!selected.size;});const cell=make('td'),selectLabel=make('label');selectLabel.className='trip-select-control';selectLabel.append(check);cell.append(selectLabel);const title=make('td');
      title.append(button(saved.trip.title,()=>{if(busy)return;editing=saved;draft=structuredClone(saved.trip);viewing=null;opened='';linkHash='';history.replaceState(null,'','/trips');problem='';render();}));
      row.append(cell,title,make('td',tr(saved.visibility)),make('td',new Date(saved.updatedAt).toLocaleString(locale)));body.append(row);
    }
    table.append(body);wrapper.append(table);host.append(wrapper);
  }
  async function loadLibrary(){
    const ticket=++sequence,prior=account?.userId;
    known=false;library();refresh();
    const next=await request('/api/account');if(ticket!==sequence)return;
    if(!['user','guest'].includes(next.kind))throw Error(tr('accountUnknown'));
    account=next.kind==='user'?next:null;
    let trips=[];if(account)trips=(await request('/api/trips')).trips.map(saved=>({...saved,trip:validateTrip(saved.trip)}));if(ticket!==sequence)return;
    if(prior!==account?.userId){editing=null;selected.clear();if(prior)$('trip-library-status').textContent=tr('accountChanged');}
    savedTrips=trips;showLinks(trips.filter(x=>x.visibility==='public'));selected.forEach(id=>{if(!trips.some(x=>x.id===id))selected.delete(id);});known=true;library();refresh();
  }
  async function run(action){if(busy)return;busy=true;actionError='';refresh();try{await action();}catch(error){actionError=error.message;}finally{busy=false;try{library();}catch(error){actionError=error.message;}refresh();}}
  function showLinks(trips){
    const host=$('trip-public-links');host.replaceChildren();if(!trips.length)return;host.append(make('h3',tr('savedLinks')));
    for(const saved of trips){const link=make('a',saved.trip.title);link.href=new URL('/trips#saved='+saved.id,location.origin).href;host.append(link,make('br'));}
  }
  async function save(visibility){
    if(!known)throw Error(tr('accountUnknown'));
    const trip=validateTrip(draft);
    if(!account){
      if(visibility==='public')throw Error(tr('signIn'));
      if(!confirm(tr('saveGuestConfirm')))return;
      try{localStorage.setItem(storageKey,JSON.stringify(trip));}catch{throw Error(tr('storageError'));}
      $('trip-library-status').textContent=tr('guestSaved');return;
    }
    if(!editing&&savedTrips.length>=10)throw Error(tr('limit'));
    if(!confirm(tr(visibility==='public'&&editing?.visibility!=='public'?'shareConfirm':'saveConfirm')))return;
    // Stable draft ID survives a failed network response; a retry cannot create a duplicate.
    editing??={id:crypto.randomUUID(),revision:0,visibility:'private'};
    const owner=account.userId;
    const {saved}=await request('/api/trips/'+editing.id,{method:'PUT',body:JSON.stringify({trip,revision:editing.revision,visibility:visibility||editing.visibility})});
    if(account?.userId!==owner){await loadLibrary();throw Error(tr('accountChanged'));}
    editing=saved;await loadLibrary();$('trip-library-status').textContent=tr('saved');
    if(saved.visibility==='public'){$('route-link-value').value=new URL('/trips#saved='+saved.id,location.origin).href;$('route-link').hidden=false;}
  }
  $('trip-save').addEventListener('click',()=>run(()=>save()));
  $('trip-private').addEventListener('click',()=>run(async()=>{if(!editing||!confirm(tr('privateConfirm')))return;const {saved}=await request('/api/trips/'+editing.id,{method:'PUT',body:JSON.stringify({trip:validateTrip(draft),revision:editing.revision,visibility:'private'})});editing=saved;markChanged();await loadLibrary();}));
  $('trip-retry').addEventListener('click',()=>run(loadLibrary));
  $('trip-new').addEventListener('click',()=>{if(busy)return;draft=structuredClone(EMPTY_TRIP);viewing=null;editing=null;opened='';linkHash='';history.replaceState(null,'','/trips');problem='';markChanged();render();});
  $('trip-back').addEventListener('click',()=>{history.pushState(null,'','/trips');open('');});
  $('trip-delete').addEventListener('click',()=>run(async()=>{
    if(!selected.size||!confirm(tr('deleteConfirm')))return;
    try{for(const saved of savedTrips.filter(x=>selected.has(x.id))){await request('/api/trips/'+saved.id,{method:'DELETE',body:JSON.stringify({revision:saved.revision})});if(editing?.id===saved.id){editing=null;draft=structuredClone(EMPTY_TRIP);render();}}}finally{await loadLibrary();}
    $('trip-library-status').textContent=tr('deleted');showLinks([]);
  }));
  $('trip-publish').addEventListener('click',()=>run(async()=>{
    if(!selected.size||!confirm(tr('publishConfirm')))return;const published=[];
    try{for(const saved of savedTrips.filter(x=>selected.has(x.id))){if(saved.visibility==='public'){published.push(saved);continue;}const result=await request('/api/trips/'+saved.id,{method:'PUT',body:JSON.stringify({trip:saved.trip,revision:saved.revision,visibility:'public'})});published.push(result.saved);if(editing?.id===saved.id)editing=result.saved;}}finally{showLinks(published);await loadLibrary();}
    $('trip-library-status').textContent=tr('published');
  }));
  window.addEventListener('aviquiz-account-changed',()=>{identityEpoch++;sequence++;known=false;editing=null;selected.clear();showLinks([]);loadLibrary().catch(error=>{actionError=error.message;refresh();});});
  window.addEventListener('storage',event=>{if(event.key===storageKey&&!account)try{library();}catch(error){$('route-error').textContent=error.message;}});
  $('trip-quiz-scope').addEventListener('change',refresh);

  const current=()=>viewing||draft;
  const markChanged=()=>{actionError='';$('route-link').hidden=true;$('route-copy-status').textContent='';};
  let previewKey='',previewToken=0,previewTimer,previewLoading=false,previewError='',pickerIndex=null;
  const cache=new Map();
  const dialog=$('trip-location-dialog'),frame=$('trip-location-frame');
  $('trip-location-close').addEventListener('click',()=>dialog.close());
  dialog.addEventListener('close',()=>{frame.removeAttribute('src');pickerIndex=null;});
  window.addEventListener('message',event=>{
    if(event.origin!==location.origin||event.source!==frame.contentWindow||event.data?.type!=='aviquiz-trip-location'||pickerIndex===null||!dialog.open)return;
    const selected=event.data.location,stop=draft.stops[pickerIndex];if(!stop)return;
    // The same-origin picker supplies canonical shared metadata. Server saves
    // independently resolve it again; browser messages never authorize writes.
    if(typeof selected?.place!=='string'||typeof selected.name!=='string'||!Array.isArray(selected.trail))return;
    Object.assign(stop,{place:selected.place,name:selected.name,trail:selected.trail});dialog.close();markChanged();render();
  });
  function chooseLocation(index){
    pickerIndex=index;const stop=draft.stops[index],range=stop.date?tripDateWindow(stop.date):tripDateWindow(new Date().toISOString().slice(0,10));
    const query=new URLSearchParams({picker:'trip',geo:stop.place||'world',from:range.start,to:range.end,trail:(stop.trail||[]).join(',')});
    frame.src='/explore?'+query;dialog.showModal();
  }
  function button(label,action){const b=make('button',label);b.type='button';b.className='text-button';b.addEventListener('click',action);return b;}
  async function collectPreview(trip,token){
    const results=new Array(trip.stops.length);let next=0;
    await Promise.all(Array.from({length:Math.min(2,trip.stops.length)},async()=>{
      while(next<trip.stops.length){const index=next++,stop=trip.stops[index],range=tripDateWindow(stop.date),key=JSON.stringify([stop.place,range,trip.single]);
        let result=cache.get(key);
        if(!result){result=await geographyQuiz({place:stop.place,name:stop.name,start:range.start,end:range.end,single:trip.single});if(token!==previewToken)return;if(cache.size>=8)cache.delete(cache.keys().next().value);cache.set(key,result);}
        results[index]={stop,result};
      }
    }));
    if(token!==previewToken)return;
    rows=mergeTripSpecies(results);
    // Preserve explicit study targets in older links; no separate site catalog.
    const extras=new Set(trip.extras.map(x=>x.toLowerCase())),known=new Set(rows.map(r=>r.bird?.id));
    for(const bird of routePhotoBirds(birds))if(extras.has(bird.scientificName?.toLowerCase())&&!known.has(bird.id)){rows.push({key:bird.id,name:bird.name,bird,evidence:[tr('legacyExtras')],rank:Infinity});known.add(bird.id);}
    previewLoading=false;refresh();
  }
  function refresh(){
    $('route-editor').inert=busy;$('route-content').setAttribute('aria-busy',String(busy));$('trip-quiz-scope').disabled=busy;
    let trip,ready=false,missing='';
    try{trip=validateTrip(current());ready=true;}catch{missing=t('route-ui:enter_a_trip_name_and_add_at_least_one_stop_2a5b6e53');}
    const scope=$('trip-quiz-scope').value;
    if(trip&&scope!=='')trip={...trip,stops:[trip.stops[Number(scope)]],extras:[]};
    const key=ready?JSON.stringify(trip):'';
    if(key!==previewKey){previewKey=key;rows=[];previewError='';clearTimeout(previewTimer);const token=++previewToken;previewLoading=ready;
      if(ready)previewTimer=setTimeout(()=>collectPreview(trip,token).catch(error=>{if(token!==previewToken)return;previewLoading=false;previewError=error.publicMessage||error.messageKey?error.message:t('common:requestRetry');refresh();}),150);
    }
    $('route-error').textContent=problem||actionError||previewError;
    const playable=rows.filter(r=>r.bird).length;
    $('route-preview-status').textContent=missing||(previewLoading?tr('loadingSpecies'):t('route-ui:species_in_this_list_with_macaulay_photos_in_aviquiz_d774dee7',{v0:rows.length,v1:playable}));
    $('route-start').disabled=!ready||!playable||busy||previewLoading||Boolean(previewError);
    $('route-share').disabled=!ready||!known||!account||busy;
    $('trip-save').disabled=!ready||!known||busy;
    $('trip-private').hidden=!account||editing?.visibility!=='public'||Boolean(viewing);$('trip-private').disabled=busy;
    $('route-questions').max=String(playable||1);if(playable&&Number($('route-questions').value)>playable)$('route-questions').value=String(playable);
    $('trip-species-retry').hidden=!previewError;
    const fragment=document.createDocumentFragment();
    for(const row of rows){const tr=make('tr'),label=make('td',row.name);if(row.bird){const scientific=make('span',row.bird.scientificName);scientific.className='species-scientific';label.append(scientific);}tr.append(label,make('td',row.evidence.join(' · ')),make('td',row.bird?t('route-ui:photo_ready_c0c59a7e'):t('route-ui:no_photo_yet_30eb89b3')));fragment.append(tr);}
    $('route-preview-rows').replaceChildren(fragment);
  }
  $('trip-species-retry').addEventListener('click',()=>{cache.clear();previewKey='';refresh();});
  function render(){
    const scope=$('trip-quiz-scope'),prior=scope.value;scope.replaceChildren();const all=make('option',tr('entire'));all.value='';scope.append(all);
    current().stops.forEach((stop,index)=>{const option=make('option',tr('stop',{number:index+1,name:stop.name||stop.place}));option.value=String(index);scope.append(option);});scope.value=[...scope.options].some(o=>o.value===prior)?prior:'';
    $('route-editor').hidden=Boolean(viewing);$('route-shared').hidden=!viewing;$('route-shared-title').textContent=viewing?.title||'';$('route-shared-tier').textContent=tr('sharedCoverage');
    const shared=$('route-shared-stops');shared.replaceChildren();if(viewing)for(const stop of viewing.stops)shared.append(make('li',`${stop.name||stop.place} · ${dateLabel(stop.date)}`));
    $('route-title').value=draft.title;$('route-single').checked=draft.single;
    const list=$('route-stops');list.replaceChildren();
    draft.stops.forEach((stop,index)=>{
      const fieldset=make('fieldset');fieldset.className='route-stop';fieldset.append(make('legend',t('route-ui:stop_1ac066d7',{v0:index+1})));
      const choose=button(stop.name||tr('chooseLocation'),()=>chooseLocation(index));choose.className='trip-choose-location secondary-button';fieldset.append(choose);
      const help=make('p',tr('locationHelp'));help.className='field-help';fieldset.append(help);
      const dates=make('fieldset');dates.className='trip-date-controls';dates.append(make('legend',t('route-ui:visit_date_a00dd80c')));
      const monthLabel=make('label',tr('month')),dayLabel=make('label',tr('day')),month=make('select'),day=make('select');month.className='trip-date-month';day.className='trip-date-day';month.required=day.required=true;
      function placeholder(select){const option=make('option','—');option.value='';option.disabled=true;select.append(option);}
      placeholder(month);for(let i=1;i<=12;i++){const option=make('option',new Intl.DateTimeFormat(locale,{month:'long',timeZone:'UTC'}).format(new Date(Date.UTC(2000,i-1,1))));option.value=String(i);month.append(option);}
      const md=stop.date?.slice(-5)||'';month.value=md?String(Number(md.slice(0,2))):'';
      function days(value){day.replaceChildren();placeholder(day);const last=month.value?new Date(Date.UTC(2000,Number(month.value),0)).getUTCDate():31;for(let i=1;i<=last;i++){const option=make('option',String(i));option.value=String(i);day.append(option);}day.value=value?String(Math.min(Number(value),last)):'';}
      days(md?Number(md.slice(3)):'');monthLabel.append(month);dayLabel.append(day);dates.append(monthLabel,dayLabel);fieldset.append(dates);
      function changed(){stop.date=month.value&&day.value?tripDateWindow(String(month.value).padStart(2,'0')+'-'+String(day.value).padStart(2,'0')).start:'';markChanged();refresh();}
      month.addEventListener('change',()=>{days(day.value);changed();});day.addEventListener('change',changed);
      const actions=make('div');actions.className='route-actions';
      if(index>0)actions.append(button(t('route-ui:move_up_c66feb5e'),()=>{[draft.stops[index-1],draft.stops[index]]=[stop,draft.stops[index-1]];markChanged();render();}));
      actions.append(button(t('route-ui:remove_stop_1aebc4a1'),()=>{draft.stops.splice(index,1);markChanged();render();}));fieldset.append(actions);list.append(fieldset);
    });
    $('route-add-stop').disabled=draft.stops.length>=MAX_TRIP_STOPS;refresh();
  }
  $('route-title').addEventListener('input',e=>{draft.title=e.target.value;markChanged();refresh();});
  $('route-single').addEventListener('change',e=>{draft.single=e.target.checked;markChanged();refresh();});
  $('route-add-stop').addEventListener('click',()=>{
    if(draft.stops.length>=MAX_TRIP_STOPS)return;
    draft.stops.push({place:'',name:'',trail:[],date:nextTripDate(draft.stops.at(-1)?.date)});markChanged();render();$('route-stops').lastElementChild?.querySelector('button')?.focus();
  });
  $('route-copy-edit').addEventListener('click',()=>{
    editing=null;draft=structuredClone(viewing);viewing=null;linkHash='';opened='';history.pushState(null,'','/trips');markChanged();render();$('route-title').focus();
  });
  $('route-share').addEventListener('click',()=>run(()=>save('public')));
  $('route-copy-link').addEventListener('click',async()=>{
    try{await navigator.clipboard.writeText($('route-link-value').value);$('route-copy-status').textContent=t("route-ui:link_copied_71af38a2");}
    catch{$('route-link-value').select();$('route-copy-status').textContent=t("route-ui:select_and_copy_the_link_from_the_field_aa296f59");}
  });
  $('route-quiz-form').addEventListener('submit',event=>{
    event.preventDefault();const pool=rows.filter(r=>r.bird).map(r=>r.bird),count=Number($('route-questions').value);
    if(!problem&&pool.length&&Number.isInteger(count)&&count>0&&count<=pool.length)startQuiz({title:validateTrip(current()).title+($('trip-quiz-scope').value===''?'':' · '+current().stops[Number($('trip-quiz-scope').value)].name),pool,count,hash:linkHash});
  });
  async function open(hash){
    if(opened===hash&&known){await loadLibrary();return;}opened=hash;
    await loadLibrary();
    if(hash.startsWith('#saved=')){
      const id=hash.slice(7);const {saved,owner}=await request('/api/trips/'+encodeURIComponent(id));
      editing=owner?saved:null;draft=owner?validateTrip(saved.trip):draft;viewing=owner?null:validateTrip(saved.trip);linkHash=hash;problem='';render();return;
    }
    viewing=null;linkHash='';problem='';markChanged();
    if(hash)try{viewing=decodeTrip(hash);linkHash=hash;}catch{problem=t("route-ui:this_trip_link_is_invalid_or_uses_an_unsupported_place_95827417");}
    if(problem){const warning=problem;problem='';render();$('route-error').textContent=warning;return;}
    if(!hash&&!account){const saved=guestTrip();if(saved)draft=structuredClone(saved);}
    render();
  }
  $('route-loading').hidden=true;$('route-content').hidden=false;
  return {open:async hash=>{try{await open(hash);}catch(error){opened=null;viewing=null;editing=null;draft=structuredClone(EMPTY_TRIP);render();$('route-start').disabled=true;$('route-error').textContent=error.message;}}};
}

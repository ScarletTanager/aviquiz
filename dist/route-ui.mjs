import {tripMessage as tr} from './trip-messages.mjs';
import {accountFetch} from './auth-session.mjs';
import {t,locale} from './i18n.mjs';
import {CURATED_TARGETS,DEFAULT_ROUTE,MAX_ROUTE_STOPS,decodeRoute,nextVisitDate,routeCandidates,validateRoute} from './routes.mjs';

export async function createRouteEditor({birds,startQuiz}){
  const $=id=>document.getElementById(id);
  const response=await fetch('/route-pilot.json');
  if(!response.ok)throw Error(t("route-ui:pilot_data_is_unavailable_try_reloading_this_page_795feb8f"));
  const catalog=await response.json();
  const make=(tag,text)=>{const el=document.createElement(tag);if(text!==undefined)el.textContent=text;return el;};
  const placeById=new Map(catalog.places.map(p=>[p.id,p]));
  let draft=structuredClone(DEFAULT_ROUTE), viewing=null, linkHash='', rows=[], problem='';
  const storageKey='aviquiz.saved-trip.v1'; // gitleaks:allow -- Public browser storage key, not a credential.
  let account=null,known=false,savedTrips=[],editing=null,busy=false,sequence=0,opened='',actionError='',identityEpoch=0;
  const selected=new Set();
  function guestTrip(){try{const raw=localStorage.getItem(storageKey);return raw?validateRoute(JSON.parse(raw),catalog):null;}catch{throw Error(tr('storageError'));}}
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
      host.append(make('h3',trip.title));const stops=make('ol');for(const stop of trip.stops)stops.append(make('li',`${placeById.get(stop.place).name} · ${stop.date}`));host.append(stops);
      host.append(button(tr('openGuest'),()=>{draft=structuredClone(trip);viewing=null;editing=null;linkHash='';opened='';history.replaceState(null,'','/trips');markChanged();render();}),button(tr('deleteGuest'),()=>run(async()=>{if(!confirm(tr('deleteConfirm')))return;localStorage.removeItem(storageKey);library();$('trip-library-status').textContent=tr('deleted');})));
      return;
    }
    if(!savedTrips.length){host.append(make('p',tr('empty')));return;}
    const wrapper=make('div');wrapper.className='route-table';const table=make('table');table.className='species-table';const head=make('thead'),hr=make('tr');
    for(const key of ['select','name','status','updated']){const th=make('th',key==='select'?'':tr(key));th.scope='col';hr.append(th);}head.append(hr);table.append(head);const body=make('tbody');
    for(const saved of savedTrips){
      const row=make('tr'),check=make('input');check.type='checkbox';check.checked=selected.has(saved.id);check.disabled=busy;check.setAttribute('aria-label',tr('select',{name:saved.trip.title}));
      check.addEventListener('change',()=>{if(check.checked)selected.add(saved.id);else selected.delete(saved.id);$('trip-delete').disabled=$('trip-publish').disabled=busy||!selected.size;});const cell=make('td');cell.append(check);const title=make('td');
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
    let trips=[];if(account)trips=(await request('/api/trips')).trips;if(ticket!==sequence)return;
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
    const trip=validateRoute(draft,catalog);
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
  $('trip-private').addEventListener('click',()=>run(async()=>{if(!editing||!confirm(tr('privateConfirm')))return;const {saved}=await request('/api/trips/'+editing.id,{method:'PUT',body:JSON.stringify({trip:validateRoute(draft,catalog),revision:editing.revision,visibility:'private'})});editing=saved;markChanged();await loadLibrary();}));
  $('trip-retry').addEventListener('click',()=>run(loadLibrary));
  $('trip-new').addEventListener('click',()=>{if(busy)return;draft=structuredClone(DEFAULT_ROUTE);viewing=null;editing=null;opened='';linkHash='';history.replaceState(null,'','/trips');problem='';markChanged();render();});
  $('trip-back').addEventListener('click',()=>{history.pushState(null,'','/trips');open('');});
  $('trip-delete').addEventListener('click',()=>run(async()=>{
    if(!selected.size||!confirm(tr('deleteConfirm')))return;
    try{for(const saved of savedTrips.filter(x=>selected.has(x.id))){await request('/api/trips/'+saved.id,{method:'DELETE',body:JSON.stringify({revision:saved.revision})});if(editing?.id===saved.id){editing=null;draft=structuredClone(DEFAULT_ROUTE);render();}}}finally{await loadLibrary();}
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
  function coverageNote(place){
    const c=place.coverage;
    if(!c)return '';
    if(place.source==='trip-checklists')return t("route-ui:trip_report_only_no_seasonal_reporting_rate_842e62b3", {v0:(c.checklists),v1:(t("common:checklistNoun",{count:c.checklists}))});
    const outings=t("common:eligibleOutings",{count:c.outings});
    const month=new Intl.DateTimeFormat(locale,{month:'long',timeZone:'UTC'}).format(new Date(`2000-${place.start}T00:00:00Z`));
    const seasons=t("common:sampledMonths",{count:c.seasons,month});
    return t("route-ui:across_b60b7a03", {v0:(outings),v1:(seasons),v2:(c.seasons===1?t("route-ui:include_species_reported_in_only_one_season_to_use_this_683042a0"):'')});
  }
  function button(label,action){const b=make('button',label);b.type='button';b.className='text-button';b.addEventListener('click',action);return b;}
  function refresh(){
    $('route-editor').inert=busy;$('route-content').setAttribute('aria-busy',String(busy));$('trip-quiz-scope').disabled=busy;
    $('route-error').textContent=problem||actionError;
    rows=[];
    const {title,stops}=current();
    const missing=!title.trim()||!stops.length?t("route-ui:enter_a_trip_name_and_add_at_least_one_stop_2a5b6e53"):
      stops.some(s=>!s.place||!s.date)?t("route-ui:choose_a_place_and_visit_date_for_each_stop_3b5ca77c"):'';
    let ready=false;
    if(!problem&&!missing)try{const scope=$('trip-quiz-scope').value;const trip=scope===''?current():{...current(),stops:[current().stops[Number(scope)]],extras:[]};rows=routeCandidates(trip,catalog,birds);ready=true;}catch(e){$('route-error').textContent=e.message;}
    const playable=rows.filter(r=>r.bird).length;
    $('route-preview-status').textContent=missing||t("route-ui:species_in_this_list_with_macaulay_photos_in_aviquiz_d774dee7", {v0:(rows.length),v1:(playable)});
    $('route-start').disabled=!ready||!playable||busy;
    // A valid itinerary remains shareable even if its current quiz filters yield no birds.
    $('route-share').disabled=!ready||!known||!account||busy;
    $('trip-save').disabled=!ready||!known||busy;
    $('trip-private').hidden=!account||editing?.visibility!=='public'||Boolean(viewing);$('trip-private').disabled=busy;
    $('route-questions').max=String(playable||1);
    if(playable&&Number($('route-questions').value)>playable)$('route-questions').value=String(playable);
    const fragment=document.createDocumentFragment();
    for(const row of rows){
      const tr=make('tr');const label=make('td');label.append(make('strong',row.name),make('span',row.key));label.lastChild.className='species-scientific';
      const evidence=row.evidence.map(e=>`${placeById.get(e.place).name}: ${e.totalChecklists===undefined?t("route-ui:seasons_4b5768ed", {v0:(e.seasons),v1:(e.sampled)}):t("route-ui:trip_checklists_c15e180c", {v0:(e.checklists),v1:(e.totalChecklists)})}`);
      if(row.curated)evidence.push(t("route-ui:curated_practice_target_436ce30b"));
      tr.append(label,make('td',evidence.join(' · ')),make('td',row.bird?t("route-ui:photo_ready_c0c59a7e"):t("route-ui:no_photo_yet_30eb89b3")));fragment.append(tr);
    }
    $('route-preview-rows').replaceChildren(fragment);
  }
  function render(focusIndex=-1,focusField){
    const scope=$('trip-quiz-scope'),prior=scope.value;scope.replaceChildren();const all=make('option',tr('entire'));all.value='';scope.append(all);current().stops.forEach((stop,index)=>{if(!placeById.has(stop.place))return;const option=make('option',tr('stop',{number:index+1,name:placeById.get(stop.place).name}));option.value=String(index);scope.append(option);});scope.value=[...scope.options].some(o=>o.value===prior)?prior:'';
    $('route-editor').hidden=Boolean(viewing);
    $('route-shared').hidden=!viewing;
    $('route-shared-title').textContent=viewing?.title||'';
    const hasTripStop=viewing?.stops.some(s=>placeById.get(s.place).source==='trip-checklists');
    $('route-shared-tier').textContent=(viewing?.single?t("route-ui:includes_species_reported_in_only_one_season_which_may_7e7bb79b"):t("route-ui:recurring_species_plus_any_curated_targets_8f0c7dce"))+(hasTripStop?t("route-ui:also_includes_birds_from_the_trip_checklists_at_stops_w_86987b94"):'');
    const stops=$('route-shared-stops');stops.replaceChildren();
    if(viewing)for(const stop of viewing.stops){
      const place=placeById.get(stop.place);
      const item=make('li',`${place.name} · ${stop.date}`);
      const note=coverageNote(place);
      if(note){const p=make('p',note);p.className='field-help';item.append(p);}
      stops.append(item);
    }
    $('route-title').value=draft.title;$('route-single').checked=draft.single;
    const stopList=$('route-stops');stopList.replaceChildren();
    draft.stops.forEach((stop,index)=>{
      const fieldset=make('fieldset');fieldset.className='route-stop';fieldset.append(make('legend',t("route-ui:stop_1ac066d7", {v0:(index+1)})));
      const placeLabel=make('label',t("route-ui:place_e9463dcc")),select=make('select');
      const placeholder=make('option',t("route-ui:choose_a_place_69f5ed2f"));placeholder.value='';placeholder.disabled=true;select.append(placeholder);
      for(const place of catalog.places){const option=make('option',place.name);option.value=place.id;select.append(option);}
      select.value=stop.place;placeLabel.append(select);fieldset.append(placeLabel);
      const dateLabel=make('label',t("route-ui:visit_date_a00dd80c")),input=make('input');input.type='date';input.value=stop.date;dateLabel.append(input);fieldset.append(dateLabel);
      const place=placeById.get(stop.place);
      if(place){
        const windowNote=make('p',t("route-ui:study_window_to_each_year_062f4294", {v0:(place.start),v1:(place.end)}));windowNote.className='field-help';fieldset.append(windowNote);
        const note=coverageNote(place);
        if(note){const p=make('p',note);p.className='field-help';fieldset.append(p);}
      }
      select.addEventListener('change',()=>{
        stop.place=select.value;
        const {start,end}=placeById.get(stop.place);
        if(stop.date&&(stop.date.slice(5)<start||stop.date.slice(5)>end))stop.date=`${stop.date.slice(0,4)}-${start}`;
        markChanged();render(index,'date');
      });
      input.addEventListener('change',()=>{stop.date=input.value;markChanged();refresh();});
      const actions=make('div');actions.className='route-actions';
      if(index>0)actions.append(button(t("route-ui:move_up_c66feb5e"),()=>{[draft.stops[index-1],draft.stops[index]]=[stop,draft.stops[index-1]];markChanged();render();}));
      actions.append(button(t("route-ui:remove_stop_1aebc4a1"),()=>{draft.stops.splice(index,1);markChanged();render();}));
      fieldset.append(actions);stopList.append(fieldset);
      if(index===focusIndex)(focusField==='date'?input:select).focus();
    });
    $('route-add-stop').disabled=draft.stops.length>=MAX_ROUTE_STOPS;
    const extras=$('route-extras');extras.replaceChildren();
    for(const [key,name] of CURATED_TARGETS){
      const label=make('label');const input=make('input');input.type='checkbox';input.checked=draft.extras.includes(key);
      input.addEventListener('change',()=>{draft.extras=input.checked?[...draft.extras,key]:draft.extras.filter(x=>x!==key);markChanged();refresh();});
      label.append(input,make('span',name));extras.append(label);
    }
    refresh();
  }
  $('route-title').addEventListener('input',e=>{draft.title=e.target.value;markChanged();refresh();});
  $('route-single').addEventListener('change',e=>{draft.single=e.target.checked;markChanged();refresh();});
  $('route-add-stop').addEventListener('click',()=>{
    if(draft.stops.length>=MAX_ROUTE_STOPS)return;
    const previous=draft.stops.at(-1),date=nextVisitDate(previous?.date),md=date.slice(5);
    const fits=p=>md>=p.start&&md<=p.end;
    const unused=p=>!draft.stops.some(s=>s.place===p.id);
    const previousPlace=placeById.get(previous?.place);
    const sameGroup=p=>previousPlace?.group&&p.group===previousPlace.group;
    const place=previousPlace&&(catalog.places.find(p=>fits(p)&&unused(p)&&sameGroup(p))||catalog.places.find(p=>fits(p)&&unused(p))||catalog.places.find(fits)||previousPlace);
    draft.stops.push({place:place?.id||'',date});markChanged();render(draft.stops.length-1,'place');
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
    if(!problem&&pool.length&&Number.isInteger(count)&&count>0&&count<=pool.length)startQuiz({title:validateRoute(current(),catalog).title+($('trip-quiz-scope').value===''?'':' · '+placeById.get(current().stops[Number($('trip-quiz-scope').value)].place).name),pool,count,hash:linkHash});
  });
  async function open(hash){
    if(opened===hash&&known){await loadLibrary();return;}opened=hash;
    await loadLibrary();
    if(hash.startsWith('#saved=')){
      const id=hash.slice(7);const {saved,owner}=await request('/api/trips/'+encodeURIComponent(id));
      editing=owner?saved:null;draft=owner?structuredClone(saved.trip):draft;viewing=owner?null:saved.trip;linkHash=hash;problem='';render();return;
    }
    viewing=null;linkHash='';problem='';markChanged();
    if(hash)try{viewing=decodeRoute(hash,catalog);linkHash=hash;}catch{problem=t("route-ui:this_trip_link_is_invalid_or_uses_an_unsupported_place_95827417");}
    if(problem){const warning=problem;problem='';render();$('route-error').textContent=warning;return;}
    if(!hash&&!account){const saved=guestTrip();if(saved)draft=structuredClone(saved);}
    render();
  }
  $('route-loading').hidden=true;$('route-content').hidden=false;
  return {open:async hash=>{try{await open(hash);}catch(error){opened=null;viewing=null;editing=null;draft=structuredClone(DEFAULT_ROUTE);render();$('route-start').disabled=true;$('route-error').textContent=error.message;}}};
}

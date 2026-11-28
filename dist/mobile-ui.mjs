// Responsive presentation only; never changes quiz state or stored statistics.
export function prefersManualAnswerFocus(view=window){
 return Boolean(view.matchMedia?.('(max-width: 760px), (any-pointer: coarse)')?.matches);
}
export function initializeMobileNavigation(doc=document,view=window){
 const toggle=doc.getElementById('navigation-toggle'),nav=doc.getElementById('main-navigation');
 if(!toggle||!nav||toggle.dataset.initialized)return;
 toggle.dataset.initialized='true';
 const compact=view.matchMedia('(max-width: 850px)'),header=toggle.closest('.site-header');
 let navigationFocus=null;
 doc.addEventListener('focusin',event=>{navigationFocus=nav.contains(event.target)?'nav':event.target===toggle?'toggle':null;});
 header.classList.add('navigation-ready');
 const close=()=>{toggle.setAttribute('aria-expanded','false');header.classList.remove('navigation-open');};
 const sync=()=>{
  // Restore focus before hiding the control that owns it on a breakpoint change.
  if(compact.matches)toggle.hidden=false;
  // CSS may already have hidden the old control and moved focus to body before
  // the media-query callback runs. Remember the last focused navigation owner.
  if(compact.matches&&(nav.contains(doc.activeElement)||navigationFocus==='nav'))toggle.focus({preventScroll:true});
  if(!compact.matches&&(doc.activeElement===toggle||navigationFocus==='toggle'))nav.querySelector('a')?.focus({preventScroll:true});
  toggle.hidden=!compact.matches;close();
 };
 toggle.addEventListener('click',()=>{const open=toggle.getAttribute('aria-expanded')!=='true';toggle.setAttribute('aria-expanded',String(open));header.classList.toggle('navigation-open',open);});
 nav.addEventListener('click',event=>{if(event.target.closest('a,button')&&compact.matches){toggle.focus({preventScroll:true});close();}});
 header.addEventListener('keydown',event=>{if(event.key==='Escape'&&toggle.getAttribute('aria-expanded')==='true'){event.preventDefault();close();toggle.focus({preventScroll:true});}});
 view.addEventListener('popstate',close);compact.addEventListener('change',sync);sync();
}

export function initializeMediaLifecycle(doc=document,view=window){
 const pause=()=>doc.querySelectorAll('audio').forEach(player=>player.pause());
 doc.addEventListener('visibilitychange',()=>{if(doc.visibilityState==='hidden')pause();});
 view.addEventListener('pagehide',pause);
 // Never resume playback on return. Explicit Play remains under user control.
 doc.addEventListener('play',event=>{
  if(event.target.tagName!=='AUDIO')return;
  if(doc.visibilityState==='hidden'){event.target.pause();return;}
  doc.querySelectorAll('audio').forEach(player=>{if(player!==event.target)player.pause();});
 },true);
}

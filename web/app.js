import {DAY,dayNumber,isoDate,toEgyptian,toGregorian,monthGrid,nativeNumber,monthLength,yearStart} from './calendar.js';
import {layoutForViewport,isKeyboardDrivenResize} from './responsive-layout.js';
import {LOCALES} from './locales.js';
import {WORDS} from './ui-words.js';
import {copy as uxCopy} from './ux-copy.mjs';
import {PreferenceQueue} from './preference-queue.mjs';
import {dueAlerts} from './foreground-alerts.mjs';
import {SEASONS,seasonForMonth,seasonName,gregorianText} from './calendar-presentation.mjs';
import {loadFestivalCatalog,festivalHitsForDay,festivalSourceName} from './festival-catalog.js';
import {editValues,emptyState,validateSchedulerData,createItem,updateSeriesItem,upsertItem,removeItem,itemsForDay,hiddenItemsForDay,ensureSavedItemVisible,revealSavedCalendars,searchItems,nextOccurrence,createCalendar,updateCalendar,removeCalendar,toggleCompleted,isCompleted,occurrenceStartForDay,excludeOccurrence} from './scheduler.js';
import {readRecord,writeRecord,requestPersistentStorage,recordRevision,StorageConflictError} from './storage.js';
import {showSchedulerRecovery} from './recovery.js';
import {openBackup} from './backup.js';
import {syncModalFocus} from './dialog-focus.mjs';
import {initKeyboard,syncKeyboard,closeKeyboard,primeEgyptianLexicon,primeCopticLexicon} from './keyboard.js';
import {timeEditorFields,openTimeEditor,updateTimeChoice,closeTimeEditor} from './time-editor.js';
import {inputClock,timeText,timeHtml,localMinutes,nowLineTop} from './clock.js';

// Single owner of #app. No observers, shadow views, patched DOM or legacy year board.
// Responsive UI is a CSS-only rearrangement of the SAME DOM and state.
// No user-agent checks, manual GUI setting, reload, or forced render on resize.
// A focused native keyboard's same-width height loss is not a GUI switch.
let lastStableLayoutViewport=null;
function syncResponsiveLayout(){
 if(typeof window==='undefined')return; // Node's DOM smoke fixture.
 const width=window.innerWidth,height=window.innerHeight;
 const active=document.activeElement;
 // Only touch-capable input can expose an on-screen keyboard. A desktop
 // window resized vertically while typing must still follow the breakpoints.
 const softKeyboardPossible=window.matchMedia?.('(any-pointer: coarse)').matches??false;
 const editing=softKeyboardPossible&&Boolean(active?.matches?.('input:not([type=checkbox]):not([type=radio]),textarea,[contenteditable="true"]'));
 if(isKeyboardDrivenResize(lastStableLayoutViewport,width,height,editing))return;
 document.documentElement.dataset.renpetLayout=layoutForViewport(width,height);
 lastStableLayoutViewport={width,height};
}
if(typeof window!=='undefined'){
 syncResponsiveLayout();
 window.addEventListener('resize',syncResponsiveLayout,{passive:true});
 window.addEventListener('orientationchange',syncResponsiveLayout,{passive:true});
}


const root=document.querySelector('#app');
const safe=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const today=()=>{const d=new Date();return dayNumber([d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-'));};
/* One ambient clock for Month, Day and Year. The landscape lighting follows
   the user's local time, not the scrolled Day timeline, while text stays opaque. */
const LIGHTING_POINTS=[
 [0,.75,.90],[5,.79,.91],[7,.96,.98],[12,1.06,1],
 [16,1,1.02],[18,.89,1.03],[20,.79,.94],[24,.75,.90]
];
function updateSceneLighting(){
 if(!prefs.dynamicLighting){
  // Off means normal, unfiltered seasonal artwork in every view.
  document.body.style.setProperty('--night-opacity','0');
  document.body.style.setProperty('--scene-brightness','1');
  document.body.style.setProperty('--scene-saturation','1');
  return;
 }
 const now=new Date();
 const hour=now.getHours()+now.getMinutes()/60;
 // The same local clock drives every view. Browsing another day or scrolling
 // its time ruler never changes the ambient light.
 const daylight=Math.max(0,Math.sin(Math.PI*(hour-5.5)/13));
 document.body.style.setProperty('--night-opacity',String((.52-.45*daylight).toFixed(3)));
 const index=LIGHTING_POINTS.findIndex((p,i)=>i<LIGHTING_POINTS.length-1&&hour>=p[0]&&hour<=LIGHTING_POINTS[i+1][0]);
 const first=LIGHTING_POINTS[Math.max(0,index)],last=LIGHTING_POINTS[Math.min(LIGHTING_POINTS.length-1,Math.max(0,index)+1)];
 const t=(hour-first[0])/(last[0]-first[0]||1);
 document.body.style.setProperty('--scene-brightness',String(first[1]+(last[1]-first[1])*t));
 document.body.style.setProperty('--scene-saturation',String(first[2]+(last[2]-first[2])*t));
}

let schedule=emptyState(),scheduleRevision=0,preferencesRevision=0;
let crowdedDayGroups=[];
const loadScheduler=()=>structuredClone(schedule);
async function saveScheduler(next){
 if(!validateSchedulerData(next))throw new Error('Invalid appointment data');
 try{
  await writeRecord('scheduler',next,scheduleRevision);
  scheduleRevision++;
  schedule=next;
  return true;
 }catch(error){
  console.error('Renpet could not save appointments',error);
  if(error instanceof StorageConflictError)
   feedback('تغيرت المواعيد في نافذة أخرى. احتُفظ بمسودتك ولم تُستبدل البيانات الأحدث.',{error:true});
  return false;
 }
}
let previousRenderKey=null;
let forceStreamJump=false;
let currentTimeTicker=null;
let lastRenderedToday=today();
// Existing installations keep dynamic lighting enabled until switched off.
let data=null,festivalCatalog={sources:[]},festivalLoadError=null,prefs={language:'ar',gregorian:true,dynamicLighting:true,showHolidays:true,weeks:{}},state={view:'month',focus:today(),panel:null,search:false,query:'',dialog:null,festivalDetail:null,crowdedGroup:null,revealItemId:null,saveNotice:false};

// Month is always the opening screen.
const lang=()=>prefs.language,T=()=>WORDS[lang()],N=n=>nativeNumber(n,lang());
const spoken=key=>T()[key];
const U=key=>uxCopy(lang(),key);
const week=()=>[7,10].includes(prefs.weeks[lang()])?prefs.weeks[lang()]:(lang()==='ar'?7:10);
const min=()=>dayNumber(data.min_date),max=()=>dayNumber(data.max_date),clamp=d=>Math.min(max(),Math.max(min(),d));
const supportedYear=y=>Number.isInteger(y)&&y>=toEgyptian(min()).year&&y<=toEgyptian(max()).year;
let offlineState='offlineLoading';
let preferenceWriter=null;
function feedback(message,{actions=[],error=false,duration=0}={}){
 const previous=document.querySelector('.app-feedback');previous?.dispatchEvent(new Event('dismiss'));previous?.remove();
 const box=document.createElement('section');box.className='app-feedback'+(error?' is-error':'');
 box.setAttribute('role',error?'alert':'status');
 const text=document.createElement('p');text.textContent=message;box.append(text);
 for(const action of actions){const button=document.createElement('button');button.type='button';button.textContent=action.label;
  button.addEventListener('click',()=>{box.remove();action.run?.();});box.append(button);}
 const close=document.createElement('button');close.type='button';close.textContent=U('close');close.addEventListener('click',()=>{box.dispatchEvent(new Event('dismiss'));box.remove();});box.append(close);
 document.body.append(box);
 if(error){box.tabIndex=-1;box.focus({preventScroll:true});}
 if(duration){let remaining=duration,started=null,timer;const pause=()=>{clearTimeout(timer);if(started!==null){remaining-=Date.now()-started;started=null;}};const resume=()=>{if(box.matches(':hover')||box.contains(document.activeElement))return;started=Date.now();timer=setTimeout(()=>box.remove(),Math.max(0,remaining));};box.addEventListener('pointerenter',pause);box.addEventListener('pointerleave',resume);box.addEventListener('focusin',pause);box.addEventListener('focusout',()=>queueMicrotask(resume));resume();}
 return box;
}
function confirmAction(message){
 return new Promise(resolve=>{
  const box=feedback(message,{actions:[{label:T().delete,run:()=>resolve(true)},{label:T().cancel,run:()=>resolve(false)}],error:true});
  box.addEventListener('dismiss',()=>resolve(false));
 });
}
const savePrefs=()=>{
 if(!preferenceWriter)preferenceWriter=new PreferenceQueue({initial:prefs,revision:preferencesRevision,
  read:async()=>{const value=await readRecord('preferences');return {value:value||{},revision:recordRevision('preferences')};},
  write:(value,revision)=>writeRecord('preferences',value,revision),isConflict:error=>error instanceof StorageConflictError,
  onConflict:({conflicts,local,remote})=>new Promise((resolve,reject)=>{
   const values=conflicts.map(({key})=>{const get=o=>key.split('.').reduce((at,k)=>at?.[k],o);return key+': '+JSON.stringify(get(local))+' / '+JSON.stringify(get(remote));}).join(' · ');
   const box=feedback(U('conflict')+' '+values,{error:true,actions:[{label:U('mine'),run:()=>resolve('local')},{label:U('theirs'),run:()=>{for(const {key} of conflicts){const parts=key.split('.'),leaf=parts.pop();let at=prefs,other=remote;for(const part of parts){at=at[part]??={};other=other?.[part];}at[leaf]=other?.[leaf];}render();resolve('remote');}}]});box.addEventListener('dismiss',()=>reject(new StorageConflictError('preferences')));
  })});
 const submitted=structuredClone(prefs);
 return preferenceWriter.enqueue(submitted).then(saved=>{
  let changed=false;
  const merge=(current,before,committed)=>{for(const [key,value] of Object.entries(committed||{})){
   if(value&&typeof value==='object'&&!Array.isArray(value)){current[key]??={};merge(current[key],before?.[key],value);}
   else if(JSON.stringify(current[key])===JSON.stringify(before?.[key])&&JSON.stringify(current[key])!==JSON.stringify(value)){current[key]=value;changed=true;}
  }};
  merge(prefs,submitted,saved);if(changed){render();syncKeyboard();}return saved;
 });
};
function formValues(form){
 const result={};
 for(const el of form.elements){if(!el.name||el.type==='radio'&&!el.checked)continue;result[el.name]=el.type==='checkbox'?el.checked:el.value;}
 return result;
}
const draftType=form=>form.classList.contains('occasion-editor')?'occasion':'standard';
function captureEditor(){
 const form=root.querySelector('#event-editor');
 if(!form||!state.dialog||form.dataset.dialogToken!==state.dialog.token)return;
 const type=draftType(form);state.dialog.drafts??={};
 state.dialog.drafts[type]={values:formValues(form),scroll:form.querySelector('.sheet-body')?.scrollTop||0,
  details:[...form.querySelectorAll('details')].map(el=>el.open),endTouched:form.dataset.endDateTouched,focusName:form.contains(document.activeElement)?document.activeElement.name:null,selection:[document.activeElement?.selectionStart,document.activeElement?.selectionEnd]};
}
function hydrateEditor(){
 const form=root.querySelector('#event-editor');if(!form||!state.dialog)return;
 form.dataset.dialogToken=state.dialog.token;
 const type=draftType(form),draft=state.dialog.drafts?.[type];
 if(draft){
  for(const [name,value] of Object.entries(draft.values)){
   if(name==='kind')continue;
   const el=form.elements.namedItem(name);if(!el)continue;
   if(el instanceof RadioNodeList){for(const radio of el)radio.checked=radio.value===value;}
   else if(el.type==='checkbox')el.checked=value;
   else {if(el.tagName==='SELECT'&&!Array.from(el.options).some(o=>o.value===value)){const option=new Option(N(Number(value)),value);el.add(option);}el.value=value;}
  }
  form.querySelectorAll('details').forEach((el,i)=>el.open=draft.details[i]??el.open);
  form.dataset.endDateTouched=draft.endTouched||'';
  form.querySelector('.sheet-body').scrollTop=draft.scroll;
  form.dataset.allDay=String(Boolean(form.elements.namedItem('allDay')?.checked));
  for(const name of ['start','end']){const value=form.elements.namedItem(name)?.value;if(value){const [h,m]=value.split(':').map(Number),button=form.querySelector('[data-time-open="'+name+'"]');if(button){button.innerHTML=timeHtml(h*60+m,lang());button.setAttribute('aria-label',T()[name]+' '+timeText(h*60+m,lang()));}}}
  if(draft.focusName){const active=form.elements.namedItem(draft.focusName);if(active?.focus){active.focus({preventScroll:true});if(draft.selection.every(Number.isInteger)&&active.setSelectionRange)try{active.setSelectionRange(...draft.selection);}catch{}}}
  const custom=form.querySelector('.custom-repeat');if(custom)custom.hidden=form.elements.namedItem('repeat').value!=='custom';
  const greg=form.querySelector('[data-occasion-greg]'),egyptian=form.querySelector('[data-occasion-egy]');
  if(greg)greg.hidden=form.elements.namedItem('occasionCalendar').value!=='gregorian';if(egyptian)egyptian.hidden=!greg.hidden;
 }
 state.dialog.initial??=JSON.stringify(formValues(form));
 syncRepeatEnd(form);
}
function editorDirty(){const form=root.querySelector('#event-editor');return Boolean(form&&state.dialog&&JSON.stringify(formValues(form))!==state.dialog.initial);}
function openEditor(details={}){
 captureEditor();closeKeyboard();
 const origin={view:state.view,focus:state.focus,panel:state.panel,search:state.search,query:state.query,crowdedGroup:state.crowdedGroup,
  mainScroll:root.querySelector('#main-content')?.scrollTop||0,panelScroll:root.querySelector('.ux-panel-body')?.scrollTop||0,itemId:details.id};
 state.panel=null;state.crowdedGroup=null;state.search=false;state.saveNotice=false;
 state.dialog={...details,origin,token:crypto.randomUUID()};render();
 if(document.documentElement.dataset.renpetLayout!=='phone'&&!details.preview)root.querySelector('[name="title"]')?.focus();
}
function finishEditor({saved=false,day,itemId}={}){
 const origin=state.dialog?.origin;closeKeyboard();state.dialog=null;suppressEditUntil=0;
 if(origin){state.view=origin.view;state.focus=saved?clamp(day):origin.focus;state.panel=origin.panel;state.search=origin.search;state.query=origin.query;state.crowdedGroup=origin.crowdedGroup;}
 else if(saved)state.focus=clamp(day);
 if(saved){state.revealItemId=itemId;state.saveNotice=true;state.saveNoticeUntil=Date.now()+3000;forceStreamJump=true;}
 render();
 if(origin){
  const body=root.querySelector('.ux-panel-body');if(body)body.scrollTop=origin.panelScroll;
  if(!saved){const main=root.querySelector('#main-content');if(main)main.scrollTop=origin.mainScroll;}
  const candidates=[...root.querySelectorAll('[data-edit],[data-crowded-edit]')];
  const target=candidates.find(el=>el.dataset.edit===(itemId||origin.itemId)||el.dataset.crowdedEdit===(itemId||origin.itemId))||root.querySelector('[data-panel-heading],.date.chosen,[data-new]');
  target?.focus({preventScroll:true});
 }
}
function discardChoice(){
 const form=root.querySelector('#event-editor');if(!form||form.querySelector('.draft-discard'))return;
 const box=document.createElement('div');box.className='draft-discard';box.setAttribute('role','alert');
 box.innerHTML='<p>'+safe(U('dirty'))+'</p><button type="button" data-keep-editing>'+safe(U('keepEditing'))+'</button><button type="button" data-discard-draft>'+safe(U('discard'))+'</button>';
 form.querySelector('.sheet-head').after(box);box.querySelector('button').focus();
}
let noticeTimer=null;
function syncSaveNotice(){
 clearTimeout(noticeTimer);
 const existing=document.querySelector('.save-confirmation'),remaining=(state.saveNoticeUntil||0)-Date.now();
 if(!state.saveNotice||remaining<=0){state.saveNotice=false;existing?.remove();return;}
 if(!existing){const notice=document.createElement('div');notice.className='save-confirmation';notice.setAttribute('role','status');notice.setAttribute('aria-live','polite');notice.textContent='✓ '+(lang()==='ar'?'تم حفظ الموعد':lang()==='cop'?'Ⲁϥⲥⲱⲛϩ':'𓏞 ✓');document.body.append(notice);}
 noticeTimer=setTimeout(()=>{state.saveNotice=false;document.querySelector('.save-confirmation')?.remove();},remaining);
}
function highlight(el){if(!el)return;el.classList.add('search-highlight');setTimeout(()=>el.classList.remove('search-highlight'),3000);}
function syncRepeatEnd(form){
 const mode=form?.elements.namedItem('repeatEnd')?.value;
 form?.querySelectorAll('[data-repeat-until]').forEach(el=>el.hidden=mode!=='onDate');
 form?.querySelectorAll('[data-repeat-count]').forEach(el=>el.hidden=mode!=='afterCount');
 let summary=form?.querySelector('.repeat-rule-summary');const section=form?.querySelector('.repeat-end');if(section&&!summary){summary=document.createElement('p');summary.className='repeat-rule-summary';summary.setAttribute('aria-live','polite');section.append(summary);}
 if(summary){const repeat=form.elements.namedItem('repeat')||form.elements.namedItem('occasionRepeat');const rule=repeat?.selectedOptions?.[0]?.textContent||T().repeat;let end=U(mode||'never');if(mode==='afterCount')end+=' · '+N(Number(form.elements.namedItem('repeatCount').value));if(mode==='onDate')end+=' · '+N(Number(form.elements.namedItem('untilEgyDay').value))+' '+monthName(Number(form.elements.namedItem('untilEgyMonth').value))+' '+N(Number(form.elements.namedItem('untilEgyYear').value));summary.textContent=rule+' · '+end;}
 if(section)section.hidden=['none'].includes(form.elements.namedItem('repeat')?.value||form.elements.namedItem('occasionRepeat')?.value);
}
function repeatEndFields(item){
 const end=item?.repeatEnd||{kind:'never'},until=end.untilDay??item?.startDay??state.focus;
 return '<section class="repeat-end"><label>'+safe(U('repeatEnd'))+'<select name="repeatEnd">'+['never','onDate','afterCount'].map(kind=>'<option value="'+kind+'" '+(end.kind===kind?'selected':'')+'>'+safe(U(kind))+'</option>').join('')+'</select></label><label data-repeat-until>'+safe(U('onDate'))+''+dateFields(until,'until')+'</label><label data-repeat-count>'+safe(U('count'))+'<input type="number" name="repeatCount" min="1" max="999" step="1" value="'+(end.count||1)+'"></label></section>';
}
function repeatEndValue(form,startDay){
 const mode=form.get('repeatEnd')||'never';
 if(mode==='onDate'){const year=Number(form.get('untilEgyYear')),month=Number(form.get('untilEgyMonth')),day=Number(form.get('untilEgyDay'));const untilDay=toGregorian({year,month,day});if(!Number.isInteger(untilDay)||untilDay<startDay||untilDay>max())throw Error(U('onDate'));return {kind:mode,untilDay};}
 if(mode==='afterCount'){const count=Number(form.get('repeatCount'));if(!Number.isInteger(count)||count<1||count>999)throw Error(U('count'));return {kind:mode,count};}
 return {kind:'never'};
}
function alertFields(item){
 const labels={none:T().none,atTime:U('atTime'),'5min':U('before5'),'15min':U('before15'),'1hour':U('beforeHour'),'1day':U('beforeDay')};
 return '<section class="notification-fields"><label>'+safe(T().alert)+'<select name="alert">'+Object.entries(labels).map(([value,label])=>'<option value="'+value+'" '+((item?.alert||'none')===value?'selected':'')+'>'+safe(label)+'</option>').join('')+'</select></label><p lang="ar">'+safe(U('notificationHelp'))+'</p><p class="all-day-alert-help" lang="ar">'+safe(U('midnight'))+'</p></section>';
}
const itemCache=new Map(),festivalCache=new Map();
const festivalsOn=day=>{if(!prefs.showHolidays)return [];if(!festivalCache.has(day))festivalCache.set(day,festivalHitsForDay(day,festivalCatalog));return festivalCache.get(day);};

const egy=d=>toEgyptian(d);
const monthName=m=>m===13?LOCALES[lang()].epagomenal:lang()==='egy'?('𓇹 '+N(m)):data.months[lang()][m-1];
// Use full-size native signs for short calendar numbers; numeral SVG assets
// compose large years and longer numbers into readable grouped signs.
const numHtml=n=>lang()==='egy'&&n>30&&(n<=333||(n>=6141&&n<=6442))?'<img class="glyph" src="assets/numerals/'+n+'.svg" alt="'+safe(N(n))+'">':safe(N(n));
const greg=(d,opts={day:'numeric',month:'short'})=>gregorianText(d,lang(),opts);
const monthDays=e=>monthLength(e.year,e.month);
const monthStart=e=>toGregorian({year:e.year,month:e.month,day:1});
const adjacent=(e,delta)=>{let m=e.month+delta,y=e.year;while(m>13){m-=13;y++;}while(m<1){m+=13;y--;}return supportedYear(y)?{year:y,month:m,day:1}:null;};
const calendarForItem=item=>schedule.calendars.find(c=>c.id===item.calendarId)||schedule.calendars[0];
const calName=c=>c.name?.[lang()]||c.name?.ar||c.id;
const items=d=>{if(!itemCache.has(d))itemCache.set(d,itemsForDay(schedule,d));return itemCache.get(d);};
const icon=name=>{const p={back:'<path d="m15 5-7 7 7 7"/>',search:'<circle cx="10" cy="10" r="6"/><path d="m15 15 6 6"/>',plus:'<path d="M12 4v16M4 12h16"/>',list:'<path d="M8 6h13M8 12h13M8 18h13"/><circle cx="3" cy="6" r="1"/><circle cx="3" cy="12" r="1"/><circle cx="3" cy="18" r="1"/>',calendar:'<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4M17 3v4M3 10h18"/>',settings:'<path d="M9.7 2.8h4.6l.6 2.1a7.5 7.5 0 0 1 1.7 1l2.1-.6 2.3 4-1.6 1.5a8 8 0 0 1 0 2l1.6 1.5-2.3 4-2.1-.6a7.5 7.5 0 0 1-1.7 1l-.6 2.1H9.7l-.6-2.1a7.5 7.5 0 0 1-1.7-1l-2.1.6-2.3-4 1.6-1.5a8 8 0 0 1 0-2L3 9.3l2.3-4 2.1.6a7.5 7.5 0 0 1 1.7-1z"/><circle cx="12" cy="12" r="3"/>',star:'<path d="m12 2 3 7 7 .5-5.5 5 1.5 7L12 18l-6 3.5 1.5-7L2 9.5 9 9Z"/>',check:'<path d="m4 12 5 5L20 6"/>'};return '<svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+p[name]+'</svg>';};
function quickDeleteButton(item,extraClass='',occurrence=item._occurrenceStart??state.focus){
 return '<button type="button" class="event-delete-action '+extraClass+'" data-quick-delete="'+safe(item.id)+'" data-quick-occurrence="'+occurrence+'" aria-label="'+safe(T().delete)+' · '+safe(item.title)+'" title="'+safe(T().delete)+'">'+
 '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2m3 0-1 14H6L5 6m5 4v6m4-6v6"/></svg></button>';
}
function completionButton(item,day,extra=''){
 if(item.kind!=='reminder')return '';
 const completed=isCompleted(item,day);
 return '<button type="button" class="reminder-box '+extra+(completed?' is-complete':'')+'" data-complete="'+safe(item.id)+'" data-complete-occurrence="'+day+'" aria-pressed="'+completed+'" aria-label="'+safe((completed?U('undoComplete'):U('complete'))+' · '+item.title)+'">'+icon('check')+'</button>';
}
function eventRow(i,day=state.focus){
 const cal=schedule.calendars.find(c=>c.id===i.calendarId),color=/^#[0-9a-f]{6}$/i.test(cal?.color)?cal.color:'#187568';
 const clock=i.allDay?safe(T().allDay):timeHtml(i.startMinutes,lang())+' – '+timeHtml(i.endMinutes,lang());
 return '<div class="event-row-shell"><button type="button" class="event-row" data-edit="'+safe(i.id)+'" data-occurrence="'+(i._occurrenceStart??day)+'" style="--event:'+color+'"><span class="event-clock">'+clock+'</span><span class="event-copy"><strong>'+safe(i.title)+'</strong>'+(i.location?'<small>'+safe(i.location)+'</small>':'')+'<small class="event-metadata">'+safe(calName(cal||schedule.calendars[0]))+(i.repeat!=='none'?' · '+safe(T().repeat):'')+(isCompleted(i,i._occurrenceStart??day)?' · ✓ '+safe(U('complete')):'')+'</small></span></button>'+
 completionButton(i,i._occurrenceStart??day)+
 quickDeleteButton(i)+'</div>';
}
// Existing appointments in hidden calendars are never silently represented
// as "no events". Offer one action to show them all without losing data.
function hiddenCalendarNotice(day){
 const hidden=hiddenItemsForDay(schedule,day);
 if(!hidden.length)return '';
 const prefix=lang()==='ar'?'مواعيد محفوظة في تقاويم مخفية':lang()==='cop'?'Ⲛⲓⲉⲣⲅⲟⲛ':'𓏞';
 return '<div class="hidden-calendar-notice" role="status"><span>'+safe(prefix)+' · '+safe(N(hidden.length))+'</span><button type="button" data-show-all-calendars>'+safe(T().manage)+'</button></div>';
}
// Public occasion names and short descriptions follow the selected script.
// Personal birthdays and anniversaries are separate private calendar entries.
const festivalText=(f,field)=>lang()==='ar'?(field==='title'?f.ar:f.description_ar||''):
 (field==='title'?f[lang()]||'':f['description_'+lang()]||'');
const FESTIVAL_UI={
 ar:{details:'تفاصيل المناسبة',sources:'المراجع',annual:'ذكرى أو مناسبة مصرية معاصرة',orthodox:'شم النسيم — الاثنين التالي للقيامة القبطية',notice:'المناسبة تُعرض في تاريخها السنوي، وقد يختلف يوم الإجازة الرسمية.'},
 cop:{details:'Ⲡⲓϣⲁⲓ',sources:'Ⲛⲓⲡⲏⲅⲏ',annual:'Ⲡⲓⲙⲉⲩⲓ ⲛ̀ⲣⲟⲙⲡⲓ ⲛ̀ⲃⲉⲣⲓ',orthodox:'Ⲡⲓϣⲁⲓ ⲛ̀Ϣⲱⲙ ⲛ̀Ⲛⲓⲥⲓⲙ',notice:'Ⲡⲓⲙⲉⲩⲓ ⲛ̀ⲣⲟⲙⲡⲓ.'},
 egy:{details:'𓎛𓃀𓎱',sources:'𓏞𓏤',annual:'𓎛𓃀𓎱 𓆳𓏺',orthodox:'𓎛𓃀𓎱 𓇳𓏺',notice:'𓎛𓃀𓎱 𓈉𓏤'}
};
function festivalMarkup(events,day=state.focus){
 return events.map(f=>{
  const label=festivalText(f,'title');
  return '<button type="button" class="festival-in-agenda" data-festival-source="'+safe(f.sourceId)+'" data-festival-open="'+safe(f.id)+'" data-festival-day="'+day+'" aria-label="'+safe(label)+'"><span aria-hidden="true">✦</span><span class="festival-title"><strong lang="'+lang()+'">'+safe(label)+'</strong><small>'+safe(festivalSourceName({name:f.sourceName},lang()))+(f.duration>1?' · '+safe(N(f.duration))+' '+safe(T().day):'')+'</small></span><span aria-hidden="true">›</span></button>';
 }).join('');
}
function festivalDetails(){
 if(!state.festivalDetail)return '';
 const day=state.festivalDetail.day,f=festivalsOn(day).find(x=>x.id===state.festivalDetail.id);
 if(!f)return '';
 const ui=FESTIVAL_UI[lang()],title=festivalText(f,'title');
 const src=festivalCatalog.sources.find(x=>x.id===f.sourceId);
 const original=f.description_ar||'',scriptNote=festivalText(f,'description');
 // A historical Arabic research note often contains bare external URLs.
 // Present those only as safe, short links; never dump them inside prose.
 const note=lang()==='ar'?scriptNote.replace(/(^|\n)\s*المراجع\s*:[^\n]*/g,'').trim():scriptNote;
 const rule=f.calendarRule,type=rule==='orthodox-easter'?ui.orthodox:ui.annual;
 const sources=[...new Set([f.sourceUrl,...(original.match(/https:\/\/[^\s|]+/g)||[])].filter(url=>{
  try{const u=new URL(url);return u.protocol==='https:'&&url.length<2048;}catch{return false;}
 }))].slice(0,8);
 return '<div class="festival-detail-overlay" data-close-festival-overlay><section class="festival-detail-sheet" role="dialog" aria-modal="true" aria-labelledby="festival-heading"><header><button type="button" data-close-festival>'+safe(U('close'))+'</button><h2 id="festival-heading" tabindex="-1" data-panel-heading lang="'+lang()+'">'+safe(title)+'</h2></header><p class="festival-type" lang="'+lang()+'">'+safe(type)+'</p><p class="festival-when">'+safe(N(egy(day).day))+' '+safe(monthName(egy(day).month))+(prefs.gregorian?' · '+safe(greg(day,{day:'numeric',month:'long',year:'numeric'})):'')+'</p>'+(note?'<p class="festival-evidence" lang="'+lang()+'" dir="'+(lang()==='ar'?'rtl':'ltr')+'">'+safe(note)+'</p>':'<p>'+safe(ui.notice)+'</p>')+'<h3 lang="'+lang()+'">'+safe(ui.sources)+' · '+safe(festivalSourceName(src||{name:f.sourceName},lang()))+'</h3>'+(sources.length?'<div class="festival-sources-links">'+sources.map((url,i)=>'<a href="'+safe(url)+'" target="_blank" rel="noopener noreferrer" lang="'+lang()+'" aria-label="'+safe(ui.sources)+' '+N(i+1)+'">'+safe(ui.sources)+' '+safe(N(i+1))+' ↗</a>').join('')+'</div>':'<p>'+safe(ui.notice)+'</p>')+'</section></div>';
}
function agenda(d){
 const a=items(d),festivals=festivalsOn(d);
 const festivalCards=festivalMarkup(festivals,d);
 return '<section class="agenda"><div class="agenda-heading"><h3>'+numHtml(egy(d).day)+' '+safe(monthName(egy(d).month))+'</h3>'+(prefs.gregorian?'<span class="subtle">'+safe(greg(d,{weekday:'short',day:'numeric',month:'short'}))+'</span>':'')+'</div>'+hiddenCalendarNotice(d)+festivalCards+(a.length?a.map(i=>eventRow(i,d)).join(''):festivals.length?'':hiddenItemsForDay(schedule,d).length?'':'<div class="agenda-empty"><p>'+safe(T().noEvents)+'</p>'+'</div>')+'</section>';
}
// A compact, genuine hieroglyphic date group: ten-signs above units arranged
// in at most three columns, never a wrapped string or Latin replacement.
function monthNumber(n){
 if(lang()!=='egy')return numHtml(n);
 const tens=Math.floor(n/10),units=n%10;
 return '<span class="egy-day-ink" aria-hidden="true">'+
  (tens?'<span class="egy-date-tens">'+ '𓎆'.repeat(tens)+'</span>':'')+
  (units?'<span class="egy-date-ones">'+Array.from({length:units},()=>'<span>𓏺</span>').join('')+'</span>':'')+'</span>';
}
function dateButton(c){
 if(!c)return '<span class="blank" aria-hidden="true"></span>';
 const d=c.gregorian,ev=items(d),hits=festivalsOn(d);
 // Festival dates are always mapped to the underlying absolute day. Turning
 // off the Gregorian *labels* must never remove selected festival
 // festival markers, accessible names, or continued multi-day observances.
 const festivalNames=hits.map(f=>festivalText(f,'title'));
 const festivalSources=[...new Set(hits.map(f=>f.sourceId))].join(',');
 const dots=ev.slice(0,3).map(i=>{
  const col=schedule.calendars.find(x=>x.id===i.calendarId)?.color||'#176C59';
  return '<i style="background:'+( /^#[0-9a-f]{6}$/i.test(col)?col:'#176C59')+'"></i>';
 }).join('');
 return '<button class="date '+(d===state.focus?'chosen ':'')+(d===today()?'is-today ':'')+(hits.length?'has-festival':'')+'" data-date="'+d+'" data-festival-sources="'+safe(festivalSources)+'" data-festival-count="'+hits.length+'" title="'+safe(festivalNames.join(' · '))+'" aria-label="'+safe(N(c.day)+' '+monthName(egy(d).month)+' '+N(egy(d).year)+(prefs.gregorian?' · '+greg(d,{day:'numeric',month:'long',year:'numeric'}):''))+(ev.length?' · '+safe(N(ev.length))+' '+safe(T().event):'')+(festivalNames.length?' · '+safe(festivalNames.join(' · ')):'')+(ev.length?' · '+safe(ev.map(i=>i.title).join(' · ')):'')+'" role="gridcell" tabindex="-1" aria-selected="'+(d===state.focus)+'"'+(d===today()?' aria-current="date"':'')+' aria-pressed="'+(d===state.focus)+'"><span class="day-number">'+monthNumber(c.day)+'</span>'+(prefs.gregorian?'<small class="greg-day">'+safe(greg(d,{day:'numeric'}))+'</small>':'')+'<span class="date-previews" aria-hidden="true">'+ev.slice(0,2).map(i=>'<span class="date-preview-item"><span>'+safe(i.allDay?T().allDay:timeText(i.startMinutes,lang()))+'</span> '+safe(i.title)+'</span>').join('')+(ev.length>2?'<span class="preview-more">+'+safe(N(ev.length-2))+'</span>':'')+'</span><span class="dots">'+dots+'</span>'+(ev.length>3?'<span class="date-more-count">+'+safe(N(ev.length-3))+'</span>':'')+(hits.length?'<em class="fest-mark" aria-label="'+safe(T().festivals)+'">✦</em>':'')+'</button>';
}
function syncCalendarTabStops(){
 const dates=[...root.querySelectorAll('.date[data-date]')];dates.forEach(el=>el.tabIndex=-1);
 for(const el of dates){const selected=Number(el.dataset.date)===state.focus;el.classList.toggle('chosen',selected);el.setAttribute('aria-selected',String(selected));el.setAttribute('aria-pressed',String(selected));}
 const selectedMonth=egy(state.focus),keyboardMonth=Number.isInteger(state.keyboardDay)?egy(state.keyboardDay):null;
 const focusDay=keyboardMonth?.year===selectedMonth.year&&keyboardMonth?.month===selectedMonth.month?state.keyboardDay:state.focus;
 const selected=dates.find(el=>Number(el.dataset.date)===focusDay);
 if(selected)selected.tabIndex=0;
 const cards=[...root.querySelectorAll('.year-month,.epagomenal-tile')];cards.forEach(el=>el.tabIndex=-1);
 const current=egy(state.focus),focusedMonth=state.keyboardMonth?.year===current.year?state.keyboardMonth:current,card=cards.find(el=>Number(el.dataset.openMonth)===focusedMonth.month&&Number(el.dataset.year||current.year)===current.year);
 if(card)card.tabIndex=0;
}
function focusCalendarDay(day){
 state.keyboardDay=clamp(day);
 let date=[...root.querySelectorAll('.date[data-date]')].find(el=>Number(el.dataset.date)===state.keyboardDay);
 if(!date){state.focus=state.keyboardDay;forceStreamJump=true;render();date=root.querySelector('.date.chosen');}
 syncCalendarTabStops();date?.focus();date?.scrollIntoView({block:'nearest',behavior:'instant'});
}
function monthSection(e){
 const w=week(),start=monthStart(e),length=monthDays(e);
 const secondary=prefs.gregorian?'<p class="subtle date-range">'+safe(greg(start,{day:'numeric',month:'short'}))+' – '+safe(greg(start+length-1,{day:'numeric',month:'short'}))+'</p>':'';
 if(w===10){
  const bands=Array.from({length:Math.ceil(length/10)},(_,i)=>{
   const offset=i*10,size=Math.min(10,length-offset);
   const dates=Array.from({length:size},(_,k)=>dateButton({day:offset+k+1,gregorian:start+offset+k})).join('');
   return '<div class="week-band renpet-decade" data-band="'+(i+1)+'"><div class="decade-days" role="row" style="--cols:10">'+dates+'</div></div>';
  }).join('');
  return '<section class="month-section ten-day" role="grid" aria-label="'+safe(monthName(e.month)+' '+N(e.year))+'" data-week="10">'+secondary+'<div class="decades week-bands">'+bands+'</div></section>';
 }
 const cells=monthGrid(e.year,e.month,7);
 const headers=Array.from({length:7},(_,i)=>LOCALES[lang()].shortWeekdays?.[i]||N(i+1));
 const bands=Array.from({length:cells.length/7},(_,i)=>'<div class="week-band" data-band="'+(i+1)+'"><div class="week-days" role="row" style="--cols:7">'+cells.slice(i*7,i*7+7).map(dateButton).join('')+'</div></div>').join('');
 return '<section class="month-section seven-day" role="grid" aria-label="'+safe(monthName(e.month)+' '+N(e.year))+'" data-week="7">'+secondary+'<div class="week-headers" role="row">'+headers.map(h=>'<span role="columnheader">'+safe(h)+'</span>').join('')+'</div><div class="week-bands">'+bands+'</div></section>';
}
function upcomingAgenda(d){
 const upcoming=[];
 for(let day=d+1;day<=Math.min(max(),d+30)&&upcoming.length<3;day++){
  const events=items(day);
  if(events.length)upcoming.push({day,events:events.slice(0,2)});
 }
 return '<section class="upcoming-section" aria-label="'+safe(T().upcoming)+'">'+
  '<h3>'+safe(T().upcoming)+'</h3>'+
  (upcoming.length?upcoming.map(({day,events})=>'<button type="button" class="upcoming-day" data-date="'+day+'" aria-label="'+safe(N(egy(day).day)+' '+monthName(egy(day).month))+'"><span class="upcoming-date">'+safe(N(egy(day).day)+' '+monthName(egy(day).month))+'</span><span class="upcoming-titles">'+events.map(item=>'<span>'+safe(item.title)+'</span>').join('')+'</span></button>').join(''):
    '<div class="upcoming-empty">'+safe(T().noUpcoming)+'</div><button class="upcoming-add" type="button" data-new>'+safe(T().addFirst)+'</button>')+
  '</section>';
}

function yearView(yr=egy(state.focus).year){
 const e=egy(state.focus),w=week(),current=today();
 const currentDate=egy(current),currentSeason=seasonForMonth(currentDate.month);
 const monthCard=m=>{
  const start=monthStart({year:yr,month:m});
  const cells=monthGrid(yr,m,w);
  const body=cells.map(c=>{
   if(!c)return '<span class="year-mini-blank" aria-hidden="true"></span>';
   const isToday=c.gregorian===current,isSelected=c.gregorian===state.focus;
   const appointmentCount=items(c.gregorian).length,festivalCount=festivalsOn(c.gregorian).length;
    return '<span class="year-mini-day'+(isToday?' year-mini-today':'')+(isSelected&&!isToday?' year-mini-selected':'')+(appointmentCount?' has-appointments':'')+(festivalCount?' has-festivals':'')+'"'+(isToday?' aria-label="'+safe(T().today)+'"':'')+'>'+monthNumber(c.day)+(appointmentCount?'<i class="year-mini-dot" aria-hidden="true"></i>':'')+(festivalCount?'<i class="year-mini-festival" aria-hidden="true"></i>':'')+'</span>';
  }).join('');
  return '<button class="year-month'+(m===e.month&&yr===e.year?' active-month':'')+'" data-open-month="'+m+'" data-year="'+yr+'" aria-label="'+safe(monthName(m)+' '+N(yr))+'"><span class="year-mini-title"><span class="year-month-name">'+safe(monthName(m))+'</span><span class="year-month-index">'+numHtml(m)+'</span></span><span class="year-mini-grid" data-week="'+w+'" aria-hidden="true">'+body+'</span></button>';
 };
 const groups=SEASONS.map((season,index)=>{
  const isCurrent=yr===currentDate.year&&season.id===currentSeason.id;
  return '<section class="year-season" data-season="'+season.id+'" data-current-season="'+isCurrent+'"><h2 class="season-heading"><span class="season-plant" aria-hidden="true"></span><span>'+safe(seasonName(season,lang()))+'</span>'+(isCurrent?'<small class="season-current"><i aria-hidden="true"></i>'+safe(T().today)+'</small>':'')+'</h2><div class="year-months">'+Array.from({length:4},(_,i)=>monthCard(index*4+i+1)).join('')+'</div></section>';
 }).join('');
 const days=monthDays({year:yr,month:13});
 const epStart=monthStart({year:yr,month:13});
 const mini=Array.from({length:days},(_,i)=>{
  const day=epStart+i,events=items(day).length,festivals=festivalsOn(day).length;
  return '<span class="year-mini-day'+(day===current?' year-mini-today':'')+(events?' has-appointments':'')+(festivals?' has-festivals':'')+'">'+numHtml(i+1)+(events?'<i class="year-mini-dot" aria-hidden="true"></i>':'')+(festivals?'<i class="year-mini-festival" aria-hidden="true"></i>':'')+'</span>';
 }).join('');
 return '<div class="year-overview">'+groups+'<button class="epagomenal-tile" aria-label="'+safe(LOCALES[lang()].epagomenal+' '+N(yr))+'" data-open-month="13" data-year="'+yr+'"><span>✦</span><strong>'+safe(LOCALES[lang()].epagomenal)+'</strong><span class="year-mini-epagomenal" aria-hidden="true">'+mini+'</span></button></div>';
}
function dayView(d=state.focus){
 const daily=items(d),all=daily.filter(i=>i.allDay);
 // A spanning event displays only the portion belonging to the selected day.
 // For repeated multi-day events, calculate the actual occurrence anchor first.
 const timed=daily.filter(i=>!i.allDay).map(i=>{
  const anchor=i._occurrenceStart??i.startDay;
  const last=anchor+Math.max(0,(i.endDay??i.startDay)-i.startDay);
  return {...i,_dayStart:d>anchor?0:i.startMinutes,_dayEnd:d<last?1440:i.endMinutes};
 });
 // A 15-minute event occupies 16px of clock time, but needs a 46px
 // touch target. Arrange by the actual rendered footprints, not only by
 // overlapping appointment times. This never changes their stored times.
 const hourPixels=64,minTouchPixels=46,dayPixels=24*hourPixels;
 const ordered=timed.map(item=>{
  const rawTop=item._dayStart/60*hourPixels;
  const top=Math.min(rawTop,dayPixels-minTouchPixels);
  const duration=Math.max(15,item._dayEnd-item._dayStart);
  const bottom=Math.min(dayPixels,top+Math.max(minTouchPixels,duration/60*hourPixels-3));
  return {...item,_visualTop:top,_visualBottom:bottom};
 }).sort((a,b)=>a._visualTop-b._visualTop||a._visualBottom-b._visualBottom);
 const key=i=>i.id+':'+(i._occurrenceStart??i.startDay);
 const clusters=[];let current=[],lastBottom=-1;
 for(const item of ordered){
  if(current.length&&item._visualTop>=lastBottom){clusters.push(current);current=[];lastBottom=-1;}
  current.push(item);lastBottom=Math.max(lastBottom,item._visualBottom);
 }
 if(current.length)clusters.push(current);
 const crowdedKeys=new Set(),groupRects=[];
 const maxVisibleColumns=window.matchMedia?.('(max-width:700px)').matches?2:3;
 for(const cluster of clusters){
  const boundaries=[...new Set(cluster.flatMap(i=>[i._visualTop,i._visualBottom]))].sort((a,b)=>a-b);
  const members=new Set();let firstDense=null,lastDense=null;
  for(let t=0;t<boundaries.length-1;t++){
   const at=boundaries[t];
   const active=cluster.filter(i=>i._visualTop<=at&&i._visualBottom>at);
   if(active.length<=maxVisibleColumns)continue;
   if(firstDense===null)firstDense=at;
   lastDense=boundaries[t+1];
   for(const item of active)members.add(key(item));
  }
  if(!members.size)continue;
  const grouped=cluster.filter(i=>members.has(key(i)));
  const index=crowdedDayGroups.length;
  crowdedDayGroups.push(grouped);
  for(const item of grouped)crowdedKeys.add(key(item));
  // Place the summary over the dense interval, not across the whole
  // lifetime of its members: later independent appointments keep their width.
  const top=firstDense;
  groupRects.push({_layoutKey:'group:'+index,_visualTop:top,
   _visualBottom:Math.min(dayPixels,top+Math.min(94,Math.max(minTouchPixels,lastDense-top-3))),
   index,grouped});
 }
 // Pack the actual on-screen objects, including group summaries, into lanes.
 // In particular a summary cannot cover a neighboring, ungrouped event.
 const displayed=[
  ...ordered.filter(i=>!crowdedKeys.has(key(i))).map(i=>({...i,_layoutKey:key(i)})),
  ...groupRects
 ].sort((a,b)=>a._visualTop-b._visualTop||a._visualBottom-b._visualBottom);
 const layout=new Map();
 let component=[],componentEnd=-1;
 const assignComponent=()=>{
  const ends=[];
  for(const entry of component){
   let col=ends.findIndex(bottom=>bottom<=entry._visualTop);
   if(col<0){col=ends.length;ends.push(-1);}
   ends[col]=entry._visualBottom;
   layout.set(entry._layoutKey,{col,cols:0});
  }
  for(const entry of component)layout.get(entry._layoutKey).cols=ends.length;
 };
 for(const entry of displayed){
  if(component.length&&entry._visualTop>=componentEnd){assignComponent();component=[];componentEnd=-1;}
  component.push(entry);componentEnd=Math.max(componentEnd,entry._visualBottom);
 }
 if(component.length)assignComponent();
 const horizontal=pos=>{
  const width=100/pos.cols;
  return 'left:calc('+width*pos.col+'% + 1px);width:calc('+width+'% - 3px)';
 };
 const crowdedBlocks=groupRects.map(group=>{
  const pos=layout.get(group._layoutKey),people=group.grouped;
  const start=Math.min(...people.map(i=>i._dayStart)),end=Math.max(...people.map(i=>i._dayEnd));
  const range=timeText(start,lang())+' – '+timeText(end,lang());
  return '<button type="button" class="timeline-crowded" data-open-crowded="'+group.index+
   '" style="top:'+group._visualTop+'px;height:'+(group._visualBottom-group._visualTop)+'px;'+horizontal(pos)+
   '" aria-label="'+safe(N(people.length)+' '+T().event+' · '+range)+'">'+
   '<strong>'+safe(N(people.length)+' '+T().event)+'</strong><span>'+
   safe(range+' · '+people.slice(0,2).map(i=>i.title).join(' · '))+'</span></button>';
 });
 const blocks=ordered.filter(i=>!crowdedKeys.has(key(i))).map(i=>{
  const start=i._dayStart,end=i._dayEnd;
  const cal=schedule.calendars.find(c=>c.id===i.calendarId);
  const color=/^#[0-9a-f]{6}$/i.test(cal?.color)?cal.color:'#187568';
  const pos=layout.get(key(i));
  const resizable=i.startDay===i.endDay;
  const shortEvent=end-start<60;
  // Two appointment lanes fit on a phone, but not three 44px controls.
  // Keep direct Delete and tap-to-edit; expose move/resize in the editor.
  const compact=window.matchMedia?.('(max-width:700px)').matches&&pos.cols>1;
  return '<div class="timeline-event" role="group" data-occurrence="'+(i._occurrenceStart??d)+'" data-short="'+shortEvent+'" data-compact="'+compact+'" data-recurring="'+(i.repeat!=='none')+'" style="--event:'+color+';top:'+i._visualTop+'px;height:'+(i._visualBottom-i._visualTop)+'px;'+horizontal(pos)+'" data-edit="'+safe(i.id)+'"><span class="event-drag" role="button" tabindex="0" aria-label="'+safe(i.title)+'"><strong>'+safe(i.title)+'</strong><small>'+timeHtml(start,lang())+' – '+timeHtml(end,lang())+'</small></span>'+(!shortEvent&&!compact?'<button type="button" class="event-move" aria-label="'+safe(T().start)+' · '+safe(i.title)+'" title="'+safe(T().start)+'"><span aria-hidden="true"></span></button>':'')+completionButton(i,i._occurrenceStart??d,'timeline-complete')+(shortEvent?'':quickDeleteButton(i,'event-delete-timeline',i._occurrenceStart??d))+(resizable&&!shortEvent&&!compact?'<button type="button" class="event-resize" aria-label="'+safe(T().end)+' · '+safe(i.title)+'" title="'+safe(T().end)+'"><span aria-hidden="true"></span></button>':'')+'</div>';
 }).join('');
 const hours=Array.from({length:24},(_,h)=>'<div class="timeline-hour"><span>'+timeHtml(h*60,lang())+'</span><button class="timeline-slot" data-hour="'+h+'" aria-label="'+safe(T().add)+' '+safe(timeText(h*60,lang()))+'"></button></div>').join('');
 return '<div class="day-page"><div class="day-heading'+(prefs.gregorian?'':' without-gregorian')+'"><span class="day-heading-native">'+numHtml(egy(d).day)+' '+safe(monthName(egy(d).month))+' '+numHtml(egy(d).year)+'</span>'+(prefs.gregorian?'<small>'+safe(greg(d,{weekday:'long',day:'numeric',month:'long'}))+'</small>':'')+'</div>'+hiddenCalendarNotice(d)+(festivalsOn(d).length?'<section class="day-festivals" aria-label="'+safe(T().festivals)+'">'+festivalMarkup(festivalsOn(d),d)+'</section>':'')+(all.length?'<div class="all-day">'+all.map(i=>eventRow(i,d)).join('')+'</div>':'')+(!daily.length?'<section class="day-empty"><p>'+safe(N(egy(d).day)+' '+monthName(egy(d).month)+' '+N(egy(d).year)+' · '+T().noEvents)+'</p><button type="button" data-new data-new-day="'+d+'">'+safe(T().addFirst)+'</button></section>':'')+'<div class="timeline"><div class="timeline-hours">'+hours+'</div><div class="timeline-events">'+blocks+crowdedBlocks.join('')+'</div>'+(d===today()?nowLineMarkup():'')+'</div></div>';
}

function listView(){
 const groups=[];
 for(let d=state.focus;d<=Math.min(max(),state.focus+59);d++)
  if(items(d).length||festivalsOn(d).length||hiddenItemsForDay(schedule,d).length)
   groups.push(agenda(d));
 return '<div class="list-page">'+(groups.length?groups.join(''):
  '<div class="schedule-empty"><div class="empty-art" aria-hidden="true">▤</div><h2>'+
  safe(T().noUpcoming)+'</h2><p>'+safe(T().noEvents)+'</p><button class="primary" data-new>'+
  safe(T().addFirst)+'</button></div>')+'</div>';
}

function settingsView(){
 return '<section class="page preferences-page"><h2>'+safe(U('display'))+'</h2><div class="settings-group">'+
 '<label>'+safe(T().language)+'<select name="language">'+Object.entries(LOCALES).map(([id,v])=>'<option value="'+id+'" '+(id===lang()?'selected':'')+'>'+safe(v.name)+'</option>').join('')+'</select></label>'+
 '<label>'+safe(T().gregorian)+'<input type="checkbox" name="gregorian" '+(prefs.gregorian?'checked':'')+'></label>'+
 '<label>'+safe(T().dynamicLighting)+'<input type="checkbox" name="dynamicLighting" '+(prefs.dynamicLighting?'checked':'')+'></label>'+
 '</div><h2>'+safe(U('schedule'))+'</h2><div class="settings-group"><label>'+safe(T().publicHolidays)+'<input type="checkbox" name="showHolidays" '+(prefs.showHolidays?'checked':'')+'></label>'+
 '<label>'+safe(T().weekLength)+'<select name="week">'+[7,10].map(n=>'<option value="'+n+'" '+(n===week()?'selected':'')+'>'+N(n)+'</option>').join('')+'</select></label>'+
 '</div>'+(festivalLoadError?'<p class="festival-load-notice" role="status" lang="ar">تعذر تحميل قائمة المناسبات المصرية. التقويم والمواعيد يعملان بصورة طبيعية. <button type="button" data-retry-festivals>إعادة محاولة تحميل المناسبات</button></p>':'')+
 '<h2>'+safe(U('storage'))+'</h2><p class="offline-status" role="status" lang="ar">'+safe(U(offlineState))+'</p><button type="button" data-offline-retry>'+safe(U('retry'))+'</button><button type="button" data-enable-alerts>'+safe(U('enableAlerts'))+'</button><p lang="ar">'+safe(U('notificationHelp'))+'</p><div class="settings-actions"><button data-open-panel="calendars">'+safe(T().manage)+' <span>›</span></button>'+
 '<button data-backup>'+safe(T().dataAndBackup)+' <span>›</span></button></div>'+
 '<p class="build-label">'+safe(T().version)+' '+safe(data.version)+'</p></section>';
}
function managerView(){
 const a=schedule;
 return '<section class="page"><div class="settings-group">'+a.calendars.map(c=>{
  const editing=state.editCalendar===c.id,deleting=state.deleteCalendar===c.id;
  const count=a.items.filter(i=>i.calendarId===c.id).length;
  return '<div class="calendar-entry"><div class="cal-row"><input type="checkbox" aria-label="'+safe(T().view+' · '+calName(c))+'" data-visible="'+safe(c.id)+'" '+(c.visible!==false?'checked':'')+'><span class="color-dot" style="background:'+safe(c.color)+'"></span><span>'+safe(calName(c))+'</span><button type="button" data-edit-calendar="'+safe(c.id)+'" aria-label="'+safe(T().moreOptions+' · '+calName(c))+'">'+safe(T().moreOptions)+'</button></div>'+
   (editing?'<form class="calendar-edit" novalidate data-calendar-form="'+safe(c.id)+'"><label>'+safe(T().name)+'<input name="name" required maxlength="80" value="'+safe(calName(c))+'"></label><label>'+safe(T().color)+'<input name="color" type="color" value="'+safe(c.color)+'"></label><button class="primary" type="submit">'+safe(T().save)+'</button><button type="button" data-calendar-cancel>'+safe(T().cancel)+'</button><button type="button" class="delete" data-remove-cal="'+safe(c.id)+'" '+(a.calendars.length<=1?'disabled':'')+'>'+safe(T().delete)+'</button></form>':'')+
   (deleting?'<form novalidate data-calendar-delete="'+safe(c.id)+'"><p lang="ar">'+safe(U('deleteCalendar'))+' · '+count+'</p><label>'+safe(U('destination'))+'<select name="destination" required><option value="">—</option>'+a.calendars.filter(other=>other.id!==c.id).map(other=>'<option value="'+safe(other.id)+'">'+safe(calName(other))+'</option>').join('')+'</select></label><p class="calendar-move-summary" aria-live="polite"></p><button type="submit" class="delete">'+safe(T().delete)+'</button><button type="button" data-calendar-cancel>'+safe(T().cancel)+'</button></form>':'')+'</div>';
 }).join('')+'</div><form id="new-calendar" class="settings-group" novalidate><label>'+safe(T().newCalendar)+'<input name="name" required maxlength="80" placeholder="'+safe(T().name)+'"></label><label>'+safe(T().color)+'<input type="color" name="color" value="#176c59"></label><button class="primary" type="submit">'+safe(T().add)+'</button></form></section>';
}

function appointmentsView(){
 const e=egy(state.focus);
 const start=state.view==='year'?yearStart(e.year):state.view==='month'?monthStart(e):state.focus;
 const last=state.view==='year'?monthStart({year:e.year,month:13})+monthDays({year:e.year,month:13})-1:
  state.view==='month'?start+monthDays(e)-1:state.focus;
 const groups=[];
 for(let d=start;d<=last;d++){
  if(d<min()||d>max())continue;
  const entries=items(d);
  if(entries.length)groups.push('<section class="appointments-day"><h3>'+safe(N(egy(d).day)+' '+monthName(egy(d).month)+' '+N(egy(d).year))+'</h3>'+
   entries.map(i=>eventRow(i,d)).join('')+'</section>');
 }
 return '<div class="appointments-page"><h2 class="agenda-period">'+safe(N(e.day)+' '+monthName(e.month)+' '+N(e.year))+'</h2>'+(groups.join('')||'<p class="empty">'+safe(T().noEvents)+'</p><button type="button" data-new>'+safe(T().addFirst)+'</button>')+'</div>';
}
function nav(){
 const appointments=lang()==='ar'?'المواعيد':lang()==='cop'?'Ⲛⲓⲉⲣⲅⲟⲛ':'𓏏𓏥';
 return '<nav class="ux-bottom" aria-label="'+safe(T().view)+'">'+
 '<button type="button" class="ux-nav-item" data-appointments aria-label="'+safe(appointments)+'">'+icon('list')+'<span>'+safe(appointments)+'</span></button>'+
 '<button type="button" class="ux-nav-item" data-primary-view="today" aria-label="'+safe(T().today)+'">'+
 '<svg viewBox="0 0 24 24" width="23" height="23" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3" fill="currentColor" stroke="none"/></svg><span>'+safe(T().today)+'</span></button></nav>';
}
function headerLabels(){
 const e=egy(state.focus),v=state.view;
 return {heading:v==='year'?numHtml(e.year):v==='day'?numHtml(e.day)+' '+safe(monthName(e.month)):safe(monthName(e.month)),
  season:safe(e.month===13?LOCALES[lang()].epagomenal:seasonName(seasonForMonth(e.month),lang()))};
}
function periodText(view,day){
 const e=egy(day);return view==='day'?N(e.day)+' '+monthName(e.month)+' '+N(e.year):view==='month'?monthName(e.month)+' '+N(e.year):N(e.year);
}
function periodMarkup(view,day){
 const e=egy(day);return (view==='day'?numHtml(e.day)+' ':'')+(view!=='year'?safe(monthName(e.month))+' ':'')+numHtml(e.year);
}
function toolbar(){
 const e=egy(state.focus);
 const period=periodText(state.view,state.focus);
 const viewLabel={day:T().day,month:T().month,year:U('year')}[state.view]||T().month;
 const timeframe='<button type="button" data-view-menu aria-label="'+safe(T().view+' · '+period)+'" aria-haspopup="menu" aria-expanded="'+Boolean(state.viewMenu)+'"><span class="period-value">'+periodMarkup(state.view,state.focus)+'</span><small>'+safe(viewLabel)+' ⌄</small></button>'+
  (state.viewMenu?'<div class="view-menu" role="menu" aria-label="'+safe(T().view)+'">'+['day','month','year'].map(view=>'<button type="button" role="menuitemradio" aria-checked="'+(state.view===view)+'" data-choose-view="'+view+'">'+safe({day:T().day,month:T().month,year:U('year')}[view])+'</button>').join('')+'</div>':'');
 return '<header class="toolbar ux-toolbar"><div class="ux-toolbar-top"><div class="ux-toolbar-actions">'+
  '<button data-search aria-label="'+safe(spoken('search'))+'" aria-expanded="'+state.search+'">'+icon('search')+'</button>'+
  '<button data-new aria-label="'+safe(spoken('add'))+'">'+icon('plus')+'</button>'+
  '<button data-open-panel="settings" aria-label="'+safe(spoken('settings'))+'">'+icon('settings')+'</button></div>'+
  '<div class="ux-timeframe">'+timeframe+'</div></div>'+
  (state.searchReturn&&!state.search?'<button type="button" class="return-search" data-return-search>'+safe(T().previous+' · '+T().search)+'</button>':'')+
  (state.search?'<div class="search-panel"><input type="search" aria-label="'+safe(T().search)+'" name="query" value="'+safe(state.query)+'" placeholder="'+safe(T().search)+'" autocomplete="off"><div class="search-results">'+searchResults()+'</div></div>':'')+'</header>';
}

function searchResults(){
 if(!state.query.trim())return '<p class="empty" lang="ar">'+safe(U('noQuery'))+'</p>';
 return searchItems(schedule,state.query).slice(0,60).map(i=>{
  // A recurring result should take the user to the next live occurrence,
  // not to a distant original start date. Reuse the scheduler's calendar
  // recurrence engine so custom intervals and exclusions are respected.
  const occurrence=i.repeat==='none'?null:nextOccurrence(i,today(),Math.max(0,max()-today()+1));
  const target=occurrence??i.startDay,e=egy(target);
  const label=N(e.day)+' '+monthName(e.month)+' '+N(e.year)+(prefs.gregorian?' · '+greg(target):'');
  return '<button data-result="'+target+'" data-search-id="'+safe(i.id)+'"><strong>'+safe(i.title)+'</strong><small>'+safe(label)+'</small></button>';
 }).join('')||'<p class="empty" lang="ar">'+safe(U('noMatches'))+'</p>';
}
function dateFields(d,prefix=''){
 const e=egy(d);
 const names=prefix?{year:prefix+'EgyYear',month:prefix+'EgyMonth',day:prefix+'EgyDay'}:{year:'egyYear',month:'egyMonth',day:'egyDay'};
 const first=toEgyptian(min()).year,last=toEgyptian(max()).year;
 return '<div class="date-fields" data-date-prefix="'+prefix+'"><select name="'+names.year+'" aria-label="'+safe((prefix==='until'?U('repeatEnd'):prefix?T().end:T().start)+' · '+LOCALES[lang()].year)+'" required>'+
 Array.from({length:last-first+1},(_,i)=>first+i).map(y=>'<option value="'+y+'" '+(y===e.year?'selected':'')+'>'+safe(N(y))+'</option>').join('')+
 '</select><select name="'+names.month+'" aria-label="'+safe((prefix==='until'?U('repeatEnd'):prefix?T().end:T().start)+' · '+T().month)+'">'+Array.from({length:13},(_,i)=>'<option value="'+(i+1)+'" '+(e.month===i+1?'selected':'')+'>'+safe(monthName(i+1))+'</option>').join('')+
 '</select><select name="'+names.day+'" aria-label="'+safe((prefix==='until'?U('repeatEnd'):prefix?T().end:T().start)+' · '+T().day)+'">'+Array.from({length:monthDays(e)},(_,i)=>'<option value="'+(i+1)+'" '+(e.day===i+1?'selected':'')+'>'+safe(N(i+1))+'</option>').join('')+
 '</select></div>'+(prefs.gregorian?'<small class="date-preview" data-date-prefix="'+prefix+'">'+safe(greg(d,{day:'numeric',month:'long',year:'numeric'}))+'</small>':'');
}
function syncEndDateHint(form){
 const hint=form?.querySelector('.end-date-hint');if(!hint)return;
 const getDay=prefix=>toGregorian({
  year:Number(form.elements.namedItem(prefix?'endEgyYear':'egyYear').value),
  month:Number(form.elements.namedItem(prefix?'endEgyMonth':'egyMonth').value),
  day:Number(form.elements.namedItem(prefix?'endEgyDay':'egyDay').value)
 });
 try{const start=getDay(''),end=getDay('end'),e=egy(end);
  hint.textContent=start===end?T().sameDay:N(e.day)+' '+monthName(e.month);
 }catch{hint.textContent='—';}
}
function fillEditorDate(form,prefix,day){
 const date=egy(clamp(day)),ending=prefix==='end';
 const ys=form.elements.namedItem(ending?'endEgyYear':'egyYear');
 const ms=form.elements.namedItem(ending?'endEgyMonth':'egyMonth');
 const ds=form.elements.namedItem(ending?'endEgyDay':'egyDay');
 if(!ys||!ms||!ds)return;
 ys.value=String(date.year);ms.value=String(date.month);
 ds.innerHTML=Array.from({length:monthDays(date)},(_,i)=>'<option value="'+(i+1)+'">'+safe(N(i+1))+'</option>').join('');
 ds.value=String(date.day);
 const preview=form.querySelector('.date-preview[data-date-prefix="'+prefix+'"]');
 if(preview)preview.textContent=greg(clamp(day),{day:'numeric',month:'long',year:'numeric'});
}
function nowLineMarkup(date=new Date()){
 const minute=Math.floor(localMinutes(date));
 return '<div class="timeline-now" data-now-line style="top:'+nowLineTop(date)+'px" role="img" aria-label="'+safe(timeText(minute,lang()))+'"><span class="timeline-now-clock" data-now-clock>'+timeHtml(minute,lang())+'</span><span class="timeline-now-rule" aria-hidden="true"></span></div>';
}
function syncCurrentTimeLine(){
 const line=root.querySelector('[data-now-line]');
 if(!line)return;
 if(state.view!=='day'||state.focus!==today()){line.remove();if(currentTimeTicker!==null){clearInterval(currentTimeTicker);currentTimeTicker=null;}return;}
 const now=new Date(),minute=Math.floor(localMinutes(now));
 line.style.top=nowLineTop(now)+'px';
 const label=line.querySelector('[data-now-clock]');
 if(label&&line.dataset.minute!==String(minute)){
  label.innerHTML=timeHtml(minute,lang());
  line.setAttribute('aria-label',timeText(minute,lang()));
  line.dataset.minute=String(minute);
 }
}
function maintainCurrentTimeLine(){
 if(currentTimeTicker!==null){clearInterval(currentTimeTicker);currentTimeTicker=null;}
 if(state.view==='day'&&state.focus===today()){
  syncCurrentTimeLine();
  currentTimeTicker=setInterval(syncCurrentTimeLine,10000);
 }
}
function repeatEditor(item){
 const repeat=item?.repeat||'none',every=item?.repeatEvery??6,unit=item?.repeatUnit||'day';
 const unitOptions=[['day',T().repeatDays],['decan',T().repeatDecades],['month',T().repeatMonths],['year',T().repeatYears]];
 const options=[['none',T().none],['daily',T().daily],['egy10',T().decan],['egyMonthly',T().monthly],['egyYearly',T().yearly],['gregYearly',T().arYear+' · '+T().gregorianDate],['custom',T().customRepeat]];
 const presets=[1,2,3,6,10];
 return '<section class="repeat-editor"><label>'+safe(T().repeat)+
 '<select name="repeat">'+options.map(([v,n])=>'<option value="'+v+'" '+(repeat===v?'selected':'')+'>'+safe(n)+'</option>').join('')+'</select></label>'+
 '<div class="custom-repeat" '+(repeat==='custom'?'':'hidden')+'><div class="repeat-presets" role="group" aria-label="'+safe(T().every)+'">'+
 presets.map(n=>'<button type="button" class="repeat-preset" data-repeat-preset="'+n+'" aria-pressed="'+(every===n)+'">'+safe(N(n))+'</button>').join('')+'</div>'+
 '<div class="repeat-inputs"><label>'+safe(T().every)+'<select name="repeatEvery" aria-label="'+safe(T().every)+'">'+
 Array.from({length:365},(_,i)=>'<option value="'+(i+1)+'" '+(every===i+1?'selected':'')+'>'+safe(N(i+1))+'</option>').join('')+'</select></label>'+
 '<label>'+safe(T().repeat)+'<select name="repeatUnit" aria-label="'+safe(T().repeat)+'">'+
 unitOptions.map(([v,label])=>'<option value="'+v+'" '+(unit===v?'selected':'')+'>'+safe(label)+'</option>').join('')+'</select></label></div>'+
 '<p class="repeat-preview" aria-live="polite">'+safe(T().every)+' '+safe(N(every))+' '+safe(unitOptions.find(([v])=>v===unit)?.[1]||T().repeatDays)+'</p></div></section>';
}
function syncRepeatPreview(form){
 const count=Number(form.elements.namedItem('repeatEvery')?.value??6),unit=form.elements.namedItem('repeatUnit')?.value||'day';
 const label={day:T().repeatDays,decan:T().repeatDecades,month:T().repeatMonths,year:T().repeatYears}[unit]||T().repeatDays;
 const preview=form.querySelector('.repeat-preview');
 if(preview)preview.textContent=T().every+' '+N(count)+' '+label;
 form.querySelectorAll('[data-repeat-preset]').forEach(button=>button.setAttribute('aria-pressed',String(Number(button.dataset.repeatPreset)===count)));
}
function crowdedSheet(){
 if(state.crowdedGroup===null||state.view!=='day')return '';
 const entries=crowdedDayGroups[state.crowdedGroup];
 if(!entries?.length)return '';
 const date=egy(state.focus);
 return '<div class="crowded-backdrop" data-dismiss-crowded></div>'+
  '<section class="crowded-sheet" role="dialog" aria-modal="true" aria-labelledby="crowded-heading">'+
  '<header><button type="button" data-close-crowded>'+safe(U('close'))+'</button><strong id="crowded-heading" tabindex="-1" data-panel-heading>'+safe(N(date.day)+' '+monthName(date.month)+' '+N(date.year))+'</strong><span>'+
  safe(N(entries.length)+' '+T().event)+'</span></header><div class="crowded-list">'+
  entries.map(i=>'<button type="button" class="crowded-choice" data-crowded-edit="'+safe(i.id)+
   '" data-crowded-occurrence="'+(i._occurrenceStart??i.startDay)+'"><strong>'+safe(i.title)+
   '</strong><small>'+timeHtml(i._dayStart,lang())+' – '+timeHtml(i._dayEnd,lang())+
   '</small></button>').join('')+'</div></section>';
}
// A personal occasion is just a locally stored all-day event, not another
// calendar database. It may recur on either the Gregorian or Egyptian date.
function occasionEditor(item,occurrence){
 const d=item?.startDay??state.focus;
 const calendar=item?.occasionCalendar||'gregorian';
 const category=item?.occasionType||'birthday';
 const yearly=!item||item.repeat!=='none';
 const sameYear=yearly?(calendar==='gregorian'?'gregYearly':'egyYearly'):'none';
 const scope=item&&item.repeat!=='none'?'<fieldset class="repeat-scope"><legend>'+safe(T().repeat)+'</legend>'+
 '<div class="repeat-scope-options"><label><input type="radio" name="repeatScope" value="series" checked>'+safe(T().arYear)+'</label>'+
 '<label><input type="radio" name="repeatScope" value="one">'+safe(lang()==='ar'?'هذه المرة فقط':T().once)+'</label></div></fieldset>':'';
 return '<div class="sheet-overlay"><form id="event-editor" class="sheet occasion-editor" role="dialog" aria-modal="true" aria-labelledby="editor-heading" novalidate>'+
 '<div class="sheet-head"><button type="button" data-cancel-editor>'+safe(T().cancel)+'</button><strong id="editor-heading" tabindex="-1" data-panel-heading>'+safe(item?T().occasion:T().add)+'</strong><button class="save-button" type="submit">'+safe(T().save)+'</button></div>'+
 '<div class="sheet-body"><div class="kind-toggle">'+
 '<label><input type="radio" name="kind" value="event">'+safe(T().event)+'</label>'+
 '<label><input type="radio" name="kind" value="reminder">'+safe(T().reminder)+'</label>'+
 '<label><input type="radio" name="kind" value="occasion" checked>'+safe(T().occasion)+'</label></div>'+
 '<label>'+safe(T().title)+'<input name="title" required maxlength="200" value="'+safe(state.dialog?.draftTitle??item?.title??'')+'"></label>'+
 '<label>'+safe(T().occasionType)+'<select name="occasionType">'+
 [['birthday',T().birthday],['anniversary',T().anniversary],['other',T().specialOccasion]].map(([id,name])=>
 '<option value="'+id+'" '+(id===category?'selected':'')+'>'+safe(name)+'</option>').join('')+'</select></label>'+
 '<label>'+safe(T().dateSystem)+'<select name="occasionCalendar"><option value="gregorian" '+(calendar==='gregorian'?'selected':'')+'>'+
 safe(T().gregorianDate)+'</option><option value="egyptian" '+(calendar==='egyptian'?'selected':'')+'>'+safe(T().egyptianDate)+'</option></select></label>'+
 '<label data-occasion-greg '+(calendar==='gregorian'?'':'hidden')+'>'+safe(T().gregorianDate)+
 '<input name="gregDate" type="date" value="'+isoDate(d)+'" min="'+isoDate(min())+'" max="'+isoDate(max())+'"></label>'+
 '<div data-occasion-egy '+(calendar==='egyptian'?'':'hidden')+'><label>'+safe(T().egyptianDate)+
 dateFields(d)+'</label></div>'+
 '<label>'+safe(T().repeat)+'<select name="occasionRepeat"><option value="yearly" '+(yearly?'selected':'')+'>'+
 safe(T().annualOccasion)+'</option><option value="none" '+(!yearly?'selected':'')+'>'+safe(T().once)+'</option></select></label>'+
 scope+repeatEndFields(item)+alertFields(item)+'<label>'+safe(T().calendars)+'<select name="calendarId">'+schedule.calendars.map(c=>'<option value="'+safe(c.id)+'" '+(c.id===(item?.calendarId||schedule.calendars[0].id)?'selected':'')+'>'+safe(calName(c))+'</option>').join('')+'</select></label>'+
 '<label>'+safe(T().notes)+'<textarea name="notes" rows="3" maxlength="4000">'+safe(state.dialog?.draftNotes??item?.notes??'')+'</textarea></label>'+
 (item?'<button type="button" class="delete" data-delete="'+safe(item.id)+'">'+safe(T().delete)+'</button>':'')+
 '</div></form></div>';
}
function editor(){
 const item=state.dialog?.id?schedule.items.find(i=>i.id===state.dialog.id):null;
 if(state.dialog?.preview&&item)return '<div class="sheet-overlay"><section class="sheet hidden-preview" role="dialog" aria-modal="true" aria-labelledby="hidden-preview-heading"><header class="sheet-head"><strong id="hidden-preview-heading" tabindex="-1" data-panel-heading>'+safe(U('hidden'))+'</strong><button type="button" data-cancel-editor>'+safe(U('close'))+'</button></header><div class="sheet-body"><h2>'+safe(item.title)+'</h2><p>'+safe(calName(calendarForItem(item)))+'</p><p>'+safe(item.allDay?T().allDay:timeText(item.startMinutes,lang())+' – '+timeText(item.endMinutes,lang()))+'</p><p>'+safe(item.location)+'</p><p>'+safe(item.notes)+'</p><button type="button" data-preview-edit>'+safe(T().moreOptions)+'</button></div></section></div>';
 const occurrence=item?.repeat!=='none'&&Number.isInteger(state.dialog?.occurrenceDay)?occurrenceStartForDay(item,state.dialog.occurrenceDay):null;
 const d=occurrence??item?.startDay??state.focus,kind=state.dialog?.kind||(item?.occasionType?'occasion':item?.kind||'event');
 if(kind==='occasion')return occasionEditor(item,occurrence);
 const sched=schedule;
 // Start near the user's current time; the old 9 AM default made an
 // afternoon appointment appear to vanish when Day auto-scrolled to now.
 const nowMinutes=localMinutes(new Date());
 const recommended=state.focus===today()?Math.min(1380,Math.ceil(nowMinutes/30)*30):540;
 const initialStart=state.dialog?.draftStart??item?.startMinutes??(state.dialog?.hour!==undefined?Number(state.dialog.hour)*60:recommended);
 const initialEnd=state.dialog?.draftEnd??item?.endMinutes??Math.min(1440,initialStart+60);
 const finish=item?Math.min(max(),d+Math.max(0,item.endDay-item.startDay)):d;
 const spansDays=finish!==d;
 return '<div class="sheet-overlay"><form id="event-editor" class="sheet" role="dialog" aria-modal="true" aria-labelledby="editor-heading" data-original-start="'+d+'" data-original-end="'+(d+Math.max(0,(item?.endDay??d)-(item?.startDay??d)))+'" data-all-day="'+Boolean(item?.allDay)+'" novalidate><div class="sheet-head"><button type="button" data-cancel-editor>'+safe(T().cancel)+'</button><strong id="editor-heading" tabindex="-1" data-panel-heading>'+safe(item?T()[kind]:T().add+' · '+T()[kind])+'</strong><button class="save-button" type="submit">'+safe(T().save)+'</button></div><div class="sheet-body"><div class="kind-toggle"><label><input type="radio" name="kind" value="event" '+(kind==='event'?'checked':'')+'>'+safe(T().event)+'</label><label><input type="radio" name="kind" value="reminder" '+(kind==='reminder'?'checked':'')+'>'+safe(T().reminder)+'</label><label><input type="radio" name="kind" value="occasion" '+(kind==='occasion'?'checked':'')+'>'+safe(T().occasion)+'</label></div><label>'+safe(T().title)+'<input name="title" required maxlength="200" value="'+safe(state.dialog?.draftTitle??item?.title??'')+'"></label><label>'+safe(T().date)+dateFields(d)+'</label><details class="end-date-details" '+(spansDays?'open':'')+'><summary><span>'+safe(T().end)+' · '+safe(T().date)+'</span><span class="end-date-hint">'+safe(spansDays?N(egy(finish).day)+' '+monthName(egy(finish).month):T().sameDay)+'</span></summary><label>'+safe(T().date)+dateFields(finish,'end')+'</label></details><label class="check-row">'+safe(T().allDay)+'<input type="checkbox" name="allDay" '+(item?.allDay?'checked':'')+'></label>'+timeEditorFields(lang(),initialStart,initialEnd,T().start,T().end)+repeatEditor(item)+repeatEndFields(item)+alertFields(item)+(item&&item.repeat!=='none'?'<fieldset class="repeat-scope"><legend>'+safe(lang()==='ar'?'نطاق تعديل التكرار':lang()==='cop'?'Ⲟⲩⲱⲧ ϩⲟⲟⲩ / ⲧⲏⲣⲟⲩ':'𓏺 / 𓏥')+'</legend><div class="repeat-scope-options"><label><input type="radio" name="repeatScope" value="one" checked><span>'+safe(lang()==='ar'?'هذا الموعد فقط':lang()==='cop'?'Ⲡⲁⲓϩⲟⲟⲩ ⲙ̀ⲙⲁⲩⲁⲧϥ':'𓏺 𓇳')+'</span></label><label><input type="radio" name="repeatScope" value="series"><span>'+safe(lang()==='ar'?'السلسلة كاملة':lang()==='cop'?'Ⲛⲓϩⲟⲟⲩ ⲧⲏⲣⲟⲩ':'𓏥 𓇳')+'</span></label></div><p class="repeat-scope-date" aria-live="polite">'+safe(T().date)+' · '+safe(N(egy(d).day)+' '+monthName(egy(d).month)+' '+N(egy(d).year))+'</p></fieldset>':'')+'<details class="advanced-fields" '+(item&&(item.location||item.notes||item.repeat!=='none'||item.calendarId!==sched.calendars[0].id)?'open':'')+'><summary>'+safe(T().moreOptions)+'</summary><label>'+safe(T().location)+'<input name="location" maxlength="300" value="'+safe(item?.location||'')+'"></label><label>'+safe(T().notes)+'<textarea name="notes" rows="3" maxlength="4000">'+safe(state.dialog?.draftNotes??item?.notes??'')+'</textarea></label><label>'+safe(T().calendars)+'<select name="calendarId">'+sched.calendars.map(c=>'<option value="'+safe(c.id)+'" '+(c.id===(item?.calendarId||sched.calendars[0].id)?'selected':'')+'>'+safe(calName(c))+'</option>').join('')+'</select></label></details>'+(item?'<button type="button" class="delete" data-delete="'+safe(item.id)+'">'+safe(T().delete)+'</button>':'')+'</div></form></div>';
}

function panelContent(){
 if(!state.panel){document.body.classList.remove('agenda-pane-open');return '';}
 const panels={settings:settingsView,calendars:managerView,appointments:appointmentsView};
 const title={settings:T().settings,calendars:T().calendars,appointments:lang()==='ar'?'المواعيد':lang()==='cop'?'Ⲛⲓⲉⲣⲅⲟⲛ':'𓏏𓏥'};
 const body=panels[state.panel]?.();
 if(!body)return '';
 const side=state.panel==='appointments'&&document.documentElement.dataset.renpetLayout==='tablet-split';
 document.body.classList.toggle('agenda-pane-open',side);
 return (side?'':'<div class="ux-panel-backdrop" data-dismiss-panel></div>')+'<section class="ux-panel'+(side?' agenda-pane':'')+'" data-panel="'+safe(state.panel)+'" role="'+(side?'complementary':'dialog')+'"'+(side?'':' aria-modal="true"')+' aria-labelledby="panel-heading"><div class="ux-panel-head">'+(state.panel==='calendars'?'<button type="button" data-back-settings>'+safe(U('backSettings'))+'</button>':'')+'<strong id="panel-heading" tabindex="-1" data-panel-heading>'+safe(title[state.panel])+'</strong><button type="button" data-dismiss-panel>'+safe(U('close'))+'</button></div><div class="ux-panel-body">'+body+'</div></section>';

}
// One time rail serves every screen. Panels are sections of a continuous scroll
// surface, not nested scroll containers or page-sized snap cards.
function railAnchor(view,d){
 const e=egy(d);
 return view==='year'?yearStart(e.year):view==='month'?monthStart(e):d;
}
function railNext(view,anchor,direction){
 if(view==='day'){const next=anchor+direction;return next>=min()&&next<=max()?next:null;}
 if(view==='year'){const y=egy(anchor).year+direction;return supportedYear(y)?yearStart(y):null;}
 const next=adjacent(egy(anchor),direction);
 return next?monthStart(next):null;
}
function railPanel(view,anchor){
 const e=egy(anchor),season=seasonForMonth(e.month);
 const label=view==='year'?numHtml(e.year):view==='day'?numHtml(e.day)+' '+safe(monthName(e.month)):safe(monthName(e.month));
 const seasonLabel=safe(e.month===13?LOCALES[lang()].epagomenal:seasonName(season,lang()));
 const content=view==='year'?yearView(e.year):view==='day'?dayView(anchor):monthSection(e);
 return '<section class="time-panel" data-focus-day="'+anchor+'" data-stream-kind="'+view+'" data-season-id="'+season.id+'">'+
  '<div class="time-panel-header"><h2>'+label+'</h2><span class="time-season-name">'+seasonLabel+'</span></div>'+
  content+'</section>';
}
function railHTML(view){
 crowdedDayGroups=[];
 const anchor=railAnchor(view,state.focus),count=view==='year'?1:2;
 const panels=[railPanel(view,anchor)];let before=anchor,after=anchor;
 for(let i=0;i<count;i++){const next=railNext(view,before,-1);if(next===null)break;before=next;panels.unshift(railPanel(view,before));}
 for(let i=0;i<count;i++){const next=railNext(view,after,1);if(next===null)break;after=next;panels.push(railPanel(view,after));}
 return '<div class="time-rail" data-rail-kind="'+view+'">'+panels.join('')+'</div>';
}
function streamTop(main,element){
 return main.scrollTop+element.getBoundingClientRect().top-main.getBoundingClientRect().top;
}
function visibleRailPanel(main){
 const panels=[...main.querySelectorAll('.time-panel')];
 const day=main.querySelector('.time-rail')?.dataset.railKind==='day';
 const line=main.getBoundingClientRect().top+(day?1:Math.min(main.clientHeight*.28,220));
 return panels.filter(p=>p.getBoundingClientRect().top<=line).at(-1)||panels[0]||null;
}
function scrollToRailDay(main,anchor){
 const panel=[...main.querySelectorAll('.time-panel')].find(p=>Number(p.dataset.focusDay)===anchor);
 if(panel)main.scrollTop=streamTop(main,panel);
}
function updateStreamPosition(main){
 const panel=visibleRailPanel(main);if(!panel)return;
 const anchor=Number(panel.dataset.focusDay),view=main.querySelector('.time-rail')?.dataset.railKind;
 const current=egy(state.focus);
 let next=anchor;
 if(view==='month')next=anchor+Math.min(current.day,monthDays(egy(anchor)))-1;
 else if(view==='year'){
  const yr=egy(anchor).year;
  next=toGregorian({year:yr,month:current.month,day:Math.min(current.day,monthDays({year:yr,month:current.month}))});
 }
 state.focus=clamp(next);
 const {heading,season}=headerLabels();
 const h=root.querySelector('.ux-heading h1'),p=root.querySelector('.ux-heading p');
 if(h&&h.innerHTML!==heading)h.innerHTML=heading;
 if(p&&p.textContent!==season)p.textContent=season;
 const year=root.querySelector('.ux-year-value');
 if(year&&view==='month')year.innerHTML=numHtml(egy(state.focus).year);
 const period=root.querySelector('.period-value'),e=egy(state.focus);
 if(period){const markup=periodMarkup(view,state.focus);if(period.innerHTML!==markup)period.innerHTML=markup;period.closest('button')?.setAttribute('aria-label',T().view+' · '+periodText(view,state.focus));}
 syncCalendarTabStops();
 document.body.dataset.season=seasonForMonth(egy(state.focus).month).id;
}
function extendRail(main){
 if(!main||!['month','year','day'].includes(state.view))return;
 const rail=main.querySelector('.time-rail');if(!rail)return;
 let panels=rail.querySelectorAll(':scope > .time-panel');if(!panels.length)return;
 const first=panels[0];
 if(main.scrollTop<Math.max(420,first.offsetHeight*.8)){
  const beforeHeight=rail.scrollHeight;
  const d=railNext(state.view,Number(first.dataset.focusDay),-1);
  if(d!==null){first.insertAdjacentHTML('beforebegin',railPanel(state.view,d));main.scrollTop+=rail.scrollHeight-beforeHeight;}
 }
 panels=rail.querySelectorAll(':scope > .time-panel');
 const last=panels[panels.length-1];
 if(rail.scrollHeight-main.scrollTop-main.clientHeight<Math.max(420,last.offsetHeight*.8)){
  const d=railNext(state.view,Number(last.dataset.focusDay),1);
  if(d!==null)last.insertAdjacentHTML('afterend',railPanel(state.view,d));
 }
 panels=rail.querySelectorAll(':scope > .time-panel');
 if(panels.length>11){
  const index=[...panels].indexOf(visibleRailPanel(main));
  if(index>5){const removed=panels[0],height=removed.offsetHeight;removed.remove();main.scrollTop-=height;}
  else if(index<panels.length-6)panels[panels.length-1].remove();
 }
}
function hasUnfinishedInteraction(){
 return Boolean(state.dialog||state.panel||state.search||state.festivalDetail||state.crowdedGroup!==null);
}
function reconcileLocalDay(){
 const current=today();
 if(current===lastRenderedToday||hasUnfinishedInteraction())return;
 const previous=lastRenderedToday;
 lastRenderedToday=current;
 // Move forward only if the user was already following the real today.
 // Browsing historical or future days must not jump at midnight.
 if(state.focus===previous){state.focus=clamp(current);forceStreamJump=true;}
}
function tickCalendar(){
 if(!data)return;
 if(today()!==lastRenderedToday&&!hasUnfinishedInteraction())render();
 else updateSceneLighting();
}
function render(){
 if(!data)return;
 reconcileLocalDay();
 captureEditor();
 const before=root.querySelector('#main-content');
 const focusedMain=before&&document.activeElement===before;
 const oldView=previousRenderKey,oldPanel=before&&visibleRailPanel(before);
 const oldAnchor=oldPanel?Number(oldPanel.dataset.focusDay):null;
 const oldOffset=oldPanel?streamTop(before,oldPanel)-before.scrollTop:0;
 const oldScroll=before?.scrollTop||0;
 const oldSheet=root.querySelector('.ux-panel');
 const sheetScroll=oldSheet?.dataset.panel===state.panel?oldSheet.querySelector('.ux-panel-body')?.scrollTop:null;
 itemCache.clear();festivalCache.clear();
 document.documentElement.lang=LOCALES[lang()].html;
 document.documentElement.dir=lang()==='ar'?'rtl':'ltr';
 document.title='Renpet · '+T().date;
 const skip=document.querySelector('.skip-to-calendar');if(skip){skip.textContent=T().view+' · '+T().date;skip.lang=LOCALES[lang()].html;}
 document.body.dataset.language=lang();
 document.body.dataset.season=seasonForMonth(egy(state.focus).month).id;
 document.body.dataset.view=state.view;
 updateSceneLighting();
 const content=state.view==='list'?listView():railHTML(state.view);
 root.innerHTML='<div class="app-shell">'+toolbar()+
  '<main class="main-scroll" id="main-content" tabindex="-1">'+content+'</main>'+nav()+'</div>'+
  panelContent()+(state.dialog?editor():'')+festivalDetails()+crowdedSheet();
 if(['cop','egy'].includes(lang())&&typeof document.createElement==='function')
  root.querySelectorAll('input[type="text"],input[type="search"],textarea').forEach(el=>el.setAttribute('inputmode','none'));
 hydrateEditor();syncSaveNotice();syncCalendarTabStops();
 const main=root.querySelector('#main-content');
 if(focusedMain)main?.focus({preventScroll:true});
 const preserve=oldView===state.view&&!forceStreamJump&&oldAnchor!==null;
 if(main&&state.view!=='list'){
  if(preserve){
   const matching=[...main.querySelectorAll('.time-panel')].find(p=>Number(p.dataset.focusDay)===oldAnchor);
   if(matching)main.scrollTop=streamTop(main,matching)-oldOffset;
   else scrollToRailDay(main,railAnchor(state.view,state.focus));
  }else scrollToRailDay(main,railAnchor(state.view,state.focus));
  if(state.revealItemId){
   const id=state.revealItemId;
   const scope=[...main.querySelectorAll('[data-focus-day]')].find(el=>Number(el.dataset.focusDay)===state.focus)||main;
   let matching=[...scope.querySelectorAll('[data-edit]')].find(el=>el.dataset.edit===id);
   const groupIndex=crowdedDayGroups.findIndex(entries=>entries.some(item=>item.id===id&&(item._occurrenceStart??state.focus)===state.focus));
   if(!matching&&groupIndex>=0)matching=scope.querySelector('[data-open-crowded="'+groupIndex+'"]');
   if(!matching)matching=scope.querySelector('.date.chosen,.active-month');
   if(matching){if(state.view==='day'){const heading=scope.querySelector('.day-heading')?.getBoundingClientRect().height||64;const delta=matching.getBoundingClientRect().top-main.getBoundingClientRect().top-heading-16;main.scrollTop=Math.max(streamTop(main,scope),main.scrollTop+delta);}else matching.scrollIntoView({block:'nearest',behavior:'instant'});highlight(matching);}
   state.revealItemId=null;
   if(groupIndex>=0&&!state.dialog&&!state.panel){state.crowdedGroup=groupIndex;queueMicrotask(()=>{render();const choice=[...root.querySelectorAll('[data-crowded-edit]')].find(el=>el.dataset.crowdedEdit===id);choice?.focus();highlight(choice);});}
  }else if(state.view==='day'&&!preserve){
   const panel=[...main.querySelectorAll('.time-panel')].find(p=>Number(p.dataset.focusDay)===state.focus);
   const marker=panel?.querySelector('[data-now-line]');
   const event=panel?.querySelector('.timeline-event');
   const timeline=panel?.querySelector('.timeline');
   if(timeline){
    const top=streamTop(main,timeline);
    main.scrollTop=Math.max(0,top+(event?parseFloat(event.style.top)||0:marker?parseFloat(marker.style.top)||0:8*64)-Math.min(100,main.clientHeight*.2));
   }
  }
  updateStreamPosition(main);
 }else if(main)main.scrollTop=oldView==='list'?oldScroll:0;
 previousRenderKey=state.view;
 forceStreamJump=false;
 syncModalFocus();
 if(sheetScroll!==null&&sheetScroll!==undefined){
  const body=root.querySelector('.ux-panel-body');if(body)body.scrollTop=sheetScroll;
 }
 maintainCurrentTimeLine();
 // Day timelines are inserted and positioned during render, so compute their
 // visible-hour lighting only after the new DOM and scroll position exist.
 updateSceneLighting();
}
root.addEventListener('scroll',ev=>{
 if(ev.target.id!=='main-content'||state.panel||state.dialog)return;
 extendRail(ev.target);updateStreamPosition(ev.target);if(state.view==='day')updateSceneLighting();
},{capture:true,passive:true});

function showEditorError(form,message,fieldName){
 let el=form.querySelector('.event-error');
 if(!el){el=document.createElement('p');el.className='event-error';el.setAttribute('role','alert');(form.querySelector('.sheet-head')||form.firstElementChild)?.after(el);}
 el.textContent=message;
 const field=fieldName==='end'?form.querySelector('[data-time-open=end]'):fieldName?form.elements.namedItem(fieldName):null;
 if(field){const link=document.createElement('button');link.type='button';link.textContent=T().moreOptions;link.addEventListener('click',()=>{field.closest('details')?.setAttribute('open','');field.focus();});el.append(' ',link);}
 el.tabIndex=-1;el.focus({preventScroll:true});
}
async function submitOccasion(form){
 const f=new FormData(form),calendar=f.get('occasionCalendar'),category=f.get('occasionType');
 if(!['gregorian','egyptian'].includes(calendar)||!['birthday','anniversary','other'].includes(category)){
  showEditorError(form,lang()==='ar'?'نوع المناسبة غير صحيح':T().occasionType);return;
 }
 let day;
 try{
  if(calendar==='gregorian'){
   const iso=String(f.get('gregDate')||'');
   if(!/^\d{4}-\d{2}-\d{2}$/.test(iso))throw Error('Date required');
   day=dayNumber(iso);
   if(!Number.isInteger(day)||isoDate(day)!==iso)throw Error('Invalid date');
  }else{
   const y=Number(f.get('egyYear')),m=Number(f.get('egyMonth')),d=Number(f.get('egyDay'));
   if(!supportedYear(y)||m<1||m>13||d<1||d>monthDays({year:y,month:m}))throw Error('Invalid date');
   day=toGregorian({year:y,month:m,day:d});
  }
 }catch{
  showEditorError(form,lang()==='ar'?'راجع تاريخ المناسبة':T().date);return;
 }
 if(day<min()||day>max()){
  showEditorError(form,lang()==='ar'?'تاريخ المناسبة خارج نطاق التقويم':T().date);return;
 }
 const title=String(f.get('title')||'').trim();
 if(!title){showEditorError(form,lang()==='ar'?'اكتب اسم المناسبة':T().title);return;}
 const repeat=f.get('occasionRepeat')==='yearly'?(calendar==='gregorian'?'gregYearly':'egyYearly'):'none';
 const notes=String(f.get('notes')||'').trim();
 if(notes.length>4000){showEditorError(form,T().notes);return;}
 const sched=loadScheduler(),existing=state.dialog?.id?sched.items.find(i=>i.id===state.dialog.id):null;
 const vals={kind:'event',title,occasionType:category,occasionCalendar:calendar,
  startDay:day,endDay:day,startMinutes:0,endMinutes:1440,allDay:true,
  location:existing?.location||'',notes,calendarId:String(f.get('calendarId')||existing?.calendarId||'personal'),repeat,alert:String(f.get('alert')??existing?.alert??'none'),repeatEnd:repeatEndValue(f,day)};
 let item;
 if(existing&&existing.repeat!=='none'&&f.get('repeatScope')==='one'){
  const oldStart=occurrenceStartForDay(existing,state.dialog?.occurrenceDay??existing.startDay);
  if(oldStart===null){showEditorError(form,T().date);return;}
  excludeOccurrence(existing,oldStart);
  item=createItem(editValues(existing,vals,{detachAt:oldStart}));
 }else{
  item=existing?updateSeriesItem(existing,editValues(existing,vals)):createItem(vals);
  delete item.repeatEvery;delete item.repeatUnit;
 }
 if(!existing||item.calendarId!==existing.calendarId)ensureSavedItemVisible(sched,item);upsertItem(sched,item);
 if(!await saveScheduler(sched)){
  showEditorError(form,lang()==='ar'?'تعذر حفظ المناسبة على هذا الجهاز':T().save);return;
 }
 const saved=loadScheduler(),savedItem=saved.items.find(i=>i.id===item.id&&i.title===title);
 const showDay=repeat==='none'?day:(nextOccurrence(item,today(),Math.max(0,max()-today()+1))??day);
 if(!savedItem||!itemsForDay(saved,showDay).some(i=>i.id===item.id)){
  showEditorError(form,lang()==='ar'?'لم يتم تأكيد حفظ المناسبة':T().save);return;
 }
 finishEditor({saved:true,day:showDay,itemId:item.id});
}
async function submitEvent(form){
 if(!form||form.dataset.saving==='true')return;
 form.dataset.saving='true';form.setAttribute('aria-busy','true');
 const button=form.querySelector('.save-button');if(button)button.disabled=true;
 try{return await saveEventForm(form);}finally{if(form.isConnected){form.dataset.saving='false';form.removeAttribute('aria-busy');if(button)button.disabled=false;}}
}
async function saveEventForm(form){
 if(form.classList.contains('occasion-editor'))return submitOccasion(form);
 const f=new FormData(form),y=Number(f.get('egyYear')),m=Number(f.get('egyMonth')),d=Number(f.get('egyDay'));
 if(!supportedYear(y)||m<1||m>13||d<1||d>monthDays({year:y,month:m})){showEditorError(form,lang()==='ar'?'التاريخ غير صحيح':lang()==='cop'?'Ⲡⲓⲉϩⲟⲟⲩ':'𓆳');return;}
 const startDay=toGregorian({year:y,month:m,day:d});
 const ey=Number(f.get('endEgyYear')),em=Number(f.get('endEgyMonth')),ed=Number(f.get('endEgyDay'));
 if(!supportedYear(ey)||em<1||em>13||ed<1||ed>monthDays({year:ey,month:em})){
  showEditorError(form,lang()==='ar'?'تاريخ النهاية غير صحيح':lang()==='cop'?'Ⲑⲁⲏ':'𓆳');return;
 }
 const endDay=toGregorian({year:ey,month:em,day:ed});
 if(startDay<min()||endDay>max()||endDay<startDay){
  showEditorError(form,lang()==='ar'?'تاريخ النهاية يجب ألا يسبق البداية، ويجب أن يكون داخل نطاق التقويم':U('onDate'));return;
 }
 const time=v=>{const match=/^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(v));return v==='24:00'?1440:match?Number(match[1])*60+Number(match[2]):NaN;};
 const startMinutes=time(f.get('start')),endMinutes=time(f.get('end'));
 if(!Number.isFinite(startMinutes)||!Number.isFinite(endMinutes)||startMinutes>=1440||
   (!f.has('allDay')&&endDay===startDay&&endMinutes<=startMinutes)){
  showEditorError(form,lang()==='ar'?'وقت النهاية يجب أن يكون بعد البداية':lang()==='cop'?'Ⲁⲣⲭⲏ · Ⲑⲁⲏ':'𓄂 · 𓏏','end');return;
 }
 const title=String(f.get('title')||'').trim();
 if(!title){showEditorError(form,lang()==='ar'?'أدخل عنوان الموعد':lang()==='cop'?'Ⲣⲁⲛ':'𓂋𓈖');form.elements.namedItem('title')?.focus();return;}
 const repeat=f.get('repeat');
 const custom=repeat==='custom';
 const interval=Number(f.get('repeatEvery'));
 const unit=String(f.get('repeatUnit'));
 if(custom&&(!Number.isInteger(interval)||interval<1||interval>365||!['day','decan','month','year'].includes(unit))){
  showEditorError(form,lang()==='ar'?'تكرار غير صحيح':lang()==='cop'?'Ⲧⲱⲃϩ':'𓎛𓂋');return;
 }
 const sched=loadScheduler(),existing=state.dialog?.id?sched.items.find(i=>i.id===state.dialog.id):null;
 const vals=editValues(existing,{kind:f.get('kind'),title,startDay,endDay,startMinutes,endMinutes,allDay:f.has('allDay'),location:f.get('location'),notes:f.get('notes'),calendarId:f.get('calendarId'),repeat,alert:f.get('alert')??undefined,repeatEnd:repeatEndValue(f,startDay),...(custom?{repeatEvery:interval,repeatUnit:unit}:{})});
 let item;
 if(existing&&existing.repeat!=='none'&&f.get('repeatScope')==='one'){
  const occurrence=occurrenceStartForDay(existing,state.dialog?.occurrenceDay??existing.startDay);
  if(occurrence===null){showEditorError(form,U('unavailable'));return;}
  excludeOccurrence(existing,occurrence);
  item=createItem(editValues(existing,vals,{detachAt:occurrence}));
 }else{
  item=existing?updateSeriesItem(existing,editValues(existing,vals)):createItem(vals);
  if(!custom){delete item.repeatEvery;delete item.repeatUnit;}
 }
 // Converting a personal occasion to an ordinary appointment must remove its
 // personal-only metadata; otherwise it may reopen in the wrong editor.
 delete item.occasionType;delete item.occasionCalendar;
 if(!existing||item.calendarId!==existing.calendarId)ensureSavedItemVisible(sched,item);
 upsertItem(sched,item);
 if(!await saveScheduler(sched)){
  showEditorError(form,lang()==='ar'?'تعذر حفظ الموعد على هذا الجهاز':lang()==='cop'?'Ⲥⲱⲛϩ: Ⲡⲁⲛⲥ':'𓏞: !');return;
 }
 // Read-after-write verification prevents false success on storage failures,
 // Safari private/ephemeral storage, or malformed preexisting data.
 const saved=loadScheduler();
 if(!saved.items.some(v=>v.id===item.id&&v.title===item.title) || !itemsForDay(saved,startDay).some(v=>v.id===item.id)){
  showEditorError(form,lang()==='ar'?'لم يتم تأكيد تخزين الموعد':lang()==='cop'?'Ⲥⲱⲛϩ: !':'𓏞: !');return;
 }
 finishEditor({saved:true,day:startDay,itemId:item.id});
}

function dismissEditor({backdrop=false}={}){
 if(editorDirty()){if(!backdrop)discardChoice();return;}
 finishEditor();
}
function dismissCrowdedGroup(){
 const group=state.crowdedGroup;
 state.crowdedGroup=null;render();
 if(Number.isInteger(group))root.querySelector('[data-open-crowded="'+group+'"]')?.focus({preventScroll:true});
}
root.addEventListener('click',async ev=>{
 if(ev.target.closest('[data-return-search]')){const back=state.searchReturn;if(back){state.view=back.view;state.focus=back.focus;state.query=back.query;state.search=true;state.searchReturn=null;forceStreamJump=true;render();const results=root.querySelector('.search-results');if(results)results.scrollTop=back.scroll;root.querySelector('[name=query]')?.focus();}return;}
 if(ev.target.closest('[data-view-menu],[data-choose-view],[data-new],[data-search],[data-date],[data-primary-view],[data-open-month],[data-open-panel],[data-appointments]')){state.keyboardDay=null;state.keyboardMonth=null;state.saveNotice=false;root.querySelector('.save-confirmation')?.remove();}
 const calendarEdit=ev.target.closest('[data-edit-calendar]');if(calendarEdit){state.editCalendar=calendarEdit.dataset.editCalendar;state.deleteCalendar=null;render();return;}
 if(ev.target.closest('[data-calendar-cancel]')){state.editCalendar=null;state.deleteCalendar=null;render();return;}
 if(ev.target.closest('[data-enable-alerts]')){
  const supported=typeof Notification!=='undefined';
  const permission=supported?await Notification.requestPermission().catch(()=> 'denied'):'denied';
  feedback(permission==='granted'?U('notificationHelp'):U('inAppAlerts'));return;
 }
 if(ev.target.closest('[data-offline-retry]')){void checkOfflineStatus(true);return;}
 if(ev.target.closest('[data-close-festival]')){state.festivalDetail=null;render();return;}
 if(ev.target.closest('[data-close-crowded]')){dismissCrowdedGroup();return;}
 if(ev.target.closest('[data-back-settings]')){state.panel='settings';render();return;}
 if(ev.target.closest('[data-view-menu]')){state.viewMenu=!state.viewMenu;render();root.querySelector('.view-menu [aria-checked="true"]')?.focus();return;}
 const choice=ev.target.closest('[data-choose-view]');if(choice){state.view=choice.dataset.chooseView;state.viewMenu=false;state.search=false;forceStreamJump=true;render();root.querySelector('[data-view-menu]')?.focus();return;}
 if(ev.target.closest('[data-keep-editing]')){ev.target.closest('.draft-discard').remove();root.querySelector('[name="title"]')?.focus();return;}
 if(ev.target.closest('[data-discard-draft]')){finishEditor();return;}
 if(ev.target.closest('[data-cancel-editor]')){dismissEditor();return;}
 if(ev.target.closest('[data-preview-edit]')){state.dialog.preview=false;render();return;}
 if(ev.target.matches?.('[data-dismiss-crowded]')){dismissCrowdedGroup();return;}
 const openCrowded=ev.target.closest('[data-open-crowded]');
 if(openCrowded){state.crowdedGroup=Number(openCrowded.dataset.openCrowded);render();return;}
 const crowdedEdit=ev.target.closest('[data-crowded-edit]');
 if(crowdedEdit){
  const returnCrowdedGroup=state.crowdedGroup;
  state.crowdedGroup=null;
  state.crowdedGroup=returnCrowdedGroup;openEditor({id:crowdedEdit.dataset.crowdedEdit,occurrenceDay:Number(crowdedEdit.dataset.crowdedOccurrence)});return;
 }
 if(ev.target.matches?.('[data-close-festival-overlay]')){state.festivalDetail=null;render();return;}
 const festival=ev.target.closest('[data-festival-open]');
 if(festival){state.festivalDetail={id:festival.dataset.festivalOpen,day:Number(festival.dataset.festivalDay)};render();return;}
 if(ev.target.closest('[data-dismiss-panel]')){state.panel=null;render();return;}
 if(ev.target.classList?.contains('sheet-overlay')){
  dismissEditor({backdrop:true});return;
 }
 // Save from the header is always a one-tap action, even if the time
 // picker is currently open. Commit its selected hour/minute first.
 const saveButton=ev.target.closest('#event-editor .save-button');
 if(saveButton){
  ev.preventDefault();
  const form=saveButton.form;
  const pendingPicker=form?.querySelector('.time-picker-host:not([hidden])');
  if(pendingPicker)closeTimeEditor(form,true,lang());
  try{await submitEvent(form);}catch(error){
   console.error('Renpet save exception',error);
   showEditorError(form,lang()==='ar'?'حدث خطأ أثناء حفظ الموعد':lang()==='cop'?'Ⲥⲱⲛϩ: !':'𓏞: !');
  }
  return;
 }
 // Time picker is an overlay within the event form. Touching its backdrop
 // cancels the picker and never accidentally commits a hidden selection.
 const openPicker=root.querySelector('.time-picker-host:not([hidden])');
 if(openPicker&&!openPicker.contains(ev.target)&&!ev.target.closest('[data-time-open]')){
  closeTimeEditor(root.querySelector('#event-editor'),false,lang());return;
 }
 const show=ev.target.closest('[data-show-all-calendars]');
 if(show){const sched=loadScheduler();revealSavedCalendars(sched);
  if(!await saveScheduler(sched)){feedback(U('saveError'),{error:true});return;}render();return;}
 const quickDelete=ev.target.closest('[data-quick-delete]');
 if(quickDelete){
  ev.preventDefault();
  const sched=loadScheduler(),item=sched.items.find(x=>x.id===quickDelete.dataset.quickDelete);
  if(!item)return;
  const repeat=item.repeat!=='none';
  const start=repeat?occurrenceStartForDay(item,Number(quickDelete.dataset.quickOccurrence)):null;
  if(repeat&&start===null)return;
  if(!await confirmAction(repeat?(lang()==='ar'?'حذف هذا التكرار فقط؟':lang()==='cop'?'Ⲃⲱⲗ ⲙ̀ⲡⲁⲓϩⲟⲟⲩ?':'𓇳 𓏺 𓐍𓏏 ?'):T().confirm))return;
  const beforeDelete=structuredClone(item);
  if(repeat)excludeOccurrence(item,start);
  else removeItem(sched,item.id);
  const deletedVersion=repeat?JSON.stringify(item):null;
  if(!await saveScheduler(sched)||(repeat?!loadScheduler().items.find(x=>x.id===item.id)?.excludedDays?.includes(start):loadScheduler().items.some(x=>x.id===item.id))){
   feedback(lang()==='ar'?'تعذر حذف الموعد':lang()==='cop'?'Ⲃⲱⲗ: !':'𓏞: !');return;
  }
  state.saveNotice=false;state.dialog=null;render();
  feedback(U('deleted'),{duration:8000,actions:[{label:U('undo'),run:async()=>{const next=loadScheduler(),current=next.items.find(i=>i.id===beforeDelete.id);if((current?JSON.stringify(current):null)!==deletedVersion){feedback(U('conflict'),{error:true});return;}upsertItem(next,beforeDelete);if(await saveScheduler(next))render();else feedback(U('saveError'),{error:true});}}]});return;
 }
 const complete=ev.target.closest('[data-complete]');
 if(complete){const sched=loadScheduler(),item=sched.items.find(i=>i.id===complete.dataset.complete);if(item){toggleCompleted(item,Number(complete.dataset.completeOccurrence??state.focus));if(!await saveScheduler(sched)){feedback(U('saveError'),{error:true});return;}render();}return;}
 // Timeline events are accessible divs, not buttons. Open them directly.
 const timelineEvent=ev.target.closest('.timeline-event[data-edit]');
 // A simple tap, including on a resize grip, opens the existing editor.
 // Moving/resizing requires a real gesture and never saves on pointerup.
 if(timelineEvent){
  openEditor({id:timelineEvent.dataset.edit,occurrenceDay:Number(timelineEvent.dataset.occurrence??state.focus)});return;
 }
 const b=ev.target.closest('button');if(!b||b.disabled)return;
 if(b.hasAttribute('data-repeat-preset')){
  const form=b.closest('#event-editor'),select=form?.elements.namedItem('repeatEvery');
  if(select){select.value=b.dataset.repeatPreset;syncRepeatPreview(form);}
  return;
 }
 if(b.hasAttribute('data-time-open')){
  closeKeyboard();
  openTimeEditor(root.querySelector('#event-editor'),b.dataset.timeOpen,lang(),T().start,T().end);
  return;
 }
 if(b.hasAttribute('data-time-hour')||b.hasAttribute('data-time-minute')){
  const kind=b.hasAttribute('data-time-hour')?'hour':'minute';
  updateTimeChoice(root.querySelector('#event-editor'),kind,Number(b.getAttribute('data-time-'+kind)),lang());
  return;
 }
 if(b.hasAttribute('data-time-confirm')||b.hasAttribute('data-time-dismiss')){
  closeTimeEditor(root.querySelector('#event-editor'),b.hasAttribute('data-time-confirm'),lang());
  return;
 }
 if(b.hasAttribute('data-hour')){state.focus=Number(b.closest('[data-focus-day]')?.dataset.focusDay??state.focus);openEditor({kind:'event',hour:Number(b.dataset.hour)});return;}
 if(b.hasAttribute('data-new')){if(b.dataset.newDay)state.focus=clamp(Number(b.dataset.newDay));openEditor({kind:'event'});return;}
 if(b.hasAttribute('data-edit')){openEditor({id:b.dataset.edit,occurrenceDay:Number(b.dataset.occurrence??state.focus)});return;}
 if(b.hasAttribute('data-delete')){
  const v=loadScheduler(),item=v.items.find(x=>x.id===b.dataset.delete);
  if(!item)return;
  const one=item.repeat!=='none'&&root.querySelector('[name="repeatScope"]:checked')?.value==='one';
  if(!await confirmAction(one?U('deleteOne'):(item.repeat!=='none'?
   U('deleteSeries'):
   T().confirm)))return;
  if(one){const anchor=occurrenceStartForDay(item,state.dialog?.occurrenceDay??item.startDay);
   if(anchor===null)return;excludeOccurrence(item,anchor);
  }else removeItem(v,item.id);
  if(!await saveScheduler(v)){feedback(U('saveError'),{error:true});return;}
  finishEditor();return;
 }
 if(b.hasAttribute('data-search')){state.search=!state.search;state.query='';render();if(state.search)root.querySelector('[name="query"]')?.focus();return;}
 if(b.hasAttribute('data-date')){
  state.saveNotice=false;
  // A day tap opens its timeline on every screen size.
  state.focus=clamp(Number(b.dataset.date));
  state.view='day';forceStreamJump=true;
  render();return;
 }
 if(b.hasAttribute('data-open-month')){
  const y=Number(b.dataset.year||egy(state.focus).year),m=Number(b.dataset.openMonth);
  forceStreamJump=true;
  state.focus=clamp(monthStart({year:y,month:m})+Math.min(egy(state.focus).day,monthDays({year:y,month:m}))-1);
  state.view='month';render();return;
 }
 if(b.hasAttribute('data-up-level')||b.hasAttribute('data-open-year')){state.view=state.view==='day'?'month':'year';forceStreamJump=true;render();return;}
 if(b.hasAttribute('data-result')){
  const target=schedule.items.find(item=>item.id===b.dataset.searchId);
  if(!target){feedback(U('unavailable'),{error:true});return;}
  if(!schedule.calendars.some(c=>c.id===target.calendarId&&c.visible!==false)){
   openEditor({id:target.id,occurrenceDay:Number(b.dataset.result),preview:true});return;
  }
  state.searchReturn={query:state.query,view:state.view,focus:state.focus,scroll:root.querySelector('.search-results')?.scrollTop||0};
  state.focus=clamp(Number(b.dataset.result));state.view='day';state.search=false;forceStreamJump=true;
  state.revealItemId=target.id;render();return;
 }
 if(b.hasAttribute('data-back')){state.saveNotice=false;state.view='month';forceStreamJump=true;render();return;}
 if(b.hasAttribute('data-primary-view')){
  state.panel=null;state.search=false;
  state.focus=clamp(today());forceStreamJump=true;
  if(state.view==='list')state.view='month';
  render();return;
 }
 if(b.hasAttribute('data-appointments')){
  state.panel=state.panel==='appointments'?null:'appointments';render();return;
 }
 if(b.hasAttribute('data-open-panel')){
  if(['settings','calendars'].includes(b.dataset.openPanel)){state.panel=b.dataset.openPanel;render();}
  return;
 }
 if(b.hasAttribute('data-backup')){try{await savePrefs();}catch{feedback(U('saveError'),{error:true});return;}state.panel=null;render();openBackup({onClose:()=>{state.panel='settings';render();}});return;}
 if(b.hasAttribute('data-retry-festivals')){
  try{festivalCatalog=await loadFestivalCatalog();festivalLoadError=null;}
  catch(error){festivalLoadError=String(error?.message||error);console.warn('Renpet public occasions unavailable:',error);}
  render();return;
 }
 if(b.hasAttribute('data-remove-cal')){state.deleteCalendar=b.dataset.removeCal;state.editCalendar=null;render();return;}

});

root.addEventListener('change',async ev=>{
 const el=ev.target;
 if(el.name==='destination'&&el.form?.hasAttribute('data-calendar-delete')){const destination=schedule.calendars.find(c=>c.id===el.value);el.form.querySelector('.calendar-move-summary').textContent=destination?U('destination')+' · '+calName(destination):'';return;}
 if(el.name.startsWith('untilEgy')&&el.closest('#event-editor')){
  const year=Number(el.form.elements.namedItem('untilEgyYear').value),month=Number(el.form.elements.namedItem('untilEgyMonth').value),field=el.form.elements.namedItem('untilEgyDay');
  const day=Math.min(Number(field.value),monthDays({year,month}));
  field.innerHTML=Array.from({length:monthDays({year,month})},(_,i)=>'<option value="'+(i+1)+'">'+safe(N(i+1))+'</option>').join('');field.value=String(day);const preview=el.form.querySelector('.date-preview[data-date-prefix=until]');if(preview)preview.textContent=greg(toGregorian({year,month,day}),{day:'numeric',month:'long',year:'numeric'});syncRepeatEnd(el.form);return;
 }
 if(el.name==='kind'&&el.closest('#event-editor')){
  // Switching between timed Event and Reminder does not rebuild the form:
  // rebuilding discarded an already typed title and other unsaved fields.
  // Only the dedicated personal-occasion editor needs a different layout.
  if(el.value==='occasion'||el.form.classList.contains('occasion-editor')){
   captureEditor();state.dialog={...state.dialog,kind:el.value,
    draftTitle:el.form.elements.namedItem('title')?.value||'',
    draftNotes:el.form.elements.namedItem('notes')?.value||''};
   const nextType=el.value==='occasion'?'occasion':'standard';if(state.dialog.drafts?.[nextType]){state.dialog.drafts[nextType].values.title=state.dialog.draftTitle;state.dialog.drafts[nextType].values.notes=state.dialog.draftNotes;}
   render();
  }
  return;
 }
 if(el.name==='occasionCalendar'&&el.closest('.occasion-editor')){
  const form=el.form;
  const greg=form.querySelector('[data-occasion-greg]'),egyptian=form.querySelector('[data-occasion-egy]');
  if(greg)greg.hidden=el.value!=='gregorian';
  if(egyptian)egyptian.hidden=el.value!=='egyptian';
  return;
 }
 if(el.name==='repeatScope'&&el.closest('.occasion-editor')){
  const form=el.form,item=schedule.items.find(i=>i.id===state.dialog?.id);
  if(!item)return;
  const day=el.value==='one'?
   occurrenceStartForDay(item,state.dialog?.occurrenceDay??item.startDay)??item.startDay:item.startDay;
  form.elements.namedItem('gregDate').value=isoDate(day);
  fillEditorDate(form,'',day);
  return;
 }
 if(el.name==='repeatScope'&&state.dialog?.id){
  const form=el.form,item=schedule.items.find(i=>i.id===state.dialog.id);
  if(item&&item.repeat!=='none'){
   const occurrence=occurrenceStartForDay(item,state.dialog?.occurrenceDay??item.startDay)??item.startDay;
   const anchor=el.value==='one'?occurrence:item.startDay;
   fillEditorDate(form,'',anchor);
   fillEditorDate(form,'end',anchor+Math.max(0,item.endDay-item.startDay));
   form.dataset.originalStart=String(anchor);form.dataset.originalEnd=String(anchor+Math.max(0,item.endDay-item.startDay));
   form.dataset.endDateTouched='';
   syncEndDateHint(form);
   const target=form.querySelector('.repeat-scope-date'),e=egy(anchor);
   if(target)target.textContent=T().date+' · '+N(e.day)+' '+monthName(e.month)+' '+N(e.year);
  }
  return;
 }
 
 if(['repeatEnd','repeatCount','repeatUntil','occasionRepeat'].includes(el.name)&&el.closest('#event-editor')){syncRepeatEnd(el.form);return;}
 if(el.name==='allDay'&&el.closest('#event-editor')){el.form.dataset.allDay=String(el.checked);return;}
 if(el.name==='repeat'&&el.closest('#event-editor')){
  const custom=el.form.querySelector('.custom-repeat');if(custom)custom.hidden=el.value!=='custom';
  syncRepeatPreview(el.form);syncRepeatEnd(el.form);return;
 }
 if(['repeatEvery','repeatUnit'].includes(el.name)&&el.closest('#event-editor')){syncRepeatPreview(el.form);syncRepeatEnd(el.form);return;}
 if(el.name==='language'&&LOCALES[el.value])prefs.language=el.value;
 else if(el.name==='gregorian')prefs.gregorian=el.checked;
 else if(el.name==='dynamicLighting')prefs.dynamicLighting=el.checked;
  else if(el.name==='showHolidays')prefs.showHolidays=el.checked;
 else if(el.name==='week')prefs.weeks[lang()]=Number(el.value);
 else if(el.hasAttribute('data-visible')){const s=loadScheduler();updateCalendar(s,el.dataset.visible,{visible:el.checked});if(!await saveScheduler(s))feedback(U('saveError'),{error:true});render();return;}
 else if(el.closest('#event-editor')&&['egyYear','egyMonth','egyDay','endEgyYear','endEgyMonth','endEgyDay'].includes(el.name)){
  const form=el.form,ending=el.name.startsWith('endEgy'),prefix=ending?'end':'';
  const ys=ending?'endEgyYear':'egyYear',ms=ending?'endEgyMonth':'egyMonth',ds=ending?'endEgyDay':'egyDay';
  const y=Number(form.elements.namedItem(ys).value),m=Number(form.elements.namedItem(ms).value),d=Number(form.elements.namedItem(ds).value);
  if(supportedYear(y)&&m>=1&&m<=13&&el.name!==ds){
   const count=monthDays({year:y,month:m}),dayField=form.elements.namedItem(ds);
   const chosen=Math.min(Math.max(1,d),count);
   dayField.innerHTML=Array.from({length:count},(_,i)=>'<option value="'+(i+1)+'">'+safe(N(i+1))+'</option>').join('');
   dayField.value=String(chosen);
  }
  const preview=form.querySelector('.date-preview[data-date-prefix="'+prefix+'"]');
  if(preview){
   try{const day=Number(form.elements.namedItem(ds).value),value=toGregorian({year:y,month:m,day});
    preview.textContent=value>=min()&&value<=max()?greg(value,{day:'numeric',month:'long',year:'numeric'}):'—';
   }catch{preview.textContent='—';}
  }
  if(ending)form.dataset.endDateTouched='1';
  else if(form.dataset.endDateTouched!=='1'){
   // Default end date follows the chosen start, preserving an existing span
   // unless the user independently chooses an end date.
   try{
    const start=toGregorian({year:y,month:m,day:Number(form.elements.namedItem(ds).value)});
    const duration=Math.max(0,Number(form.dataset.originalEnd)-Number(form.dataset.originalStart));
    const next=egy(clamp(start+duration));
    const endYear=form.elements.namedItem('endEgyYear'),endMonth=form.elements.namedItem('endEgyMonth');
    const endDay=form.elements.namedItem('endEgyDay');
    endYear.value=String(next.year);endMonth.value=String(next.month);
    endDay.innerHTML=Array.from({length:monthDays(next)},(_,i)=>'<option value="'+(i+1)+'">'+safe(N(i+1))+'</option>').join('');
    endDay.value=String(next.day);
    const endPreview=form.querySelector('.date-preview[data-date-prefix="end"]');
    if(endPreview)endPreview.textContent=greg(clamp(start+duration),{day:'numeric',month:'long',year:'numeric'});
   }catch{}
  }
  syncEndDateHint(form);
  return;
 }else return;
 const pending=savePrefs();render();syncKeyboard();
 try{await pending;}
 catch(error){
  console.error('Renpet preferences save failed',error);
  feedback(U('saveError'),{error:true,actions:[{label:U('retry'),run:()=>savePrefs().catch(()=>feedback(U('saveError'),{error:true}))}]});
 }
});
root.addEventListener('input',ev=>{if(ev.target.name==='query'){state.query=ev.target.value;const r=root.querySelector('.search-results');if(r)r.innerHTML=searchResults();}});
root.addEventListener('invalid',ev=>{
 if(ev.target.closest('#event-editor'))showEditorError(ev.target.form,lang()==='ar'?'أدخل عنوان الموعد':lang()==='cop'?'Ⲣⲁⲛ':'𓂋𓈖');
},true);
root.addEventListener('submit',async ev=>{
 if(ev.target.id==='event-editor'){ev.preventDefault();try{await submitEvent(ev.target);}catch(e){console.error('Renpet submit error',e);showEditorError(ev.target,lang()==='ar'?'تعذر حفظ الموعد':lang()==='cop'?'Ⲥⲱⲛϩ':'𓏞');}}
 const form=ev.target;
 if(form.hasAttribute('data-calendar-form')){
  ev.preventDefault();const f=new FormData(form),next=loadScheduler(),name=String(f.get('name')||'').trim();
  if(!name){showEditorError(form,T().name);return;}
  updateCalendar(next,form.dataset.calendarForm,{name,color:String(f.get('color'))});
  if(await saveScheduler(next)){state.editCalendar=null;render();}else showEditorError(form,U('saveError'));return;
 }
 if(form.hasAttribute('data-calendar-delete')){
  ev.preventDefault();const f=new FormData(form),destination=String(f.get('destination')||''),id=form.dataset.calendarDelete;
  if(!destination||destination===id||!schedule.calendars.some(c=>c.id===destination)){showEditorError(form,U('destination'));return;}
  const next=loadScheduler();if(removeCalendar(next,id,destination)&&await saveScheduler(next)){state.deleteCalendar=null;render();}else showEditorError(form,U('saveError'));return;
 }
 if(form.id==='new-calendar'){
  ev.preventDefault();const f=new FormData(form),next=loadScheduler();
  if(!createCalendar(next,f.get('name'),f.get('color'))){showEditorError(form,T().name);return;}
  if(await saveScheduler(next))render();else showEditorError(form,U('saveError'));
 }

});
// One gesture owner: drag from event body to move; stretch bottom grip to
// resize in 15-minute increments. iOS pointer capture prevents the page swipe
// handler from stealing the gesture; regular scroll works outside events.
let activeDrag=null,suppressEditUntil=0;
const snap=n=>Math.round(n/15)*15;
root.addEventListener('pointerdown',ev=>{
 const block=ev.target.closest('.timeline-event[data-edit]');
 if(!block||ev.button!==0||ev.target.closest('[data-quick-delete]'))return;
 // Fingers may scroll from the event text. Only an explicit grip owns a
 // touch drag; mouse/pen users can still drag the card body as before.
 const moveGrip=ev.target.closest('.event-move');
 const resizeGrip=ev.target.closest('.event-resize');
 if(ev.pointerType==='touch'&&!moveGrip&&!resizeGrip)return;
 if(block.dataset.short==='true'&&ev.pointerType==='touch')return;
 const item=loadScheduler().items.find(i=>i.id===block.dataset.edit);
 if(!item||item.allDay||item.startDay!==item.endDay)return;
 const anchor=Number(block.dataset.occurrence);
 if(item.repeat!=='none'&&occurrenceStartForDay(item,anchor)!==anchor)return;
 // WebKit can retarget a captured mouse/pointer at the adjacent event body,
 // especially when the touch grip is under a responsive or RTL overlay.
 // Geometry at pointerdown is the stable authority for a resize hit.
 const grip=block.querySelector('.event-resize');
 const gripBox=grip?.getBoundingClientRect();
 const onGrip=Boolean(resizeGrip)||
  (!moveGrip&&Boolean(gripBox&&ev.clientY>=gripBox.top-1&&ev.clientY<=gripBox.bottom+1&&
   ev.clientX>=gripBox.left&&ev.clientX<=gripBox.right));
 const mode=onGrip?'resize':'move';
 const main=root.querySelector('#main-content');
 activeDrag={id:item.id,occurrenceDay:anchor,pointerId:ev.pointerId,mode,y:ev.clientY,scrollAtStart:main?.scrollTop||0,start:item.startMinutes,
  end:item.endMinutes||item.startMinutes+60,block,moved:false};
 try{block.setPointerCapture?.(ev.pointerId);}catch{}
});
root.addEventListener('pointermove',ev=>{
 const drag=activeDrag;if(!drag||ev.pointerId!==drag.pointerId)return;
 const main=root.querySelector('#main-content');
 if(main&&drag.moved){
  const bounds=main.getBoundingClientRect();
  if(ev.clientY>bounds.bottom-42)main.scrollTop+=16;
  else if(ev.clientY<bounds.top+42)main.scrollTop-=16;
 }
 const pixels=ev.clientY-drag.y+(main?.scrollTop||0)-drag.scrollAtStart;
 const delta=snap(pixels/64*60);
 if(!drag.moved&&Math.abs(pixels)>=12&&delta!==0)drag.moved=true;
 if(!drag.moved)return;
 ev.preventDefault();
 const duration=Math.max(15,drag.end-drag.start);
 const start=drag.mode==='move'?Math.max(0,Math.min(1440-duration,drag.start+delta)):drag.start;
 const end=drag.mode==='resize'?Math.max(start+15,Math.min(1440,drag.end+delta)):start+duration;
 drag.next={start,end};
 drag.block.style.top=Math.min(start/60*64,24*64-46)+'px';
 drag.block.style.height=Math.max(46,(end-start)/60*64-3)+'px';
 drag.block.dataset.dragPreview='true';
 const label=drag.block.querySelector('.event-drag small');
 if(label)label.innerHTML=timeHtml(start,lang())+' – '+timeHtml(end,lang());
});
function finishDrag(ev,cancel=false){
 const drag=activeDrag;if(!drag||ev.pointerId!==drag.pointerId)return;
 activeDrag=null;
 if(!drag.moved||cancel||!drag.next||
    (drag.next.start===drag.start&&drag.next.end===drag.end)){
  if(drag.moved)render();return;
 }
 // Keep the block as a temporary visual preview, not a persisted change.
 // Only the editor Save button writes the revised minutes to IndexedDB.
 suppressEditUntil=Date.now()+550;
 openEditor({id:drag.id,occurrenceDay:drag.occurrenceDay,draftStart:drag.next.start,draftEnd:drag.next.end});
 const editor=root.querySelector('#event-editor');
 if(editor){
  editor.querySelector('.sheet-head strong')?.setAttribute('aria-live','polite');
  editor.querySelector('.save-button')?.focus();
 }
}
root.addEventListener('pointerup',ev=>finishDrag(ev));
root.addEventListener('pointercancel',ev=>finishDrag(ev,true));
root.addEventListener('lostpointercapture',ev=>finishDrag(ev,true),true);
root.addEventListener('click',ev=>{
 if(Date.now()<suppressEditUntil&&ev.target.closest('[data-edit]')){
  ev.stopImmediatePropagation();ev.preventDefault();
 }
},true);
root.addEventListener('keydown',ev=>{
 const menu=ev.target.closest('.view-menu');if(menu&&['ArrowDown','ArrowUp','Home','End'].includes(ev.key)){
  ev.preventDefault();const options=[...menu.querySelectorAll('button')],at=options.indexOf(ev.target),next=ev.key==='Home'?0:ev.key==='End'?options.length-1:(at+(ev.key==='ArrowDown'?1:-1)+options.length)%options.length;options[next].focus();return;
 }
 const cell=ev.target.closest('.date[data-date]');
 if(cell&&['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','PageUp','PageDown'].includes(ev.key)){
  ev.preventDefault();let day=Number(cell.dataset.date);const w=Number(cell.closest('[data-week]')?.dataset.week)||week();
  if(ev.key==='ArrowLeft'||ev.key==='ArrowRight')day+=(ev.key==='ArrowRight'?1:-1)*(lang()==='ar'?-1:1);
  if(ev.key==='ArrowUp'||ev.key==='ArrowDown')day+=ev.key==='ArrowDown'?w:-w;
  if(ev.key==='Home'||ev.key==='End'){const row=[...cell.parentElement.querySelectorAll('[data-date]')];day=Number((ev.key==='Home'?row[0]:row.at(-1)).dataset.date);}
  if(ev.key==='PageUp'||ev.key==='PageDown'){const e=egy(day),next=adjacent(e,ev.key==='PageDown'?1:-1);if(next)day=monthStart(next)+Math.min(e.day,monthDays(next))-1;}
  focusCalendarDay(day);return;
 }
 const card=ev.target.closest('.year-month,.epagomenal-tile');
 if(card&&['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(ev.key)){
  ev.preventDefault();const cards=[...card.closest('.year-overview').querySelectorAll('[data-open-month]')],at=cards.indexOf(card);
  const columns=Number(getComputedStyle(card.closest('.year-overview')).getPropertyValue('--year-columns'))||2;
  const delta=ev.key==='ArrowDown'?columns:ev.key==='ArrowUp'?-columns:(ev.key==='ArrowRight'?1:-1)*(lang()==='ar'?-1:1);
  const next=ev.key==='Home'?0:ev.key==='End'?cards.length-1:Math.max(0,Math.min(cards.length-1,at+delta));
  root.querySelectorAll('.year-month,.epagomenal-tile').forEach(el=>el.tabIndex=-1);state.keyboardMonth={year:Number(cards[next].dataset.year||egy(state.focus).year),month:Number(cards[next].dataset.openMonth)};cards[next].tabIndex=0;cards[next].focus();return;
 }
 const picker=ev.target.closest('.time-picker-host');
 if(picker&&!picker.hidden){
  if(ev.key==='Enter'){ev.preventDefault();closeTimeEditor(ev.target.closest('form'),true,lang());return;}
  if(ev.key==='Escape'){ev.preventDefault();closeTimeEditor(ev.target.closest('form'),false,lang());return;}
  if(['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(ev.key)){
   ev.preventDefault();const field=ev.target.hasAttribute('data-time-minute')?'minute':'hour';
   if(['ArrowLeft','ArrowRight'].includes(ev.key)){picker.querySelector(ev.key==='ArrowLeft'?'[data-time-hour].selected':'[data-time-minute].selected')?.focus();return;}
   const limit=field==='hour'?(picker.dataset.field==='end'?25:24):60;
   const next=(Number(picker.dataset[field])+(ev.key==='ArrowDown'?1:-1)+limit)%limit;
   updateTimeChoice(ev.target.closest('form'),field,next,lang());picker.querySelector('[data-time-'+field+'="'+next+'"]')?.focus();return;
  }
 }
 const resize=ev.target.closest('.event-resize');
 if(resize&&(ev.key==='ArrowUp'||ev.key==='ArrowDown')){
  ev.preventDefault();
  const block=resize.closest('.timeline-event[data-edit]');
  const item=schedule.items.find(i=>i.id===block.dataset.edit);
  if(!item||item.startDay!==item.endDay)return;
  const occurrenceDay=Number(block.dataset.occurrence);
  if(item.repeat!=='none'&&occurrenceStartForDay(item,occurrenceDay)!==occurrenceDay)return;
  const nextEnd=Math.max(item.startMinutes+15,Math.min(1440,item.endMinutes+(ev.key==='ArrowDown'?15:-15)));
  openEditor({id:item.id,occurrenceDay,draftStart:item.startMinutes,draftEnd:nextEnd});root.querySelector('#event-editor .save-button')?.focus();
  return;
 }
 const edit=ev.target.closest('.event-drag[role=button]');
 if(edit&&(ev.key==='Enter'||ev.key===' ')){
  ev.preventDefault();openEditor({id:edit.closest('[data-edit]').dataset.edit,occurrenceDay:Number(edit.closest('[data-occurrence]')?.dataset.occurrence??state.focus)});
 }
});
document.addEventListener('click',ev=>{
 if(state.viewMenu&&!ev.target.closest('[data-view-menu],.view-menu')){state.viewMenu=false;render();}
 if(ev.target.closest('.sheet-overlay,[data-cancel-editor],[data-discard-draft],[data-return-search]'))return;
 // Single click-away convention for inline search; dialogs and keyboard
 // have their own backdrops and should not conflict with this handler.
 if(state.search&&!state.dialog&&!ev.target.closest('.search-panel')&&!ev.target.closest('[data-search]')&&!ev.target.closest('.renpet-keyboard')){
  state.search=false;state.query='';render();
 }
});
document.addEventListener('visibilitychange',()=>{if(!document.hidden){tickCalendar();syncCurrentTimeLine();}});
document.addEventListener('keydown',ev=>{if(ev.key==='Escape'&&!ev.defaultPrevented){
  const form=root.querySelector('#event-editor');if(form?.querySelector('.time-picker-host:not([hidden])')){ev.preventDefault();closeTimeEditor(form,false,lang());return;}
  if(document.querySelector('#renpet-keyboard:not([hidden])')){ev.preventDefault();closeKeyboard();return;}
  if(state.viewMenu){state.viewMenu=false;render();root.querySelector('[data-view-menu]')?.focus();return;}
  if(state.festivalDetail){state.festivalDetail=null;render();}
  else if(state.dialog)dismissEditor();
  else if(state.crowdedGroup!==null)dismissCrowdedGroup();
  else if(state.panel){state.panel=null;render();}
  else if(state.search){state.search=false;render();}
 }});
function syncAgendaLayout(){
 const pane=root.querySelector('.ux-panel[data-panel="appointments"]');if(!pane)return;
 const side=document.documentElement.dataset.renpetLayout==='tablet-split';
 if(pane.classList.contains('agenda-pane')===side)return;
 pane.classList.toggle('agenda-pane',side);pane.setAttribute('role',side?'complementary':'dialog');
 if(side)pane.removeAttribute('aria-modal');else pane.setAttribute('aria-modal','true');
 document.body.classList.toggle('agenda-pane-open',side);
 const backdrop=root.querySelector('.ux-panel-backdrop');if(side)backdrop?.remove();else if(!backdrop){const element=document.createElement('div');element.className='ux-panel-backdrop';element.dataset.dismissPanel='';pane.before(element);}
 syncModalFocus();
}
window.addEventListener('resize',syncAgendaLayout,{passive:true});
let alertCheckRunning=false,lastAlertCheck=Date.now()-15*60000;
async function processForegroundAlerts(){
 if(alertCheckRunning||document.hidden||!data)return;alertCheckRunning=true;
 try{
  const now=new Date();let ledger=await readRecord('alerts')||{};
  let due=dueAlerts(schedule,now,{since:Math.max(lastAlertCheck,now.getTime()-15*60000),delivered:ledger});
  if(!due.length){lastAlertCheck=now.getTime();return;}
  for(let attempt=0;attempt<3;attempt++){
   const next=Object.fromEntries(Object.entries(ledger).filter(([,timestamp])=>Number(timestamp)>now.getTime()-30*86400000));
   for(const alert of due)next[alert.key]=now.getTime();
   try{await writeRecord('alerts',next);break;}catch(error){
    if(!(error instanceof StorageConflictError)||attempt===2)throw error;
    ledger=await readRecord('alerts')||{};due=due.filter(alert=>!ledger[alert.key]);
   }
  }
  lastAlertCheck=now.getTime();if(!due.length)return;
  const missed=due.length>1||due.some(alert=>now.getTime()-alert.trigger>60000);
  const message=(missed?U('missed'):U('alertsDue'))+' · '+due.map(alert=>alert.item.title).join(' · ');
  feedback(message);
  if(typeof Notification!=='undefined'&&Notification.permission==='granted'){
   try{new Notification('Renpet',{body:message,tag:'renpet-foreground'});}catch{/* In-app fallback remains visible. */}
  }
 }catch(error){console.warn('Renpet foreground alerts unavailable',error);}
 finally{alertCheckRunning=false;}
}
async function checkOfflineStatus(retry=false){
 if(!('serviceWorker' in navigator)){offlineState='offlineError';return;}
 try{
  const registration=await navigator.serviceWorker.getRegistration();if(retry)await registration?.update();
  const worker=registration?.active;
  if(!worker){offlineState='offlineLoading';return;}
  const ready=await new Promise(resolve=>{
   const channel=new MessageChannel(),timeout=setTimeout(()=>resolve(false),5000);
   channel.port1.onmessage=event=>{clearTimeout(timeout);resolve(event.data?.ready===true);channel.port1.close();};
   worker.postMessage({type:'RENPET_OFFLINE_STATUS'},[channel.port2]);
  });
  offlineState=ready?'offlineReady':'offlineError';
 }catch{offlineState='offlineError';}
 const status=root.querySelector('.offline-status');if(status)status.textContent=U(offlineState);
}
document.addEventListener('renpet:data-committed',event=>{
 const committed=event.detail;if(!validateSchedulerData(committed?.scheduler))return;
 // Storage has committed atomically; update the view synchronously before Data
 // renders Result, so the displayed language and the next editor use that revision.
 schedule=structuredClone(committed.scheduler);scheduleRevision=recordRevision('scheduler');
 if(committed.preferences)prefs={...prefs,...structuredClone(committed.preferences)};
 preferencesRevision=recordRevision('preferences');preferenceWriter=null;
 state.saveNotice=false;render();syncKeyboard();
});
document.addEventListener('visibilitychange',()=>{if(!document.hidden)void processForegroundAlerts();});
window.addEventListener('online',()=>void checkOfflineStatus());
async function init(){
 try{
  const persisted=await readRecord('scheduler');
  scheduleRevision=recordRevision('scheduler');
  const savedPrefs=await readRecord('preferences');
  preferencesRevision=recordRevision('preferences');
  if(persisted!==undefined){
   if(!validateSchedulerData(persisted)){
    showSchedulerRecovery(root,persisted);
    return;
   }
   schedule=persisted;
  }
  if(savedPrefs){if(LOCALES[savedPrefs.language])prefs.language=savedPrefs.language;if(typeof savedPrefs.gregorian==='boolean')prefs.gregorian=savedPrefs.gregorian;if(typeof savedPrefs.dynamicLighting==='boolean')prefs.dynamicLighting=savedPrefs.dynamicLighting;if(typeof savedPrefs.showHolidays==='boolean')prefs.showHolidays=savedPrefs.showHolidays;if(savedPrefs.weeks&&typeof savedPrefs.weeks==='object')prefs.weeks=savedPrefs.weeks;}
  void savePrefs();
  void requestPersistentStorage().catch(console.warn);
  const r=await fetch('./data.json');if(!r.ok)throw Error('Calendar data unavailable');data=await r.json();
  try{festivalCatalog=await loadFestivalCatalog();festivalLoadError=null;}
  catch(error){festivalCatalog={sources:[]};festivalLoadError=String(error?.message||error);
   console.warn('Renpet public occasions unavailable:',error);}
  state.focus=clamp(state.focus);render();setInterval(tickCalendar,60000);globalThis.RenpetBoot?.ready();if(typeof document.createElement==='function')initKeyboard(()=>lang());void (lang()==='egy'?primeEgyptianLexicon():lang()==='cop'?primeCopticLexicon():Promise.resolve());
  void processForegroundAlerts();setInterval(()=>void processForegroundAlerts(),30000);
  if('serviceWorker' in navigator){navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'}).then(async registration=>{registration.addEventListener('updatefound',()=>{registration.installing?.addEventListener('statechange',()=>{if(registration.active)void checkOfflineStatus();});});await registration.update();void checkOfflineStatus();}).catch(()=>{offlineState='offlineError';});}
 }catch(e){root.textContent='Renpet: '+e.message;console.error(e);globalThis.RenpetBoot?.fail(e.message);}
}
init();


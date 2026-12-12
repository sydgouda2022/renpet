import {createBackup,parseBackup} from './backup-core.mjs';
import {readRecord,writeRecords,recordRevision,StorageConflictError} from './storage.js';
import {emptyState,validateSchedulerData,createItem,upsertItem,removeItem,ensureSavedItemVisible,occursOn} from './scheduler.js';
import {exportICS,eventUID} from './ics-core.mjs';
import {parseICS} from './ics-import.mjs';
import {dayNumber} from './calendar.js';
import {syncModalFocus} from './dialog-focus.mjs';
import {copy} from './ux-copy.mjs';
import {WORDS} from './ui-words.js';
const safe=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const lang=()=>document.body.dataset.language||'ar';
const U=key=>copy(lang(),key),T=()=>WORDS[lang()];
let overlay=null,previousFocus=null,flow={},closeCallback=null,busy=false;
const stamp=()=>new Date().toISOString().slice(0,10);
function download(text,filename,mime='application/json;charset=utf-8'){
 const url=URL.createObjectURL(new Blob([text],{type:mime}));
 const a=document.createElement('a');a.href=url;a.download=filename;document.body.append(a);a.click();a.remove();
 setTimeout(()=>URL.revokeObjectURL(url),10000);return filename;
}
function close(){
 if(!overlay||busy)return;overlay.remove();overlay=null;flow={};
 syncModalFocus();if(previousFocus?.isConnected)previousFocus.focus();closeCallback?.();closeCallback=null;
}
async function records(){
 const [scheduler,preferences,snapshot]=await Promise.all([readRecord('scheduler'),readRecord('preferences'),readRecord('restoreSnapshot')]);
 return {value:{scheduler:scheduler??emptyState(),preferences:preferences??{language:'ar',gregorian:true,showHolidays:true,dynamicLighting:true,weeks:{}}},snapshot,
  revisions:Object.fromEntries(['scheduler','preferences','restoreSnapshot'].map(key=>[key,recordRevision(key)]))};
}
const counts=result=>['total','ready','needsReview','skipped','duplicate','unsupported','invalid','cancelled'].map(key=>{
 const n=key==='ready'?result.imported:result[key]||0;return '<div><dt>'+safe(U(key))+'</dt><dd>'+n+'</dd></div>';
}).join('');
// Kept public for import count consumers and regression fixtures.
export function icsImportSummary(result,matchedCancellations,language='ar'){
 const c=Number(matchedCancellations)||0;
 if(language==='ar')return ['نتيجة قراءة ملف ICS:','مواعيد جاهزة للإضافة: '+result.imported,'مواعيد مكررة: '+result.duplicate,'مواعيد غير مدعومة: '+result.unsupported,'مواعيد غير صالحة: '+result.invalid,'إلغاءات مطابقة: '+c,...(result.cancelled>c?['إلغاءات غير مطابقة: '+(result.cancelled-c)]:[])].join('\n');
 return ['ICS · +'+result.imported+' · ='+result.duplicate,'⚠ '+result.unsupported+' · ! '+result.invalid,'−'+c+(result.cancelled>c?' · ?'+(result.cancelled-c):'')].join('\n');
}
function setError(message){flow.error=message;render();overlay.querySelector('[role="alert"]')?.focus();}
function previewICS(){
 const state=flow.base.value.scheduler;
 flow.parsed=parseICS(flow.source,{...flow.limits,reviewDecisions:flow.decisions,
  defaultTitle:T().event,knownUIDs:state.items.flatMap(item=>[item.importUID,eventUID(item)]).filter(Boolean),knownSeriesIds:state.items.map(item=>item.id)});
 flow.reviews??=flow.parsed.review;
 flow.cancellations=flow.parsed.cancellations.filter(uid=>state.items.some(item=>item.importUID===uid));
}
function reviewMarkup(){
 return (flow.reviews||flow.parsed.review).map(entry=>'<section class="import-review" data-review-status="'+(flow.decisions[entry.uid]?.action==='skip'?'skipped':flow.parsed.review.some(row=>row.uid===entry.uid)?'needs-review':'accepted')+'"><h3>'+safe(entry.item.title)+'</h3><p lang="ar">'+safe(U('reviewHelp'))+'</p>'+entry.fields.map(field=>
  '<details><summary>'+safe(T()[field.key]||field.key)+' · '+field.original.length+' / '+field.limit+'</summary><label>'+safe(U('original'))+'<textarea readonly>'+safe(field.original)+'</textarea></label><label>'+safe(U('shortened'))+'<textarea readonly>'+safe(field.proposed)+'</textarea></label></details><label class="check-row"><input type="checkbox" data-review-uid="'+safe(entry.uid)+'" data-review-field="'+field.key+'" '+(flow.decisions[entry.uid]?.fields?.includes(field.key)?'checked':'')+'>'+safe(U('shorten'))+' · '+safe(T()[field.key])+'</label>').join('')+'<button type="button" data-review-skip="'+safe(entry.uid)+'">'+safe(U('skip'))+'</button></section>').join('');
}
function previewMarkup(){
 if(flow.mode==='ics'){
  const result=flow.parsed;
  return '<p lang="ar">'+safe(U('importHint'))+'</p><dl class="import-counts">'+counts(result)+'</dl><p lang="ar">إلغاءات مطابقة: '+flow.cancellations.length+' · إلغاءات غير مطابقة: '+(result.cancelled-flow.cancellations.length)+'</p>'+reviewMarkup()+
   '<details class="import-items"><summary>'+safe(U('ready'))+' · '+result.items.length+'</summary>'+result.items.map(item=>'<p>'+safe(item.title)+' · '+safe(item.allDay?T().allDay:T().start+' '+String(Math.floor(item.startMinutes/60)).padStart(2,'0')+':'+String(item.startMinutes%60).padStart(2,'0'))+'</p>').join('')+'</details>'+
   (result.issues?.length?'<details><summary>'+safe(U('review'))+'</summary>'+result.issues.map(issue=>'<p>'+safe(issue.title||issue.uid)+' · '+safe(U(issue.type))+' · '+safe(U(issue.reason))+'</p>').join('')+'</details>':'')+
   '<button type="button" class="primary" data-flow-apply '+(!result.imported&&!flow.cancellations.length?'disabled':'')+'>'+safe(U('apply'))+' · '+(result.imported+flow.cancellations.length)+'</button>';
 }
 const parsed=flow.parsed,old=flow.base.value.scheduler;
 return '<p lang="ar">'+safe(U('replaceWarning'))+'</p><p>'+safe(flow.fileDate||'')+'</p><dl class="import-counts"><div><dt>'+safe(T().event)+'</dt><dd>'+old.items.length+' → '+parsed.scheduler.items.length+'</dd></div><div><dt>'+safe(T().calendars)+'</dt><dd>'+old.calendars.length+' → '+parsed.scheduler.calendars.length+'</dd></div></dl><button type="button" class="primary" data-flow-apply>'+safe(U('apply'))+'</button>';
}
function render(){
 if(!overlay)return;overlay.dir=document.documentElement.dir;
 const step=flow.step||'choose';
 overlay.innerHTML='<section class="renpet-backup-panel" role="dialog" aria-modal="true" aria-labelledby="renpet-backup-heading" aria-busy="'+busy+'"><header class="renpet-backup-head">'+
  (step!=='choose'?'<button type="button" data-flow-back>'+safe(T().previous)+'</button>':'<button type="button" data-data-back>'+safe(U('backSettings'))+'</button>')+
  '<h2 id="renpet-backup-heading" tabindex="-1" data-panel-heading>'+safe(T().dataAndBackup)+'</h2><button type="button" data-data-close>'+safe(U('close'))+'</button></header><div class="renpet-backup-body">'+
  (flow.error?'<p class="event-error" role="alert" tabindex="-1">'+safe(flow.error)+'</p>':'')+
  (step==='choose'?'<section><h3>'+safe(U('exportJSON'))+'</h3><p lang="ar">نسخة كاملة من مواعيد رنبت وتقاويمه وإعداداته، محفوظة على جهازك.</p><button type="button" data-backup="export">'+safe(U('exportJSON'))+'</button><button type="button" data-backup="import">'+safe(U('restore'))+'</button></section><section><h3>'+safe(U('exportICS'))+'</h3><p lang="ar">إضافة مواعيد من تطبيق آخر أو تصديرها إليه. التكرار الشهري والسنوي المصري يُصدّر كمواعيد مستقلة خلال سنة سابقة وعشر سنوات قادمة؛ استخدم JSON للاحتفاظ بالسلسلة كاملة.</p><button type="button" data-backup="ics">'+safe(U('exportICS'))+'</button><button type="button" data-backup="import-ics">'+safe(U('importICS'))+'</button></section><button type="button" data-backup="undo" '+(!flow.hasSnapshot?'hidden':'')+'>'+safe(U('undo'))+'</button>':
   step==='file'?'<p>'+safe(flow.mode==='ics'?U('importICS'):U('restore'))+'</p><label>'+safe(U('choose'))+'<input type="file" data-flow-file accept="'+(flow.mode==='ics'?'.ics,text/calendar':'.json,application/json')+'"></label>':
   step==='preview'?'<ol class="data-steps" aria-label="'+safe(U('preview'))+'"><li>'+safe(U('choose'))+'</li><li aria-current="step">'+safe(U('preview'))+'</li><li>'+safe(U('apply'))+'</li></ol><h3>'+safe(flow.filename)+'</h3>'+previewMarkup():
   '<div class="data-result" role="status"><h3>'+safe(flow.message)+'</h3><p>'+safe(flow.filename||'')+'</p>'+(flow.canUndo?'<button type="button" data-backup="undo">'+safe(U('undo'))+'</button>':'')+'</div>')+'</div></section>';
 overlay.querySelectorAll('button,input').forEach(el=>el.disabled=busy||el.disabled);
 syncModalFocus();
}
async function chooseFile(file){
 if(!file)return;
 busy=true;render();
 try{
  if(file.size>5*1024*1024)throw Error('File size');
  flow.source=await file.text();flow.filename=file.name;flow.decisions={};flow.base=await records();
  if(flow.mode==='ics'){
   const response=await fetch('./data.json');if(!response.ok)throw Error('Limits unavailable');const limits=await response.json();
   flow.limits={minDay:dayNumber(limits.min_date),maxDay:dayNumber(limits.max_date)};previewICS();
  }else {flow.parsed=parseBackup(flow.source);flow.fileDate=JSON.parse(flow.source).exportedAt;}
  flow.step='preview';flow.error=null;
 }catch(error){console.warn('Renpet file review failed',error);flow.error=U('fileError');}
 finally{busy=false;render();}
}
async function apply(){
 if(busy)return;busy=true;render();
 try{
  const before=flow.base.value;let next;
  if(flow.mode==='ics'){
   next={scheduler:structuredClone(before.scheduler)};
   for(const uid of flow.cancellations)for(const item of next.scheduler.items.filter(item=>item.importUID===uid))removeItem(next.scheduler,item.id);
   for(const source of flow.parsed.items){
    const item={...createItem({...source,calendarId:next.scheduler.calendars[0].id}),importUID:source.importUID,excludedDays:source.excludedDays??[]};
    ensureSavedItemVisible(next.scheduler,item);upsertItem(next.scheduler,item);
   }
   if(!validateSchedulerData(next.scheduler))throw Error('Invalid import');
  }else next=flow.parsed;
  // Preview revisions are captured before review. Never reread them just before
  // writing: doing so would allow another tab's edits to be overwritten.
  await writeRecords({...next,restoreSnapshot:{...before,savedAt:new Date().toISOString()}},{expectedRevisions:flow.base.revisions});
  document.dispatchEvent(new CustomEvent('renpet:data-committed',{detail:{...next,preferences:next.preferences??before.preferences}}));
  flow={step:'result',message:U(flow.mode==='ics'?'imported':'restored'),filename:flow.filename,hasSnapshot:true,canUndo:true};
 }catch(error){console.error('Renpet data apply failed',error);flow.error=U(error instanceof StorageConflictError?'conflict':'saveError');}
 finally{busy=false;render();}
}
async function action(name){
 if(busy)return;
 if(name==='import'||name==='import-ics'){flow={step:'file',mode:name==='import'?'restore':'ics',hasSnapshot:flow.hasSnapshot};render();return;}
 if(name==='undo'){
  const base=await records();if(!base.snapshot){setError(U('nothingReady'));return;}
  flow={step:'preview',mode:'restore',base,parsed:parseBackup(createBackup(base.snapshot)),fileDate:base.snapshot.savedAt,filename:U('undo')};render();return;
 }
 const current=await records();let filename;
 if(name==='export')filename=download(createBackup(current.value),'renpet-'+stamp()+'.json');
 if(name==='ics'){const result=exportICS(current.value.scheduler,occursOn);filename=download(result.text,'renpet-'+stamp()+'.ics','text/calendar;charset=utf-8');}
 flow={step:'result',message:U('exported'),filename,hasSnapshot:Boolean(current.snapshot)};render();
}
export function openBackup({onClose}={}){
 if(overlay)return;previousFocus=document.activeElement;closeCallback=onClose;
 overlay=document.createElement('div');overlay.className='renpet-backup-overlay';overlay.dir=document.documentElement.dir;flow={step:'choose'};
 document.body.append(overlay);render();
 void readRecord('restoreSnapshot').then(snapshot=>{if(overlay){flow.hasSnapshot=Boolean(snapshot);if(flow.step==='choose')render();}}).catch(()=>setError(U('saveError')));
 overlay.addEventListener('click',async event=>{
  if(event.target===overlay||event.target.closest('[data-data-close],[data-data-back]')){close();return;}
  if(event.target.closest('[data-flow-back]')){flow={step:'choose',hasSnapshot:flow.hasSnapshot};render();return;}
  if(event.target.closest('[data-flow-apply]')){await apply();return;}
  const skip=event.target.closest('[data-review-skip]');if(skip){flow.decisions[skip.dataset.reviewSkip]={action:'skip'};previewICS();render();return;}
  const name=event.target.closest('[data-backup]')?.dataset.backup;
  if(name)try{await action(name);}catch(error){console.warn(error);setError(U('fileError'));}
 });
 overlay.addEventListener('change',event=>{
  if(event.target.matches('[data-flow-file]')){void chooseFile(event.target.files?.[0]);return;}
  const field=event.target.closest('[data-review-field]');if(field){
   const decision=flow.decisions[field.dataset.reviewUid]??={action:'shorten',fields:[]};decision.action='shorten';decision.fields??=[];
   decision.fields=event.target.checked?[...new Set([...decision.fields,field.dataset.reviewField])]:decision.fields.filter(key=>key!==field.dataset.reviewField);
   previewICS();render();
  }
 });
}
document.addEventListener('keydown',event=>{if(event.key==='Escape'&&overlay){event.preventDefault();event.stopImmediatePropagation();close();}},true);

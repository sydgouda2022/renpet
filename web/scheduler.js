import {toEgyptian,toGregorian,monthLength} from './calendar.js';

export const DEFAULT_CALENDARS=[
 {id:'personal',name:{ar:'شخصي',cop:'ⲛⲟⲩⲓ',egy:'𓀀'},color:'#187568',visible:true},
 {id:'work',name:{ar:'العمل',cop:'ⲃⲱⲕ',egy:'𓂋𓐍𓏏'},color:'#C8A24A',visible:true},
 {id:'home',name:{ar:'المنزل',cop:'ⲏⲓ',egy:'𓉐'},color:'#2C8C7E',visible:true},
];

const copy=value=>structuredClone(value);
const uid=()=>crypto.randomUUID();
export function emptyState(){return {calendars:copy(DEFAULT_CALENDARS),items:[]};}
export const REPEAT_RULES=Object.freeze(['none','daily','egy10','egyMonthly','egyYearly','gregYearly','custom']);
export const CUSTOM_UNITS=Object.freeze(['day','decan','month','year']);
export const MAX_REPEAT_INTERVAL=365;
export function validateSchedulerData(state){
 if(!state||!Array.isArray(state.calendars)||!state.calendars.length||!Array.isArray(state.items))return false;
 const calendars=new Set(),ids=new Set();
 for(const c of state.calendars){
  if(!c||typeof c.id!=='string'||!c.id||calendars.has(c.id)||!/^#[0-9a-f]{6}$/i.test(c.color)||!c.name||typeof c.name!=='object')return false;
  calendars.add(c.id);
 }
 for(const i of state.items){
  if(!i||typeof i.id!=='string'||!i.id||ids.has(i.id)||!calendars.has(i.calendarId)||!['event','reminder'].includes(i.kind)||typeof i.title!=='string'||!i.title.trim()||i.title.length>200)return false;
  if(!Number.isInteger(i.startDay)||!Number.isInteger(i.endDay)||i.endDay<i.startDay||i.endDay-i.startDay>3660)return false;
  if(!Number.isInteger(i.startMinutes)||i.startMinutes<0||i.startMinutes>=1440||!Number.isInteger(i.endMinutes)||i.endMinutes<0||i.endMinutes>1440)return false;
  if(!REPEAT_RULES.includes(i.repeat)||!['none','atTime','5min','15min','1hour','1day'].includes(i.alert))return false;
  if(i.repeatEnd!==undefined&&!validRepeatEnd(i.repeatEnd,i.startDay))return false;
  if(i.occasionType!==undefined&&(!['birthday','anniversary','other'].includes(i.occasionType)||!['gregorian','egyptian'].includes(i.occasionCalendar)))return false;
  if(i.repeat==='custom'&&(!Number.isInteger(i.repeatEvery)||i.repeatEvery<1||i.repeatEvery>MAX_REPEAT_INTERVAL||!CUSTOM_UNITS.includes(i.repeatUnit)))return false;
  if(typeof i.location!=='string'||i.location.length>300||typeof i.notes!=='string'||i.notes.length>4000)return false;
  if(!Array.isArray(i.excludedDays||[])||!Array.isArray(i.completedDays||[]))return false;
  ids.add(i.id);
 }
 return true;
}
export function createItem(values){
 const now=new Date().toISOString();
 return {
  id:uid(),kind:values.kind==='reminder'?'reminder':'event',title:String(values.title||'').trim(),
  startDay:Number(values.startDay),endDay:Number.isInteger(values.endDay)?values.endDay:Number(values.startDay),
  startMinutes:Number.isInteger(values.startMinutes)?values.startMinutes:540,
  endMinutes:Number.isInteger(values.endMinutes)?values.endMinutes:600,
  allDay:Boolean(values.allDay),location:String(values.location||'').trim(),notes:String(values.notes||'').trim(),
  calendarId:String(values.calendarId||'personal'),alert:String(values.alert||'none'),repeat:String(values.repeat||'none'),
  ...(values.occasionType?{occasionType:String(values.occasionType),occasionCalendar:String(values.occasionCalendar||'gregorian')}:{}),
  ...(values.repeat==='custom'?{repeatEvery:Number(values.repeatEvery),repeatUnit:String(values.repeatUnit)}:{}),
  ...(values.repeatEnd?{repeatEnd:copy(values.repeatEnd)}:{}),
  completed:Boolean(values.completed),completedDays:Array.isArray(values.completedDays)?values.completedDays:[],createdAt:now,updatedAt:now
 };
}
export function validRepeatEnd(end,startDay){
 return Boolean(end&&(['never'].includes(end.kind)||
  (end.kind==='onDate'&&Number.isInteger(end.untilDay)&&end.untilDay>=startDay)||
  (end.kind==='afterCount'&&Number.isInteger(end.count)&&end.count>=1&&end.count<=999)));
}
// Only values submitted by a control replace existing metadata. The same
// adapter is used by timed items and personal occasions.
export function editValues(existing,changes,{detachAt}={}){
 const values={...existing,...changes,alert:changes.alert??existing?.alert??'none'};
 if(Number.isInteger(detachAt)){
  delete values.id;delete values.importUID;
  values.repeat='none';values.repeatEnd={kind:'never'};values.excludedDays=[];
  values.completed=isCompleted(existing,detachAt);values.completedDays=[];
 }
 return values;
}
export function updateItem(item,values){return {...item,...values,title:String(values.title??item.title).trim(),updatedAt:new Date().toISOString()};}
// An exception/completion belongs to an occurrence anchor in a particular
// recurrence rule. Re-anchoring or changing intervals invalidates that history;
// changing just the title, location, times or calendar does not.
export function updateSeriesItem(existing,values){
 const updated=updateItem(existing,values);
 const changed=existing.startDay!==updated.startDay||
  existing.repeat!==updated.repeat||
  (existing.repeat==='custom'&&updated.repeat==='custom'&&
   (existing.repeatEvery!==updated.repeatEvery||existing.repeatUnit!==updated.repeatUnit));
 if(changed){
  updated.excludedDays=[];
  updated.completedDays=[];
  updated.completed=false;
 }
 return updated;
}
export function upsertItem(state,item){
 const i=state.items.findIndex(v=>v.id===item.id);if(i>=0)state.items[i]=item;else state.items.push(item);return item;
}
export function removeItem(state,id){state.items=state.items.filter(v=>v.id!==id);}
// Ensure that a newly saved event can actually appear on the calendar.
// A previously hidden or removed calendar must not accept an event that
// immediately disappears from Day, Month, and List views.
export function ensureSavedItemVisible(state,item){
 let calendar=state.calendars.find(c=>c.id===item.calendarId);
 if(!calendar){
  calendar=state.calendars.find(c=>c.id==='personal')||state.calendars[0];
  if(!calendar){calendar=copy(DEFAULT_CALENDARS[0]);state.calendars.push(calendar);}
  item.calendarId=calendar.id;
 }
 calendar.visible=true;
 return item;
}
export function revealSavedCalendars(state){
 for(const cal of state.calendars)cal.visible=true;
 return state;
}
export function hiddenItemsForDay(state,day){
 const visible=visibleCalendars(state);
 return instancesForDay(state,day,item=>!visible.has(item.calendarId));
}
export function calendarFor(state,id){return state.calendars.find(c=>c.id===id)||state.calendars[0];}
export function visibleCalendars(state){return new Set(state.calendars.filter(c=>c.visible!==false).map(c=>c.id));}
export function createCalendar(state,name,color='#187568'){
 const label=String(name||'').trim();if(!label)return null;
 const calendar={id:uid(),name:{ar:label,cop:label,egy:label},color:String(color||'#187568'),visible:true,custom:true};
 state.calendars.push(calendar);return calendar;
}
export function updateCalendar(state,id,{name,color,visible}={}){
 const calendar=state.calendars.find(c=>c.id===id);if(!calendar)return null;
 if(name!==undefined){const label=String(name).trim();if(label)calendar.name={ar:label,cop:label,egy:label};}
 if(color!==undefined)calendar.color=String(color);
 if(visible!==undefined)calendar.visible=Boolean(visible);
 return calendar;
}
export function removeCalendar(state,id,reassignTo){
 if(state.calendars.length<=1)return false;
 const index=state.calendars.findIndex(c=>c.id===id);if(index<0)return false;
 const fallback=state.calendars.find(c=>c.id===(reassignTo||'' )&&c.id!==id)||state.calendars.find(c=>c.id!==id);
 if(!fallback)return false;
 for(const item of state.items)if(item.calendarId===id)item.calendarId=fallback.id;
 state.calendars.splice(index,1);return true;
}
export function itemName(item){return item.title|| (item.kind==='reminder'?'Reminder':'Event');}
export function isCompleted(item,day){return item.kind==='reminder'&&(item.repeat==='none'?Boolean(item.completed):(item.completedDays||[]).includes(day));}
export function toggleCompleted(item,day){
 if(item.kind!=='reminder')return item;
 if(item.repeat==='none')item.completed=!item.completed;
 else{const set=new Set(item.completedDays||[]);set.has(day)?set.delete(day):set.add(day);item.completedDays=[...set].sort((a,b)=>a-b);}
 item.updatedAt=new Date().toISOString();return item;
}

function monthSerial(e){return e.year*13+(e.month-1);}
const finiteEnds=new Map();
export function recurrenceLastDay(item){
 const end=item.repeatEnd;
 if(!end||end.kind==='never'||item.repeat==='none')return Infinity;
 if(end.kind==='onDate')return end.untilDay;
 if(!validRepeatEnd(end,item.startDay))return -Infinity;
 const every=item.repeat==='custom'?item.repeatEvery:1;
 const key=[item.startDay,item.repeat,every,item.repeatUnit,end.count].join(':');
 if(finiteEnds.has(key))return finiteEnds.get(key);
 let last=item.startDay;
 if(item.repeat==='daily'||item.repeat==='egy10'||
  (item.repeat==='custom'&&['day','decan'].includes(item.repeatUnit))){
  const step=item.repeat==='egy10'?10:every*(item.repeatUnit==='decan'?10:1);
  last+=(end.count-1)*step;
 }else{
  const base=toEgyptian(item.startDay),civil=new Date(item.startDay*86400000);
  let generated=0;
  for(let n=0;generated<end.count&&n<130000;n++){
   let candidate;
   if(item.repeat==='gregYearly'){
    const year=civil.getUTCFullYear()+n;if(year>9999)break;
    const date=new Date(Date.UTC(year,civil.getUTCMonth(),civil.getUTCDate()));
    if(date.getUTCMonth()!==civil.getUTCMonth())continue;
    candidate=Math.floor(date.getTime()/86400000);
   }else{
    const monthly=item.repeat==='egyMonthly'||item.repeatUnit==='month';
    const serial=monthSerial(base)+n*every*(monthly?1:13);
    const year=Math.floor(serial/13),month=serial%13+1;if(year>9999)break;
    if(base.day>monthLength(year,month))continue;
    candidate=toGregorian({year,month,day:base.day});
   }
   last=candidate;generated++;
  }
 }
 if(finiteEnds.size>1000)finiteEnds.clear();
 finiteEnds.set(key,last);return last;
}
function isStartOccurrence(item,day){
 if(day<item.startDay||day>recurrenceLastDay(item)||(item.excludedDays||[]).includes(day))return false;
 const delta=day-item.startDay;
 if(item.repeat==='none')return day===item.startDay;
 if(item.repeat==='daily')return true;
 if(item.repeat==='egy10')return delta%10===0;
 if(item.repeat==='custom'){
  const every=item.repeatEvery;
  if(!Number.isInteger(every)||every<1||every>MAX_REPEAT_INTERVAL||!CUSTOM_UNITS.includes(item.repeatUnit))return false;
  if(item.repeatUnit==='day')return delta%every===0;
  if(item.repeatUnit==='decan')return delta%(every*10)===0;
 }
 const base=toEgyptian(item.startDay),candidate=toEgyptian(day);
 if(item.repeat==='custom'){
  if(item.repeatUnit==='month')return candidate.day===base.day&&(monthSerial(candidate)-monthSerial(base))%item.repeatEvery===0;
  if(item.repeatUnit==='year')return candidate.month===base.month&&candidate.day===base.day&&(candidate.year-base.year)%item.repeatEvery===0;
 }
 if(item.repeat==='egyMonthly')return candidate.day===base.day&&monthSerial(candidate)>=monthSerial(base);
 if(item.repeat==='egyYearly')return candidate.year>=base.year&&candidate.month===base.month&&candidate.day===base.day;
 if(item.repeat==='gregYearly'){
  // Civil birthdays and anniversaries follow their Gregorian month/day.
  // 29 February is observed only in leap years, never silently moved.
  const original=new Date(item.startDay*86400000),current=new Date(day*86400000);
  return current.getUTCMonth()===original.getUTCMonth()&&current.getUTCDate()===original.getUTCDate();
 }
 return false;
}
// A concrete recurrence start is identified separately from a day within
// a multi-day occurrence, so moving one event cannot delete the entire series.
/** Every recurrence anchor whose span contains this calendar day.
 * A long event repeating daily may have multiple independent live instances.
 * Exclusions apply to the anchor, not all trailing dates of that instance.
 */
export function occurrenceStartsForDay(item,day){
 if(!Number.isInteger(day)||day<item.startDay)return [];
 const duration=Math.max(0,(item.endDay??item.startDay)-item.startDay);
 const starts=[];
 for(let start=Math.max(item.startDay,day-duration);start<=day;start++)
  if(isStartOccurrence(item,start))starts.push(start);
 return starts;
}
export function occurrenceStartForDay(item,day){
 const starts=occurrenceStartsForDay(item,day);
 // Prefer the occurrence beginning on the selected date, if one exists.
 return starts.at(-1)??null;
}
export function excludeOccurrence(item,start){
 if(item.repeat==='none'||!Number.isInteger(start))return false;
 item.excludedDays=[...new Set([...(item.excludedDays||[]),start])].sort((a,b)=>a-b);
 item.updatedAt=new Date().toISOString();
 return true;
}
export function occursOn(item,day){
 if(day<item.startDay)return false;
 return occurrenceStartForDay(item,day)!==null;
}

function instancesForDay(state,day,include){
 return state.items.flatMap(item=>{
  if(!include(item))return [];
  const starts=occurrenceStartsForDay(item,day);
  return item.repeat==='none'?(starts.length?[item]:[]):
   starts.map(start=>({...item,_occurrenceStart:start}));
 }).sort((a,b)=>Number(b.allDay)-Number(a.allDay)||
  a.startMinutes-b.startMinutes||a.title.localeCompare(b.title)||
  (a._occurrenceStart??a.startDay)-(b._occurrenceStart??b.startDay));
}
export function itemsForDay(state,day){
 const visible=visibleCalendars(state);
 return instancesForDay(state,day,item=>visible.has(item.calendarId));
}

export function itemsInRange(state,start,endExclusive){
 const out=[];
 for(let day=start;day<endExclusive;day++)for(const item of itemsForDay(state,day))out.push({day,item});
 return out;
}

// Jump between actual recurrence anchors, never scan an arbitrary 370-day
// window. In particular 29 February, the sixth epagomenal day, and custom
// multi-year schedules may have no occurrence in the following calendar year.
// Explicit maxDays still provides a bounded lookup for callers that need one.
export function nextOccurrence(item,fromDay,maxDays=366*400){
 if(!Number.isInteger(fromDay)||!Number.isFinite(maxDays)||maxDays<=0)return null;
 const first=Math.max(fromDay,item.startDay),limit=Math.min(first+maxDays,recurrenceLastDay(item)+1);
 if(first>=limit)return null;
 const excluded=new Set(item.excludedDays||[]);
 const usable=day=>day>=first&&day<limit&&!excluded.has(day);
 if(item.repeat==='none')return usable(item.startDay)?item.startDay:null;

 let interval=null;
 if(item.repeat==='daily')interval=1;
 else if(item.repeat==='egy10')interval=10;
 else if(item.repeat==='custom'&&
  Number.isInteger(item.repeatEvery)&&item.repeatEvery>=1&&item.repeatEvery<=MAX_REPEAT_INTERVAL){
  if(item.repeatUnit==='day')interval=item.repeatEvery;
  else if(item.repeatUnit==='decan')interval=item.repeatEvery*10;
 }
 if(interval!==null){
  let day=item.startDay+Math.max(0,Math.ceil((first-item.startDay)/interval))*interval;
  while(day<limit&&excluded.has(day))day+=interval;
  return day<limit?day:null;
 }

 const base=toEgyptian(item.startDay),current=toEgyptian(first);
 if(item.repeat==='egyMonthly'||(item.repeat==='custom'&&item.repeatUnit==='month')){
  const step=item.repeat==='egyMonthly'?1:item.repeatEvery;
  if(!Number.isInteger(step)||step<1||step>MAX_REPEAT_INTERVAL)return null;
  const origin=monthSerial(base),currentMonth=monthSerial(current);
  const firstIndex=Math.max(0,Math.floor((currentMonth-origin)/step));
  for(let n=firstIndex;;n++){
   const serial=origin+n*step,year=Math.floor(serial/13),month=serial%13+1;
   if(year>9999)break;
   if(base.day>monthLength(year,month))continue;
   const day=toGregorian({year,month,day:base.day});
   if(day>=limit)break;
   if(usable(day))return day;
  }
  return null;
 }
 if(item.repeat==='egyYearly'||(item.repeat==='custom'&&item.repeatUnit==='year')){
  const step=item.repeat==='egyYearly'?1:item.repeatEvery;
  if(!Number.isInteger(step)||step<1||step>MAX_REPEAT_INTERVAL)return null;
  const firstIndex=Math.max(0,Math.floor((current.year-base.year)/step));
  for(let n=firstIndex;;n++){
   const year=base.year+n*step;
   if(year>9999)break;
   if(base.day>monthLength(year,base.month))continue;
   const day=toGregorian({year,month:base.month,day:base.day});
   if(day>=limit)break;
   if(usable(day))return day;
  }
  return null;
 }
 if(item.repeat==='gregYearly'){
  const original=new Date(item.startDay*86400000);
  const month=original.getUTCMonth(),date=original.getUTCDate();
  const currentYear=new Date(first*86400000).getUTCFullYear();
  for(let year=Math.max(original.getUTCFullYear(),currentYear);year<=9999;year++){
   const utc=Date.UTC(year,month,date);
   const candidate=new Date(utc);
   if(candidate.getUTCMonth()!==month||candidate.getUTCDate()!==date)continue;
   const day=Math.floor(utc/86400000);
   if(day>=limit)break;
   if(usable(day))return day;
  }
 }
 return null;
}

export function searchItems(state,query){
 const q=String(query||'').trim().toLocaleLowerCase();if(!q)return [];
 return state.items.filter(item=>[item.title,item.location,item.notes].some(v=>String(v||'').toLocaleLowerCase().includes(q)));
}

export function egyptianDateOptions(day){
 const e=toEgyptian(day);
 return {year:e.year,month:e.month,day:e.day,daysInMonth:monthLength(e.year,e.month)};
}

export function dayFromEgyptian(year,month,day){return toGregorian({year:Number(year),month:Number(month),day:Number(day)});}

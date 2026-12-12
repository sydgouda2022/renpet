// Offline, deliberately conservative RFC 5545 import.
// Supported: DATE, local/floating and UTC DATE-TIME, event text, three
// recurrence intervals shared with Renpet, and simple EXDATE exclusions.
// Unsupported zones/rules are counted and skipped rather than moved silently.
import {dayNumber} from './calendar.js';
const DISPLAY_ALARMS={'PT0S':'atTime','-PT5M':'5min','-PT15M':'15min','-PT1H':'1hour','-P1D':'1day'};
const unescapeICS=text=>String(text||'').replace(/\\[nN]/g,'\n').replace(/\\([,;\\])/g,'$1');
const dayISO=(y,m,d)=>String(y).padStart(4,'0')+'-'+String(m).padStart(2,'0')+'-'+String(d).padStart(2,'0');
const timeZoneOf=field=>field.params.find(p=>p.startsWith('TZID='))?.slice(5)||'';
// Convert IANA TZID wall-clock times to the device-local time used by Renpet.
// Reject DST gaps and ambiguous fall-back hours rather than silently shifting.
function ianaDate(y,m,d,h,minute,sec,zone){
 let fmt;
 try{fmt=new Intl.DateTimeFormat('en-US',{timeZone:zone,year:'numeric',month:'2-digit',
  day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});}
 catch{return null;}
 const target=Date.UTC(y,m-1,d,h,minute,sec);
 const parts=millis=>Object.fromEntries(fmt.formatToParts(new Date(millis))
  .filter(p=>p.type!=='literal').map(p=>[p.type,Number(p.value)]));
 const stamp=p=>Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second);
 let instant=target;
 for(let i=0;i<4;i++){const diff=target-stamp(parts(instant));instant+=diff;if(diff===0)break;}
 if(stamp(parts(instant))!==target)return null;
 // Reject an overlap where either adjacent hour has the same wall time.
 if(stamp(parts(instant-3600000))===target||stamp(parts(instant+3600000))===target)return null;
 const local=new Date(instant);
 return {day:dayNumber(dayISO(local.getFullYear(),local.getMonth()+1,local.getDate())),
  minutes:local.getHours()*60+local.getMinutes()};
}
const dateValue=(v,allDay=false,zone='')=>{
 const m=/^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)?)?(Z)?$/.exec(v||'');
 if(!m||(!allDay&&!m[4])||(allDay&&m[4]))return null;
 const y=+m[1],month=+m[2],date=+m[3],hour=+(m[4]||0),minute=+(m[5]||0),second=+(m[6]||0);
 if(month<1||month>12||date<1||date>31||hour>23||minute>59||second>59)return null;
 const utc=new Date(Date.UTC(y,month-1,date,hour,minute,second));
 if(utc.getUTCFullYear()!==y||utc.getUTCMonth()+1!==month||utc.getUTCDate()!==date)return null;
 if(zone&&m[7])return null;
 if(zone&&!allDay)return ianaDate(y,month,date,hour,minute,second,zone);
 if(m[7]){
  const d=new Date(utc.getTime());
  return {day:dayNumber(dayISO(d.getFullYear(),d.getMonth()+1,d.getDate())),minutes:d.getHours()*60+d.getMinutes()};
 }
 return {day:dayNumber(dayISO(y,month,date)),minutes:hour*60+minute};
};
const properties=lines=>{
 const map=new Map();
 for(const line of lines){
  const colon=line.indexOf(':');if(colon<1)continue;
  const descriptor=line.slice(0,colon).split(';').map(s=>s.trim().toUpperCase());
  const key=descriptor[0];const list=map.get(key)||[];
  list.push({value:line.slice(colon+1),params:descriptor.slice(1)});
  map.set(key,list);
 }
 return map;
};
export const TEXT_LIMITS=Object.freeze({title:200,location:300,notes:4000});
export function shortenText(text,limit){
 let result='';
 // No code-point fallback: it could separate a combining mark or ZWJ emoji.
 if(!globalThis.Intl?.Segmenter)return result;
 for(const {segment} of new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(text)){
  if(result.length+segment.length>limit)break;
  result+=segment;
 }
 return result;
}
function componentProperties(lines){
 const direct=[],alarms=[];let stack=[],alarm=null,unsupported=false;
 for(const line of lines){
  if(line.startsWith('BEGIN:')){
   const component=line.slice(6);
   if(stack.length||component!=='VALARM')unsupported=true;
   stack.push(component);if(component==='VALARM'&&stack.length===1)alarm=[];
  }else if(line.startsWith('END:')){
   if(stack.pop()!==line.slice(4))return null;
   if(!stack.length&&alarm){alarms.push(properties(alarm));alarm=null;}
  }else if(!stack.length)direct.push(line);
  else if(stack.length===1&&alarm)alarm.push(line);
 }
 return stack.length?null:{direct:properties(direct),alarms,unsupported};
}
export function parseICS(text,{minDay=-Infinity,maxDay=Infinity,knownUIDs=[],knownSeriesIds=[],reviewDecisions={},defaultTitle='Imported event'}={}){
 if(typeof text!=='string'||text.length>5*1024*1024||!/^BEGIN:VCALENDAR\r?$/m.test(text))throw Error('Invalid or oversized ICS calendar');
 const lines=text.replace(/\r\n?/g,'\n').split('\n').reduce((a,line)=>{
  if(/^[ \t]/.test(line)&&a.length)a[a.length-1]+=line.slice(1);
  else a.push(line);
  return a;
 },[]);
 const found=[],review=[],issues=[],cancellations=[],known=new Set(knownUIDs),series=new Set(knownSeriesIds.map(id=>String(id).replace(/[^a-zA-Z0-9_-]/g,'-'))),counts={imported:0,duplicate:0,unsupported:0,invalid:0,skipped:0,needsReview:0};
 let event=null,total=0;
 for(const line of lines){
  if(line==='BEGIN:VEVENT'){if(event)throw Error('Invalid nested ICS event');event=[];total++;if(total>10000)throw Error('Too many ICS records');continue;}
  if(line==='END:VEVENT'){
   if(!event){counts.invalid++;continue;}
   const components=componentProperties(event);event=null;
   if(!components){counts.invalid++;issues.push({type:'invalid',reason:'invalidComponent'});continue;}
   if(components.unsupported){counts.unsupported++;issues.push({type:'unsupported',reason:'unsupportedComponent'});continue;}
   const p=components.direct;
   const prop=k=>p.get(k)?.[0],uid=unescapeICS(prop('UID')?.value||'');
   const reject=(type,reason)=>{counts[type]++;issues.push({type,reason,uid,title:unescapeICS(prop('SUMMARY')?.value||uid)});};
   if(uid.length>240){reject('unsupported','uidTooLong');continue;}
   // An explicit full-series cancellation may omit DTSTART and DTEND.
   // Instance cancellations need RECURRENCE-ID semantics and are not guessed.
   if(prop('STATUS')?.value==='CANCELLED'){
    if(uid&&!p.has('RECURRENCE-ID'))cancellations.push(uid);
    else reject('unsupported','instanceCancellation');
    continue;
   }
   const start=prop('DTSTART'),end=prop('DTEND');
   if(!start||!uid||!end){reject('invalid','missingDates');continue;}
   // A recurrence expanded for Egyptian calendar export has one UID per date.
   // Recognize all occurrences of a locally owned series, not just its first.
   const suffix=/^(.+)-(\d+)@renpet\.local$/.exec(uid);
   if(known.has(uid)||(suffix&&series.has(suffix[1]))){reject('duplicate','duplicate');continue;}
   // Only standard IANA timezone IDs can be converted; custom calendars and
   // cancellation/recurrence overrides require a richer recurrence model.
   if([start,end,...(p.get('EXDATE')||[])].some(x=>x.params.some(y=>y.startsWith('VALUE=PERIOD')))||
    p.has('RECURRENCE-ID')||p.has('RDATE')||p.get('STATUS')?.[0]?.value==='CANCELLED'){
    reject('unsupported','unsupportedFields');continue;
   }
   const allDay=start.params.includes('VALUE=DATE');
   const zone=timeZoneOf(start);
   if(timeZoneOf(end)!==zone||(zone&&allDay)){reject('unsupported','timezoneMismatch');continue;}
   if(!allDay&&start.value.endsWith('Z')!==end.value.endsWith('Z')){reject('unsupported','timezoneMismatch');continue;}
   if(allDay!==end.params.includes('VALUE=DATE')){reject('unsupported','dateTypeMismatch');continue;}
   const a=dateValue(start.value,allDay,zone),b=dateValue(end.value,allDay,zone);
   if(!a||!b){reject('invalid','invalidDate');continue;}
   // DTEND is exclusive; next-day midnight is the previous day's ending.
   const midnightEnd=!allDay&&b.day>a.day&&b.minutes===0;
   const last=allDay||midnightEnd?b.day-1:b.day;
   if(a.day<minDay||last>maxDay||last<a.day||(!allDay&&(b.day<a.day||(b.day===a.day&&b.minutes<=a.minutes)))){
    reject('invalid','dateRange');continue;
   }
   const rule=prop('RRULE')?.value;
   // Recurring instants in another time zone move relative to local wall time
   // when DST rules change. Renpet stores floating local hours, so importing
   // them as local repeated events would silently change their meaning.
   if(rule&&!allDay&&(zone||start.value.endsWith('Z'))){reject('unsupported','foreignRepeat');continue;}
   const parts=Object.fromEntries((rule||'').split(';').filter(Boolean).map(s=>s.split('=')));
   let repeat='none',customInterval=null,repeatEnd;
   const customUnit=prop('X-RENPET-REPEAT-UNIT')?.value;
   if(rule){
    const fields=Object.keys(parts);
    const interval=parts.INTERVAL===undefined?1:Number(parts.INTERVAL);
    if(fields.some(k=>!['FREQ','INTERVAL','COUNT','UNTIL'].includes(k))||
      (parts.COUNT!==undefined&&parts.UNTIL!==undefined)||
      !/^[1-9][0-9]*$/.test(String(parts.INTERVAL??'1'))||
      !Number.isSafeInteger(interval)||interval<1||interval>3650){reject('unsupported','unsupportedRule');continue;}
    if(parts.FREQ==='YEARLY'&&interval===1){repeat='gregYearly';}
    else if(parts.FREQ==='DAILY'){
     if(interval===1)repeat='daily';
     else if(interval===10&&customUnit===undefined)repeat='egy10';
     else{
      const decan=customUnit==='DECAN'||(customUnit===undefined&&interval>365&&interval%10===0);
      if((customUnit!==undefined&&!['DAY','DECAN'].includes(customUnit))||
         (decan&&interval%10!==0)||interval/(decan?10:1)>365){reject('unsupported','unsupportedRule');continue;}
      repeat='custom';
      customInterval={repeatEvery:interval/(decan?10:1),repeatUnit:decan?'decan':'day'};
     }
    }else{reject('unsupported','unsupportedRule');continue;}
    if(parts.COUNT!==undefined){
     const count=Number(parts.COUNT);
     if(!/^[1-9][0-9]*$/.test(parts.COUNT)||count>999){reject('unsupported','countLimit');continue;}
     repeatEnd={kind:'afterCount',count};
    }else if(parts.UNTIL!==undefined){
     const until=dateValue(parts.UNTIL,allDay,zone);
     if(!until||(!allDay&&parts.UNTIL.endsWith('Z')!==start.value.endsWith('Z'))){reject('unsupported','invalidUntil');continue;}
     const untilDay=until.day-(!allDay&&until.minutes<a.minutes?1:0);
     if(untilDay<a.day){reject('invalid','invalidUntil');continue;}
     repeatEnd={kind:'onDate',untilDay};
    }
   }
   if(customUnit!==undefined&&repeat!=='custom'){reject('unsupported','unsupportedRule');continue;}
   const alarmCount=components.alarms.length;
   let alert='none';
   if(alarmCount){
    const alarm=components.alarms[0],triggers=alarm.get('TRIGGER')||[];
    const trigger=triggers[0]?.value;
    const actions=alarm.get('ACTION')||[];
    if(alarmCount!==1||actions.length!==1||triggers.length!==1||actions[0].value!=='DISPLAY'||
      triggers[0].params.some(param=>!['RELATED=START','VALUE=DURATION'].includes(param))||alarm.has('REPEAT')||alarm.has('DURATION')||
      !Object.hasOwn(DISPLAY_ALARMS,trigger)){
     reject('unsupported','unsupportedAlarm');continue;
    }
    alert=DISPLAY_ALARMS[trigger];
   }
   const excludedDays=[];let invalidExclusion=false;
   for(const exclusion of p.get('EXDATE')||[]){
    for(const value of exclusion.value.split(',')){
     if(timeZoneOf(exclusion)!==zone||(!allDay&&value.endsWith('Z')!==start.value.endsWith('Z'))){invalidExclusion=true;break;}
     const ex=dateValue(value,allDay,zone);
     if(!ex){invalidExclusion=true;break;}
     excludedDays.push(ex.day);
    }
    if(invalidExclusion)break;
   }
   if(invalidExclusion){reject('unsupported','invalidExclusion');continue;}
   const title=unescapeICS(prop('SUMMARY')?.value||defaultTitle).trim()||defaultTitle;
   const nativeKind=prop('X-RENPET-KIND')?.value;
   if(nativeKind!==undefined&&nativeKind!=='REMINDER'){reject('unsupported','nativeKind');continue;}
   const categories=(p.get('CATEGORIES')||[]).flatMap(field=>field.value.split(','))
    .map(category=>unescapeICS(category).trim().toUpperCase());
   const kind=nativeKind==='REMINDER'||categories.includes('REMINDER')?'reminder':'event';
   const occasionType=prop('X-RENPET-OCCASION-TYPE')?.value?.toLowerCase();
   const occasionCalendar=prop('X-RENPET-OCCASION-CALENDAR')?.value?.toLowerCase();
   if(Boolean(occasionType)!==Boolean(occasionCalendar)||
    (occasionType&&!['birthday','anniversary','other'].includes(occasionType))||
    (occasionCalendar&&!['gregorian','egyptian'].includes(occasionCalendar))){
    reject('unsupported','nativeOccasion');continue;
   }
   if(occasionType&&(kind==='reminder'||!allDay||
    (repeat!=='none'&&(occasionCalendar==='gregorian'?repeat!=='gregYearly':repeat!=='egyYearly')))){
    reject('unsupported','nativeOccasion');continue;
   }
   const item={importUID:uid,title,startDay:a.day,endDay:last,startMinutes:allDay?0:a.minutes,
    endMinutes:allDay?1440:midnightEnd?1440:b.minutes,allDay,kind,
    ...(occasionType?{occasionType,occasionCalendar}:{}),
    location:unescapeICS(prop('LOCATION')?.value||''),
    notes:unescapeICS(prop('DESCRIPTION')?.value||''),repeat,...(customInterval||{}),
    ...(repeatEnd?{repeatEnd}:{}),alert,excludedDays:[...new Set(excludedDays)]};
   known.add(uid);
   const fields=Object.keys(TEXT_LIMITS).filter(key=>item[key].length>TEXT_LIMITS[key]);
   if(fields.length){
    const decision=reviewDecisions[uid];
    if(decision?.action==='skip'){counts.skipped++;continue;}
    if(decision?.action==='shorten'&&fields.every(key=>decision.fields?.includes(key))){
     for(const key of fields)item[key]=shortenText(item[key],TEXT_LIMITS[key]);
     if(!item.title){counts.skipped++;continue;}
    }else{
     review.push({uid,item,fields:fields.map(key=>({key,limit:TEXT_LIMITS[key],original:item[key],proposed:shortenText(item[key],TEXT_LIMITS[key])}))});
     counts.needsReview++;continue;
    }
   }
   found.push(item);
   counts.imported++;known.add(uid);continue;
  }
  if(event!==null)event.push(line);
 }
 if(event!==null){counts.invalid++;issues.push({type:'invalid',reason:'invalidComponent'});}
 return {items:found,review,issues,cancellations,...counts,cancelled:cancellations.length,total};
}

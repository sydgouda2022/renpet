import test from 'node:test';
import assert from 'node:assert/strict';
import {createItem,emptyState,editValues,updateSeriesItem,occursOn,nextOccurrence,excludeOccurrence,validateSchedulerData,toggleCompleted} from '../web/scheduler.js';
import {dayNumber,toGregorian} from '../web/calendar.js';
import {parseICS,shortenText} from '../web/ics-import.mjs';
import {exportICS} from '../web/ics-core.mjs';
import {createBackup,parseBackup} from '../web/backup-core.mjs';
import {PreferenceQueue} from '../web/preference-queue.mjs';
import {dueAlerts,localDayNumber} from '../web/foreground-alerts.mjs';
const day=dayNumber('2026-12-12');
const event=(fields={})=>createItem({title:'Appointment',startDay:day,endDay:day,startMinutes:600,endMinutes:660,...fields});
const ics=fields=>['BEGIN:VCALENDAR','VERSION:2.0','BEGIN:VEVENT','UID:review-test','DTSTART:20261212T100000','DTEND:20261212T110000',...fields,'END:VEVENT','END:VCALENDAR'].join('\r\n');
test('unrelated edits preserve alarm, import identity and occurrence history through backup/ICS',()=>{
 const original={...event({kind:'reminder',repeat:'daily',alert:'15min'}),importUID:'external',excludedDays:[day+1],completedDays:[day+2]};
 const edited=updateSeriesItem(original,editValues(original,{title:'Renamed',notes:'New note'}));
 assert.equal(edited.alert,'15min');assert.equal(edited.importUID,'external');assert.deepEqual(edited.excludedDays,[day+1]);assert.deepEqual(edited.completedDays,[day+2]);
 const state=emptyState();state.items.push(edited);
 const restored=parseBackup(createBackup({scheduler:state,preferences:{language:'ar'}})).scheduler;
 const exported=exportICS(restored,occursOn);assert.match(exported.text,/TRIGGER:-PT15M/);
 assert.equal(parseICS(exported.text).items[0].notes,'New note');
 assert.equal(editValues(original,{alert:'none'}).alert,'none');
 const detached=createItem(editValues(original,{title:'Renamed occurrence',startDay:day+2,endDay:day+2},{detachAt:day+2}));
 assert.equal(detached.completed,true);assert.equal(detached.alert,'15min');assert.equal(detached.repeat,'none');
 assert.equal(detached.importUID,undefined);assert.deepEqual(original.completedDays,[day+2]);
});
test('VEVENT and VALARM descriptions stay separate; unsupported alarm repetitions are explicit',()=>{
 const alarm=['BEGIN:VALARM','ACTION:DISPLAY','DESCRIPTION:Alarm message','TRIGGER:-PT15M','END:VALARM'];
 const result=parseICS(ics(['SUMMARY:No notes',...alarm]));
 assert.equal(result.items[0].notes,'');assert.equal(result.items[0].alert,'15min');
 assert.equal(parseICS(ics(['SUMMARY:Notes','DESCRIPTION:Event notes',...alarm])).items[0].notes,'Event notes');
 assert.equal(parseICS(ics(['SUMMARY:Bad',...alarm.slice(0,-1),'REPEAT:2','DURATION:PT1M','END:VALARM'])).unsupported,1);
});
test('oversized import requires every explicit field decision and keeps full graphemes',()=>{
 const title='A'.repeat(198)+'👨‍👩‍👧‍👦'+'Z'.repeat(30),location='L'.repeat(301);
 const source=ics(['SUMMARY:'+title,'LOCATION:'+location]);
 const pending=parseICS(source);assert.equal(pending.items.length,0);assert.equal(pending.needsReview,1);assert.equal(pending.review[0].item.title,title);
 assert.equal(pending.review[0].fields[0].proposed,'A'.repeat(198));
 assert.equal(parseICS(source,{reviewDecisions:{'review-test':{action:'shorten',fields:['title']}}}).needsReview,1);
 const accepted=parseICS(source,{reviewDecisions:{'review-test':{action:'shorten',fields:['title','location']}}});
 assert.equal(accepted.imported,1);assert.equal(accepted.items[0].location.length,300);
 assert.equal(parseICS(source,{reviewDecisions:{'review-test':{action:'skip'}}}).skipped,1);
 assert.equal(shortenText('a'.repeat(199)+'e\u0301',200),'a'.repeat(199));
 assert.equal(shortenText('a'.repeat(198)+'𓀀',200),'a'.repeat(198)+'𓀀');
});
test('finite recurrence counts starts before exclusions, including skipped leap dates',()=>{
 const daily=event({repeat:'daily',repeatEnd:{kind:'afterCount',count:3}});excludeOccurrence(daily,day+1);
 assert.ok(occursOn(daily,day));assert.ok(!occursOn(daily,day+1));assert.ok(occursOn(daily,day+2));assert.ok(!occursOn(daily,day+3));assert.equal(nextOccurrence(daily,day+3),null);
 const leap=event({startDay:dayNumber('2024-02-29'),endDay:dayNumber('2024-02-29'),repeat:'gregYearly',repeatEnd:{kind:'afterCount',count:2}});
 assert.ok(occursOn(leap,dayNumber('2028-02-29')));assert.ok(!occursOn(leap,dayNumber('2032-02-29')));
 const ep=toGregorian({year:6268,month:13,day:6});
 const egyptian=event({startDay:ep,endDay:ep,repeat:'egyYearly',repeatEnd:{kind:'afterCount',count:2}});
 assert.ok(occursOn(egyptian,toGregorian({year:6272,month:13,day:6})));assert.equal(nextOccurrence(egyptian,toGregorian({year:6273,month:1,day:1})),null);
});
test('finite COUNT/UNTIL roundtrip and old unlimited backups retain their meaning',()=>{
 for(const repeatEnd of [{kind:'afterCount',count:3},{kind:'onDate',untilDay:day+2}]){
  const state=emptyState();state.items.push(event({allDay:true,repeat:'daily',repeatEnd}));
  const result=parseICS(exportICS(state,occursOn).text);assert.deepEqual(result.items[0].repeatEnd,repeatEnd);
 }
 const state=emptyState();state.items.push(event({repeat:'daily'}));assert.ok(validateSchedulerData(state));assert.ok(occursOn(state.items[0],day+100));
 state.items[0].repeatEnd={kind:'afterCount',count:1000};assert.ok(!validateSchedulerData(state));
 assert.equal(parseICS(ics(['SUMMARY:Unsupported','RRULE:FREQ=DAILY;COUNT=2;UNTIL=20261214T100000'])).unsupported,1);
});
const initial={language:'ar',gregorian:true,dynamicLighting:true,showHolidays:true,weeks:{}};
class Conflict extends Error{}
const queue=(options={})=>new PreferenceQueue({initial,revision:0,read:async()=>({value:initial,revision:0}),write:async()=>{},isConflict:e=>e instanceof Conflict,onConflict:async()=>{throw Error('Unexpected conflict');},...options});
test('rapid preference changes serialize delayed writes without a false stale-tab conflict',async()=>{
 let stored=structuredClone(initial),revision=0,inflight=0,maxInflight=0,release;
 const gate=new Promise(resolve=>release=resolve);
 const writer=queue({write:async(value,expected)=>{maxInflight=Math.max(maxInflight,++inflight);await gate;assert.equal(expected,revision);stored=structuredClone(value);revision++;inflight--;}});
 const a=writer.enqueue({...initial,language:'cop'});
 const b=writer.enqueue({...initial,language:'cop',gregorian:false,weeks:{cop:7}});
 const c=writer.enqueue({...initial,language:'cop',gregorian:false,dynamicLighting:false,showHolidays:false,weeks:{cop:7}});
 release();await Promise.all([a,b,c]);assert.equal(maxInflight,1);assert.equal(revision,3);assert.deepEqual(stored,{...initial,language:'cop',gregorian:false,dynamicLighting:false,showHolidays:false,weeks:{cop:7}});
});
test('external independent preference change merges; conflicting leaf requires a choice',async()=>{
 let current={...initial,showHolidays:false},revision=1,choices=0;
 const writer=queue({read:async()=>({value:current,revision}),write:async(value,expected)=>{if(expected!==revision)throw new Conflict();current=value;revision++;}});
 await writer.enqueue({...initial,gregorian:false});assert.equal(current.gregorian,false);assert.equal(current.showHolidays,false);
 const conflictWriter=queue({read:async()=>({value:{...initial,language:'egy'},revision:1}),write:async(value,expected)=>{if(expected===0)throw new Conflict();current=value;},onConflict:async({conflicts})=>{choices++;assert.equal(conflicts[0].key,'language');return 'remote';}});
 await conflictWriter.enqueue({...initial,language:'cop',gregorian:false});assert.equal(choices,1);assert.equal(current.language,'egy');assert.equal(current.gregorian,false);
});
test('failed preference save retains pending values for Retry',async()=>{
 let fail=true,saved;const writer=queue({write:async value=>{if(fail)throw Error('Disk unavailable');saved=value;}});
 const next={...initial,language:'cop'};await assert.rejects(writer.enqueue(next));fail=false;await writer.enqueue(next);assert.equal(saved.language,'cop');
});
test('foreground alerts use occurrence identity, skip completion and never replay delivered alerts',()=>{
 const now=new Date(2026,11,12,9,45),start=localDayNumber(now),item=event({kind:'reminder',startDay:start,endDay:start,alert:'15min',repeat:'daily'}),state=emptyState();state.items.push(item);
 const due=dueAlerts(state,now,{since:now.getTime()-1});assert.equal(due.length,1);
 assert.equal(dueAlerts(state,now,{since:now.getTime()-1,delivered:{[due[0].key]:now.getTime()}}).length,0);
 toggleCompleted(item,start);assert.equal(dueAlerts(state,now).length,0);toggleCompleted(item,start);excludeOccurrence(item,start);assert.equal(dueAlerts(state,now).length,0);
});

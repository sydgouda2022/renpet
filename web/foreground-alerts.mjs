import {nextOccurrence,isCompleted} from './scheduler.js';
const OFFSETS={atTime:0,'5min':5,'15min':15,'1hour':60,'1day':1440};
export const localDayNumber=date=>Math.floor(Date.UTC(date.getFullYear(),date.getMonth(),date.getDate())/86400000);
export function triggerTime(item,day){
 const date=new Date(day*86400000),minutes=item.allDay?0:item.startMinutes;
 const start=new Date(date.getUTCFullYear(),date.getUTCMonth(),date.getUTCDate(),0,minutes);
 // Lead times are elapsed minutes; a date's anchor is device-local midnight.
 return start.getTime()-(OFFSETS[item.alert]??0)*60000;
}
export function dueAlerts(state,now=new Date(),{since=now.getTime()-15*60000,delivered={}}={}){
 const day=localDayNumber(now),due=[];
 for(const item of state.items){
  if(!Object.hasOwn(OFFSETS,item.alert))continue;
  let anchor=nextOccurrence(item,day-1,4);
  while(anchor!==null&&anchor<=day+2){
   const trigger=triggerTime(item,anchor),key=[item.id,anchor,trigger,item.alert].join(':');
   if(trigger>since&&trigger<=now.getTime()&&!delivered[key]&&!isCompleted(item,anchor))due.push({key,item,day:anchor,trigger});
   anchor=nextOccurrence(item,anchor+1,day+3-anchor);
  }
 }
 return due.sort((a,b)=>a.trigger-b.trigger);
}

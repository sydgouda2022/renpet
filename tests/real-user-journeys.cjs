const auditTools=require('./browser-tools.cjs');
// Real-person journeys through Renpet, rather than isolated DOM smoke tests.
// Intended to reveal usability regressions on phone and tablet screens.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {boot,record,language,saveEvent}=require('./browser-tools.cjs');
const out='renpet-mobile-evidence';fs.mkdirSync(out,{recursive:true});
const issues=[],checks=[];
async function step(device,name,callback){
 try{const detail=await callback();checks.push({device,name,ok:true,detail:detail??null});}
 catch(error){const issue={device,name,error:String(error.stack||error)};issues.push(issue);checks.push({device,name,ok:false});console.error('USER_JOURNEY_ISSUE',JSON.stringify(issue));}
}
function pageErrors(page){
 const errors=[];page.on('pageerror',error=>errors.push(error.message));return errors;
}
async function main(){
 const browser=await chromium.launch({channel:'chrome',headless:true,args:['--no-sandbox']});
 try{
  for(const [device,width,height] of [['iphone-compact',320,640],['iphone',390,844],['ipad-landscape',1194,834]]){
   const context=await browser.newContext({viewport:{width,height},isMobile:width<700,hasTouch:true,serviceWorkers:'block',timezoneId:'Africa/Cairo'});
   const page=await context.newPage();page.setDefaultTimeout(12000);page.on('dialog',d=>d.accept());
   const errors=pageErrors(page);
   try{
    await step(device,'open default calendar',async()=>{
     await boot(page);
     assert.equal(await page.locator('body').getAttribute('data-view'),'month');
     assert.equal(await page.locator('.time-rail').count(),1);
     const now=await page.locator('.time-panel[data-stream-kind=month]').nth(2).getAttribute('data-focus-day');
     assert.ok(now,'Month should have a selected date');
    });
    await step(device,'month to day and back via top-right month name',async()=>{
     await page.locator('.time-panel[data-stream-kind=month]').nth(2).locator('button.date[data-date]').nth(12).click();
     assert.equal(await page.locator('body').getAttribute('data-view'),'day');
     const month=page.locator('header .period-value');
     assert.ok((await month.innerText()).trim().length>2,'Month name missing');
     await auditTools.upLevel(page);
     assert.equal(await page.locator('body').getAttribute('data-view'),'month');
    });
    await step(device,'full year is reachable and all month tiles tappable',async()=>{
     await auditTools.upLevel(page);
     const current=page.locator('.time-panel[data-stream-kind=year]').nth(1);
     assert.equal(await current.locator('.year-month').count(),12);
     assert.equal(await current.locator('.year-season').count(),3);
     const seasonGeometry=await current.evaluate(p=>({
      panelHeight:p.getBoundingClientRect().height,
      clientHeight:document.querySelector('#main-content').clientHeight,
      months:[...p.querySelectorAll('.year-month')].map(e=>({w:e.getBoundingClientRect().width,h:e.getBoundingClientRect().height})),
      season:[...p.querySelectorAll('.year-season')].map(e=>({width:e.getBoundingClientRect().width,skin:getComputedStyle(e,'::before').backgroundImage,nightOpacity:parseFloat(getComputedStyle(e,'::after').opacity)})),
      compactCellFont:getComputedStyle(p.querySelector('.year-mini-day:not(.year-mini-today)')).fontSize,
      compactDot:getComputedStyle(p.querySelector('.year-mini-day:not(.year-mini-today)'),'::after').content
     }));
     for(const item of seasonGeometry.season){
      assert.ok(item.skin.includes('.webp'),'Season artwork must be visible');
      assert.ok(item.nightOpacity<.30,'Night shading should not bury the season colors');
     }
     assert.ok(parseFloat(seasonGeometry.compactCellFont)>=12,'Year preserves readable numbers and scrolls where needed');
     await page.screenshot({path:path.join(out,'real-'+device+'-year.png')});
     await current.locator('[data-open-month="7"]').click();
     assert.equal(await page.locator('body').getAttribute('data-view'),'month');
     return seasonGeometry;
    });
    await step(device,'settings show full options without opening language submenu',async()=>{
     await page.locator('header [data-open-panel=settings]').click();
     assert.ok(await page.locator('.ux-panel[data-panel=settings]').isVisible());
     assert.ok(await page.locator('.ux-panel [name=language]').isVisible());
     assert.ok(await page.locator('.ux-panel [name=week]').isVisible());
     assert.ok(await page.locator('.ux-panel [name=gregorian]').count());
     await page.locator('button[data-dismiss-panel]').click();
     assert.equal(await page.locator('.ux-panel').count(),0);
    });
    await step(device,'language switch and week defaults survive refresh',async()=>{
     await language(page,'cop');
     assert.equal(await page.locator('.month-section').nth(2).getAttribute('data-week'),'10');
     await page.reload();await page.locator('.time-rail').waitFor();
     assert.equal(await page.locator('body').getAttribute('data-language'),'cop');
     assert.equal(await page.locator('.month-section').nth(2).getAttribute('data-week'),'10');
     await language(page,'egy');
     assert.equal(await page.locator('.month-section').nth(2).getAttribute('data-week'),'10');
     await language(page,'ar');
     assert.equal(await page.locator('.month-section').nth(2).getAttribute('data-week'),'7');
    });
    await step(device,'add appointment save, see it immediately and after reload',async()=>{
     await page.locator('[data-primary-view=today]').click();
     const item=await saveEvent(page,'User journey '+device);
     assert.equal(await page.locator('body').getAttribute('data-view'),'day');
     const matches=await page.locator('.timeline-event[data-edit="'+item.id+'"]').count();
     assert.ok(matches,'Saved appointment should be visible on its own day');
     await page.reload();await page.locator('.time-rail').waitFor();
     assert.ok((await record(page,'scheduler')).items.some(i=>i.id===item.id),'Saved item must survive reload');
     return {id:item.id,day:item.startDay};
    });
    await step(device,'search for saved appointment and navigate to result',async()=>{
     await page.locator('header [data-search]').click();
     const input=page.locator('.search-panel [name=query]');
     await input.fill('User journey '+device);
     const results=page.locator('.search-results [data-result]');
     assert.ok(await results.count(),'Search should find the event');
     await results.first().click();
     assert.equal(await page.locator('body').getAttribute('data-view'),'day');
     assert.equal(await page.locator('.search-panel').count(),0);
    });
    await step(device,'edit appointment then dismiss without saving',async()=>{
     const event=(await record(page,'scheduler')).items.find(x=>x.title==='User journey '+device);
     const eventBlock=page.locator('.timeline-event[data-edit="'+event.id+'"]');
     await eventBlock.locator('.event-drag').click();
     const editor=page.locator('#event-editor');
     await editor.locator('[name=title]').fill('Cancelled edit '+device);
     await auditTools.cancelEditor(page);
     assert.equal(await page.locator('#event-editor').count(),0);
     assert.equal((await record(page,'scheduler')).items.find(i=>i.id===event.id).title,'User journey '+device);
    });
    await step(device,'edit appointment and explicitly save',async()=>{
     const event=(await record(page,'scheduler')).items.find(x=>x.title==='User journey '+device);
     await page.locator('.timeline-event[data-edit="'+event.id+'"] .event-drag').click();
     await page.locator('#event-editor [name=title]').fill('Updated journey '+device);
     await page.locator('#event-editor .save-button').click();
     await page.locator('#event-editor').waitFor({state:'detached'});
     assert.equal((await record(page,'scheduler')).items.find(i=>i.id===event.id).title,'Updated journey '+device);
    });
    await step(device,'appointments list shows item and quick delete works',async()=>{
     await page.locator('[data-appointments]').click();
     const panel=page.locator('.ux-panel[data-panel=appointments]');
     const event=(await record(page,'scheduler')).items.find(x=>x.title==='Updated journey '+device);
     assert.ok(await panel.locator('[data-edit="'+event.id+'"]').count());
     await panel.locator('[data-quick-delete="'+event.id+'"]').click();
     await page.locator('.app-feedback button').first().click();
     assert.ok(!(await record(page,'scheduler')).items.some(i=>i.id===event.id),'Delete must remove saved item');
     await page.locator('button[data-dismiss-panel]').click();
    });
    await step(device,'custom recurrence every six days remains visible',async()=>{
     await page.locator('header [data-new]').click();
     const editor=page.locator('#event-editor');
     await editor.locator('[name=title]').fill('Repeat every six '+device);
     await editor.locator('[name=repeat]').selectOption('custom');
     await editor.locator('[name=repeatEvery]').selectOption('6');
     await editor.locator('[name=repeatUnit]').selectOption('day');
     assert.ok(await editor.locator('.repeat-preview').isVisible());
     await editor.locator('.save-button').click();
     await editor.waitFor({state:'detached'});
     const saved=(await record(page,'scheduler')).items.find(i=>i.title==='Repeat every six '+device);
     assert.ok(saved&&saved.repeat==='custom'&&saved.repeatEvery===6&&saved.repeatUnit==='day');
     const follows=await page.evaluate(async day=>{
      const {itemsForDay}=await import('./scheduler.js');
      const {readRecord}=await import('./storage.js');
      const state=await readRecord('scheduler');return itemsForDay(state,day+6);
     },saved.startDay);
     assert.ok(follows.some(x=>x.id===saved.id),'Next occurrence missing');
    });
    await step(device,'searching a past recurring series opens its next occurrence',async()=>{
     const seeded=await page.evaluate(async title=>{
      const calendar=await import('./calendar.js');
      const domain=await import('./scheduler.js');
      const storage=await import('./storage.js');
      const state=await storage.readRecord('scheduler');
      const now=new Date();
      const today=calendar.dayNumber([now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-'));
      const item=domain.createItem({
       title,startDay:today-7,startMinutes:660,endMinutes:720,
       calendarId:'personal',repeat:'custom',repeatEvery:6,repeatUnit:'day'
      });
      state.items.push(item);await storage.writeRecord('scheduler',state);
      return {id:item.id,next:today+5,original:today-7};
     },'Old repeating shift '+device);
     await page.reload();
     await page.locator('.time-rail').waitFor();
     await page.locator('header [data-search]').click();
     await page.locator('.search-panel [name=query]').fill('Old repeating shift '+device);
     const result=page.locator('.search-results [data-search-id="'+seeded.id+'"]');
     assert.ok(await result.count(),'Past recurring event must be searchable');
     assert.equal(Number(await result.getAttribute('data-result')),seeded.next,
      'Search should lead to upcoming occurrence, not original series date');
     await result.click();
     assert.equal(await page.locator('body').getAttribute('data-view'),'day');
     assert.ok(await page.locator('.time-panel[data-focus-day="'+seeded.next+'"] .timeline-event[data-edit="'+seeded.id+'"]').count(),
      'Upcoming recurring event is missing after search navigation');
    });
    await step(device,'create a Gregorian birthday that recurs every year and survives reload',async()=>{
     await page.locator('header [data-new]').click();
     await page.locator('#event-editor input[name=kind][value=occasion]').check();
     const editor=page.locator('#event-editor.occasion-editor');
     assert.ok(await editor.isVisible(),'Personal occasion editor should open');
     await editor.locator('[name=title]').fill('Birthday '+device);
     await editor.locator('[name=occasionType]').selectOption('birthday');
     await editor.locator('[name=occasionCalendar]').selectOption('gregorian');
     await editor.locator('[name=gregDate]').fill('1991-05-10');
     await editor.locator('[name=occasionRepeat]').selectOption('yearly');
     await editor.locator('.save-button').click();
     await editor.waitFor({state:'detached'});
     const item=(await record(page,'scheduler')).items.find(x=>x.title==='Birthday '+device);
     assert.ok(item,'Birthday was not persisted');
     assert.equal(item.repeat,'gregYearly');
     assert.equal(item.occasionType,'birthday');
     assert.equal(item.occasionCalendar,'gregorian');
     assert.equal(item.allDay,true);
     assert.equal(item.startDay,await page.evaluate(async()=> (await import('./calendar.js')).dayNumber('1991-05-10')));
     assert.ok(await page.locator('.all-day [data-edit="'+item.id+'"]').count(),'New birthday must be visible on its next occurrence');
     await page.reload();await page.locator('.time-rail').waitFor();
     assert.ok((await record(page,'scheduler')).items.some(x=>x.id===item.id),'Birthday not restored after reload');
     await page.locator('header [data-open-panel=settings]').click();
     await page.locator('.ux-panel [name=showHolidays]').uncheck();
     assert.equal((await record(page,'preferences')).showHolidays,false);
     await page.locator('button[data-dismiss-panel]').click();
     assert.ok((await record(page,'scheduler')).items.some(x=>x.id===item.id),
      'Hiding national occasions must not hide or remove personal birthdays');
     await page.locator('header [data-open-panel=settings]').click();
     await page.locator('.ux-panel [name=showHolidays]').check();
     await page.locator('button[data-dismiss-panel]').click();
    });
    await step(device,'create and edit Egyptian-year wedding anniversary',async()=>{
     await page.locator('header [data-new]').click();
     await page.locator('#event-editor input[name=kind][value=occasion]').check();
     const form=page.locator('#event-editor.occasion-editor');
     await form.locator('[name=title]').fill('Wedding anniversary '+device);
     await form.locator('[name=occasionType]').selectOption('anniversary');
     await form.locator('[name=occasionCalendar]').selectOption('egyptian');
     assert.ok(await form.locator('[data-occasion-egy]').isVisible(),'Egyptian date editor must appear');
     assert.equal(await form.locator('[data-occasion-greg]').isVisible(),false);
     await form.locator('.save-button').click();
     await form.waitFor({state:'detached'});
     const item=(await record(page,'scheduler')).items.find(x=>x.title==='Wedding anniversary '+device);
     assert.ok(item&&item.repeat==='egyYearly'&&item.occasionType==='anniversary',
      'Egyptian anniversary must use Egyptian year recurrence');
     assert.equal(await page.locator('body').getAttribute('data-view'),'month','Save returns to its launching Month');
     await auditTools.chooseView(page,'day');
     await page.locator('.all-day [data-edit="'+item.id+'"]').click();
     const editor=page.locator('#event-editor.occasion-editor');
     await editor.locator('[name=title]').fill('Anniversary updated '+device);
     await editor.locator('.save-button').click();
     assert.equal((await record(page,'scheduler')).items.find(x=>x.id===item.id).title,
      'Anniversary updated '+device);
    });
    await step(device,'Today returns to the current timeframe',async()=>{
     await auditTools.chooseView(page,'month');
     assert.equal(await page.locator('body').getAttribute('data-view'),'month');
     await page.locator('[data-primary-view=today]').click();
     assert.equal(await page.locator('body').getAttribute('data-view'),'month');
     await page.locator('.time-panel[data-stream-kind=month]').nth(2).locator('button.date[data-date]').first().click();
     await page.locator('[data-primary-view=today]').click();
     assert.equal(await page.locator('body').getAttribute('data-view'),'day');
    });
    await step(device,'export local backups through Settings',async()=>{
     await page.locator('header [data-open-panel=settings]').click();
     await page.locator('.ux-panel [data-backup]').click();
     const panel=page.locator('.renpet-backup-panel');
     await panel.waitFor();
     const [jsonExport]=await Promise.all([
      page.waitForEvent('download'),panel.locator('[data-backup=export]').click()
     ]);
     assert.match(jsonExport.suggestedFilename(),/^renpet-\d{4}-\d{2}-\d{2}\.json$/,'Local JSON backup should download');
     await panel.locator('[data-flow-back]').click();
     const [calendarExport]=await Promise.all([
      page.waitForEvent('download'),panel.locator('[data-backup=ics]').click()
     ]);
     assert.match(calendarExport.suggestedFilename(),/\.ics$/,'Local ICS export should download');
     await page.locator('.renpet-backup-overlay').click({position:{x:4,y:4}});
     assert.equal(await page.locator('.renpet-backup-panel').count(),0,'Backup popover should close on outside tap');
    });
    await step(device,'no broken visible controls and no uncaught errors',async()=>{
     assert.deepEqual(errors,[],'Unhandled page errors');
     const dayType=await page.locator('.time-panel[data-stream-kind="day"]').nth(2).evaluate(p=>{
      const timeline=p.querySelector('.timeline');
      const h=p.querySelector('.timeline-hour>span');
      return {
       background:getComputedStyle(timeline).backgroundImage,
       clockSize:parseFloat(getComputedStyle(h).fontSize),
       clockColor:getComputedStyle(h).color
      };
     });
     assert.ok(dayType.background.includes('rgba(255, 249, 232')||dayType.background.includes('rgba(255, 248, 233'),
       'Day writing surface should be paper, not raw illustrated scenery: '+dayType.background);
     assert.ok(dayType.clockSize>=13,'Timeline hours must be readable on small screens');
     const survey=await page.evaluate(()=>{
      const all=[...document.querySelectorAll('button')].filter(el=>{
       const cs=getComputedStyle(el),r=el.getBoundingClientRect();
       return cs.visibility==='visible'&&cs.display!=='none'&&r.width>0&&r.height>0&&r.left>=0&&r.top>=0&&r.right<=innerWidth+3&&r.bottom<=innerHeight+3;
      });
      const unnamed=all.filter(el=>!el.getAttribute('aria-label')&&!el.textContent.trim()&&!el.querySelector('svg[aria-label]'));
      return {visibleButtons:all.length,unnamed:unnamed.length,unnamedSample:unnamed.slice(0,4).map(el=>el.outerHTML.slice(0,180)),horizontalOverflow:document.documentElement.scrollWidth-innerWidth};
     });
     assert.ok(survey.horizontalOverflow<=3,'Horizontal overflow');
     assert.equal(survey.unnamed,0,'Unlabeled icon buttons');
     await page.screenshot({path:path.join(out,'real-'+device+'-day.png')});
     return survey;
    });
   }finally{await context.close();}
  }
 }finally{await browser.close();}
 fs.writeFileSync(path.join(out,'real-user-journeys.json'),JSON.stringify({checks,issues},null,2));
 console.log('RENPET_REAL_USER_AUDIT',JSON.stringify({checks,issues}));
 if(issues.length){process.exitCode=1;console.error('RENPET_REAL_USER_ISSUES',issues.length);}
}
main().catch(error=>{console.error(error);process.exitCode=1;});

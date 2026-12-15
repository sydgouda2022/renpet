// R01–R30 regressions exercise outcomes through the application UI and IndexedDB.
const {chromium,webkit}=require('playwright');
const assert=require('node:assert/strict');
const {boot,record,chooseView,cancelEditor,testEngines,language}=require('./browser-tools.cjs');
async function fixture(page){
 await page.evaluate(async()=>{
  const [{createItem,emptyState},{dayNumber},{readRecord,writeRecord}]=await Promise.all([import('./scheduler.js'),import('./calendar.js'),import('./storage.js')]);
  const now=new Date(),day=dayNumber([now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-'));
  const state=emptyState();const add=fields=>{const item=createItem({title:'Fixture',startDay:day,endDay:day,startMinutes:600,endMinutes:660,...fields});state.items.push(item);return item;};
  add({title:'QA Short',startMinutes:960,endMinutes:965,alert:'15min',notes:'Preserve me'});
  add({title:'QA Overnight',startMinutes:1410,endDay:day+1,endMinutes:30});
  add({title:'QA Reminder',kind:'reminder',startMinutes:720,endMinutes:780});
  for(let n=0;n<5;n++)add({title:'QA Group '+n,startMinutes:840,endMinutes:900});
  state.calendars[1].visible=false;add({title:'QA Hidden',calendarId:'work',allDay:true});
  await readRecord('scheduler');await writeRecord('scheduler',state);
 });await page.reload();await page.locator('.time-rail').waitFor();
}
async function search(page,title){await page.locator('[data-search]').click();await page.locator('[name=query]').fill(title);await page.locator('[data-search-id]').first().click();}
async function verify(engine){
 const browser=await engine.launch({headless:true});const passed=[];
 try{
  const context=await browser.newContext({viewport:{width:1363,height:900},serviceWorkers:'block',timezoneId:'Africa/Cairo'});
  const page=await context.newPage();page.setDefaultTimeout(12000);const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await boot(page);await fixture(page);
  // One active editor owns focus, saves the alarm and restores its agenda origin.
  await page.locator('[data-appointments]').click();
  assert.equal(await page.locator('.ux-panel').getAttribute('role'),'complementary');
  await page.locator('.ux-panel .event-row').filter({hasText:'QA Short'}).click();
  assert.equal(await page.locator('[aria-modal=true]:not([inert])').count(),1);
  const form=page.locator('#event-editor');await form.locator('[name=title]').fill('QA Short renamed');
  assert.equal(await form.locator('[name=alert]').inputValue(),'15min');
  assert.equal(await page.evaluate(()=>document.activeElement.name),'title');
  for(let i=0;i<30;i++){await page.keyboard.press(i<15?'Tab':'Shift+Tab');assert.ok(await page.evaluate(()=>Boolean(document.activeElement.closest('#event-editor,#renpet-keyboard,.app-feedback'))));}
  await form.locator('[name=title]').focus();
  await form.locator('.save-button').click();await page.locator('.ux-panel').waitFor();
  assert.equal((await record(page,'scheduler')).items.find(i=>i.title==='QA Short renamed').alert,'15min');
  assert.equal(await page.locator('body').getAttribute('data-view'),'month');
  assert.match(await page.locator('.ux-panel').innerText(),/QA Short renamed/);
  await page.locator('button[data-dismiss-panel]').click();passed.push('focus ownership, alarm preservation and agenda return');
  // Actual search target is visible, including the overlap picker and hidden calendar preview.
  await search(page,'QA Short renamed');const target=page.locator('.timeline-event').filter({hasText:'QA Short renamed'});
  await target.waitFor();assert.ok(await target.evaluate(el=>{const r=el.getBoundingClientRect(),main=document.querySelector('#main-content').getBoundingClientRect();return r.top>=main.top&&r.bottom<=main.bottom;}));
  await page.locator('[data-return-search]').click();assert.equal(await page.locator('[name=query]').inputValue(),'QA Short renamed');
  await page.locator('[name=query]').fill('QA Group 4');await page.locator('[data-search-id]').click();await page.locator('.crowded-sheet').waitFor();
  assert.equal(await page.evaluate(()=>document.activeElement.textContent.includes('QA Group 4')),true);
  await page.locator('[data-close-crowded]').click();await page.locator('[data-return-search]').click();
  await page.locator('[name=query]').fill('QA Hidden');await page.locator('[data-search-id]').click();await page.locator('.hidden-preview').waitFor();
  assert.match(await page.locator('.hidden-preview').innerText(),/QA Hidden/);
  assert.equal((await record(page,'scheduler')).calendars.find(c=>c.id==='work').visible,false);
  await page.locator('[data-cancel-editor]').click();assert.equal(await page.locator('[name=query]').inputValue(),'QA Hidden');
  await page.locator('[data-search]').click();passed.push('search target, overlap and hidden-calendar context');
  // Dirty backdrop, kind changes, invalid data, and rotation preserve the complete draft.
  await chooseView(page,'month');await page.locator('header [data-new]').click();await form.locator('[name=title]').fill('Draft survives');
  await form.locator('.advanced-fields summary').click();await form.locator('[name=notes]').fill('Draft notes');await form.locator('[name=calendarId]').selectOption('home');
  await page.locator('.sheet-overlay').click({position:{x:2,y:2}});assert.equal(await form.locator('[name=title]').inputValue(),'Draft survives');
  await form.locator('[name=kind][value=occasion]').check();await form.locator('[name=kind][value=event]').check();
  assert.equal(await form.locator('[name=calendarId]').inputValue(),'home');assert.equal(await form.locator('[name=notes]').inputValue(),'Draft notes');
  await page.setViewportSize({width:375,height:812});assert.equal(await form.locator('[name=title]').inputValue(),'Draft survives');
  await form.locator('[data-cancel-editor]').click();await page.locator('[data-keep-editing]').click();assert.equal(await form.locator('[name=title]').inputValue(),'Draft survives');
  await cancelEditor(page);await page.setViewportSize({width:1363,height:900});passed.push('dirty draft, kind switch and viewport preservation');
  // Roving focus has one entry among mounted months; arrows never activate Day.
  await chooseView(page,'month');assert.equal(await page.locator('.date[tabindex="0"]').count(),1);
  const active=page.locator('.date[tabindex="0"]'),first=Number(await active.getAttribute('data-date'));await active.focus();await page.keyboard.press('ArrowLeft');
  assert.equal(Number(await page.locator('.date:focus').getAttribute('data-date')),first+1);assert.equal(await page.locator('body').getAttribute('data-view'),'month');
  await page.keyboard.press('Enter');assert.equal(await page.locator('body').getAttribute('data-view'),'day');passed.push('calendar roving focus and RTL activation');
  // The period heading opens only the parent period and preserves the selected date.
  const selectedDay=first+1;
  const selectedDate=await page.evaluate(async day=>(await import('./calendar.js')).toEgyptian(day),selectedDay);
  const parent=page.locator('header [data-up-level]');
  await parent.click();
  assert.equal(await page.locator('body').getAttribute('data-view'),'month');
  assert.equal(await page.locator('.date.chosen').getAttribute('data-date'),String(selectedDay));
  await parent.press('Enter');
  assert.equal(await page.locator('body').getAttribute('data-view'),'year');
  assert.equal(await page.locator('.ux-timeframe button').count(),0,'Year displays a plain label');
  const selectedMonth=page.locator('[data-open-month].active-month');
  assert.equal(await selectedMonth.getAttribute('data-year'),String(selectedDate.year));
  assert.equal(await selectedMonth.getAttribute('data-open-month'),String(selectedDate.month));
  await selectedMonth.click();
  assert.equal(await page.locator('.date.chosen').getAttribute('data-date'),String(selectedDay));
  await page.locator('.date.chosen').click();
  assert.equal(await page.locator('body').getAttribute('data-view'),'day');
  passed.push('one-tap Day to Month to Year navigation and selected-date round trip');
  // Localized time picker cancel/apply and visible units, without resetting other fields.
  await page.locator('header [data-new]').click();await form.locator('[name=title]').fill('Time draft');
  await form.locator('[data-time-open=start]').click();assert.ok(await form.locator('[data-time-hours] h3').isVisible());
  const before=await form.locator('[name=start]').inputValue();await form.locator('[data-time-hour="14"]').click();await form.locator('[data-time-dismiss]').click();assert.equal(await form.locator('[name=start]').inputValue(),before);
  await form.locator('[data-time-open=start]').click();await form.locator('[data-time-hour="14"]').click();await form.locator('[data-time-minute="30"]').click();await form.locator('[data-time-confirm]').click();assert.equal(await form.locator('[name=start]').inputValue(),'14:30');
  await cancelEditor(page);passed.push('time unit labels and cancel/apply');
  // Text is reviewed before a single atomic import commit, then explicit Undo.
  await page.locator('[data-open-panel=settings]').click();await page.locator('[data-backup]').click();await page.locator('[data-backup="import-ics"]').click();
  const source=['BEGIN:VCALENDAR','VERSION:2.0','BEGIN:VEVENT','UID:audit-long','DTSTART:20261212T160000','DTEND:20261212T170000','SUMMARY:'+'A'.repeat(324),'BEGIN:VALARM','ACTION:DISPLAY','DESCRIPTION:Only alarm text','TRIGGER:-PT15M','END:VALARM','END:VEVENT','END:VCALENDAR'].join('\r\n');
  const count=(await record(page,'scheduler')).items.length;
  await page.locator('[data-flow-file]').setInputFiles({name:'audit.ics',mimeType:'text/calendar',buffer:Buffer.from(source)});await page.locator('.import-review').waitFor();
  assert.equal((await record(page,'scheduler')).items.length,count);assert.equal(await page.locator('[data-flow-apply]').isEnabled(),false);
  await page.locator('[data-review-field=title]').check();assert.equal(await page.locator('.import-review[data-review-status=needs-review]').count(),0);
  await page.locator('[data-flow-apply]').click();await page.locator('.data-result').waitFor();const imported=(await record(page,'scheduler')).items.find(i=>i.importUID==='audit-long');
  assert.equal(imported.title.length,200);assert.equal(imported.notes,'');assert.equal(imported.alert,'15min');
  await page.locator('[data-backup=undo]').click();await page.locator('[data-flow-apply]').click();await page.locator('.data-result').waitFor();assert.equal((await record(page,'scheduler')).items.length,count);
  await page.locator('[data-data-close]').click();await page.locator('button[data-dismiss-panel]').click();passed.push('preflight shortening, alarm isolation, atomic apply and undo');
  // Calendar edits keep IDs; deletion moves complete records to a named destination.
  await page.locator('[data-open-panel=settings]').click();await page.locator('[data-open-panel=calendars]').click();
  await page.locator('[data-edit-calendar=personal]').click();const calendarForm=page.locator('[data-calendar-form=personal]');
  await calendarForm.locator('[name=name]').fill('QA Personal');await calendarForm.locator('[name=color]').fill('#23584c');await calendarForm.locator('[type=submit]').click();await calendarForm.waitFor({state:'detached'});
  let data=await record(page,'scheduler');assert.equal(data.calendars.find(c=>c.id==='personal').name.ar,'QA Personal');assert.equal(data.calendars.find(c=>c.id==='personal').color.toLowerCase(),'#23584c');assert.equal(data.items.find(i=>i.title==='QA Short renamed').alert,'15min');
  await page.locator('[data-edit-calendar=work]').click();await page.locator('[data-remove-cal=work]').click();const removal=page.locator('[data-calendar-delete=work]');
  await removal.locator('[name=destination]').selectOption('home');assert.match(await removal.locator('.calendar-move-summary').innerText(),/المنزل/);await removal.locator('[type=submit]').click();await removal.waitFor({state:'detached'});
  data=await record(page,'scheduler');assert.equal(data.items.find(i=>i.title==='QA Hidden').calendarId,'home');assert.ok(!data.calendars.some(c=>c.id==='work'));await page.locator('button[data-dismiss-panel]').click();passed.push('calendar rename, recolor and explicit move destination');
  // A finite custom series is stored from the UI, and transient Saved expires.
  await page.locator('header [data-new]').click();await form.locator('[name=title]').fill('Finite UI series');await form.locator('[name=repeat]').selectOption('custom');await form.locator('[name=repeatEnd]').selectOption('afterCount');await form.locator('[name=repeatCount]').fill('3');
  await form.locator('.save-button').click();await page.locator('.save-confirmation').waitFor();data=await record(page,'scheduler');assert.deepEqual(data.items.find(i=>i.title==='Finite UI series').repeatEnd,{kind:'afterCount',count:3});await page.locator('.save-confirmation').waitFor({state:'detached',timeout:4500});passed.push('finite recurrence controls and three-second success notice');
  // Native writing keyboard pages keep one shell size and the current draft.
  await page.setViewportSize({width:375,height:900});await language(page,'egy');await page.locator('header [data-new]').click();await form.locator('[name=title]').fill('𓀀');
  const keyboard=page.locator('#renpet-keyboard');await keyboard.waitFor();const height=await keyboard.evaluate(el=>el.getBoundingClientRect().height);
  for(const tab of ['bi','tri','uni']){await keyboard.locator('[data-kb-tab="'+tab+'"]').click();assert.equal(await keyboard.evaluate(el=>el.getBoundingClientRect().height),height);assert.equal(await form.locator('[name=title]').inputValue(),'𓀀');}
  await keyboard.locator('[data-kb-done]').click();await cancelEditor(page);await language(page,'ar');passed.push('stable hieroglyphic keyboard pages and draft');
  // Responsive layout and writing surfaces are measured in every language.
  for(const width of [320,375,430,768,1024,1363]){
   await page.setViewportSize({width,height:900});
   for(const id of ['ar','cop','egy']){
    await language(page,id);await chooseView(page,'month');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
    assert.ok(await page.locator('.date[tabindex="0"]').evaluate(el=>{const r=el.getBoundingClientRect();return r.width>=24&&r.height>=56;}));
    assert.ok(await page.locator('.greg-day').first().evaluate(el=>parseFloat(getComputedStyle(el).fontSize)>=13));
    await chooseView(page,'year');const geometry=await page.locator('.year-overview').nth(1).evaluate(el=>({cols:Number(getComputedStyle(el).getPropertyValue('--year-columns')),font:parseFloat(getComputedStyle(el.querySelector('.year-mini-day')).fontSize),height:el.scrollHeight}));
    assert.equal(geometry.cols,width>=700?4:2);assert.ok(geometry.font>=12);assert.ok(geometry.height>0);
    await chooseView(page,'day');assert.ok(await page.locator('.time-panel[data-stream-kind=day]').nth(2).locator('.day-heading-native').isVisible(),'Full native Day date remains visible on phones too');
   }
  }
  passed.push('six viewport widths, three languages, readable date and Year geometry');
  assert.deepEqual(errors,[]);await context.close();
 }finally{await browser.close();}
 console.log('RENPET_AUDIT_EXPERIENCE',JSON.stringify({engine:engine.name(),passed}));
}
(async()=>{for(const engine of testEngines(chromium,webkit))await verify(engine);})().catch(error=>{console.error(error);process.exitCode=1;});

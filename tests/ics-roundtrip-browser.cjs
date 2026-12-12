const {chromium,webkit}=require('playwright');
const assert=require('node:assert/strict');
const {boot,record,testEngines}=require('./browser-tools.cjs');
async function verify(engine){
 const browser=await engine.launch({headless:true});
 const context=await browser.newContext({serviceWorkers:'block',viewport:{width:390,height:844}}),page=await context.newPage();
 let nativeDialogs=0;page.on('dialog',async dialog=>{nativeDialogs++;await dialog.dismiss();});
 try{
  await boot(page);
  const ics=await page.evaluate(async()=>{
   const [{createItem,emptyState,occursOn},{dayNumber},{exportICS}]=await Promise.all([import('./scheduler.js'),import('./calendar.js'),import('./ics-core.mjs')]);
   const state=emptyState();state.items.push(createItem({title:'Roundtrip anniversary',startDay:dayNumber('2024-02-29'),allDay:true,startMinutes:0,endMinutes:1440,occasionType:'anniversary',occasionCalendar:'gregorian',repeat:'gregYearly'}),createItem({title:'Roundtrip reminder',kind:'reminder',startDay:dayNumber('2026-11-02'),startMinutes:540,endMinutes:600,notes:'Exact note',alert:'15min'}));
   const source=exportICS(state,occursOn,{today:dayNumber('2026-11-02')}).text;
   const bad=['BEGIN:VEVENT','UID:unsupported-external-rule','DTSTART;VALUE=DATE:20261104','DTEND;VALUE=DATE:20261105','SUMMARY:Unsupported complex rule','RRULE:FREQ=MONTHLY;BYDAY=MO','END:VEVENT',''].join('\r\n');
   return source.replace('END:VCALENDAR',bad+'END:VCALENDAR');
  });
  await page.locator('[data-open-panel=settings]').click();await page.locator('[data-backup]').click();
  const choose=async name=>{await page.locator('[data-backup="import-ics"]').click();await page.locator('[data-flow-file]').setInputFiles({name,mimeType:'text/calendar',buffer:Buffer.from(ics)});await page.locator('[data-flow-apply]').waitFor();};
  await choose('renpet-test.ics');
  const totals=await page.locator('.import-counts dd').allTextContents();assert.equal(totals[1],'2');assert.equal(totals[5],'1');
  assert.equal((await record(page,'scheduler'))?.items?.length||0,0,'Preview does not write');
  await page.locator('[data-flow-apply]').click();await page.locator('.data-result').waitFor();
  const stored=await record(page,'scheduler');assert.equal(stored.items.length,2);
  const anniversary=stored.items.find(i=>i.title==='Roundtrip anniversary'),reminder=stored.items.find(i=>i.title==='Roundtrip reminder');
  assert.equal(anniversary.repeat,'gregYearly');assert.equal(anniversary.occasionType,'anniversary');assert.equal(anniversary.occasionCalendar,'gregorian');assert.equal(reminder.kind,'reminder');assert.equal(reminder.notes,'Exact note');assert.equal(reminder.alert,'15min');
  await page.locator('[data-flow-back]').click();await choose('again.ics');
  const again=await page.locator('.import-counts dd').allTextContents();assert.equal(again[4],'2');assert.equal(again[5],'1');assert.equal(await page.locator('[data-flow-apply]').isEnabled(),false);
  assert.equal((await record(page,'scheduler')).items.length,2);assert.equal(nativeDialogs,0);
  console.log('RENPET_ICS_ROUNDTRIP',JSON.stringify({engine:engine.name(),imported:2,unsupported:1,duplicateReimport:2,alarmsPreserved:true,noNativeDialogChain:true}));
 }finally{await context.close();await browser.close();}
}
(async()=>{for(const engine of testEngines(chromium,webkit))await verify(engine);})().catch(error=>{console.error(error);process.exitCode=1;});

const {chromium,webkit}=require('playwright');
const assert=require('node:assert/strict');
const {boot,record,testEngines}=require('./browser-tools.cjs');
async function verify(engine){
 const browser=await engine.launch({headless:true}),context=await browser.newContext({serviceWorkers:'block',timezoneId:'Africa/Cairo',viewport:{width:390,height:844}}),page=await context.newPage();
 try{
  await page.clock.setFixedTime(new Date('2026-12-12T10:00:00+02:00'));await boot(page);
  await page.evaluate(async()=>{
   const [{emptyState,createItem},{dayNumber},{readRecord,writeRecord}]=await Promise.all([import('./scheduler.js'),import('./calendar.js'),import('./storage.js')]);
   const state=emptyState(),day=dayNumber('2026-12-12');
   for(const [title,minute] of [['Missed alert one',595],['Missed alert two',597]])state.items.push(createItem({title,startDay:day,startMinutes:minute,endMinutes:minute+30,alert:'atTime'}));
   state.items.push(createItem({title:'Completed reminder',kind:'reminder',startDay:day,startMinutes:599,alert:'atTime',completed:true}));
   const excluded=createItem({title:'Excluded occurrence',startDay:day,startMinutes:598,alert:'atTime',repeat:'daily'});excluded.excludedDays=[day];state.items.push(excluded);
   await readRecord('scheduler');await writeRecord('scheduler',state);
  });
  await page.reload();await page.locator('.time-rail').waitFor();await page.locator('.app-feedback').waitFor();
  assert.match(await page.locator('.app-feedback').innerText(),/Missed alert one/);assert.match(await page.locator('.app-feedback').innerText(),/Missed alert two/);
  assert.equal(await page.locator('.app-feedback').count(),1,'Missed alerts form one summary');
  const ledger=await record(page,'alerts');assert.equal(Object.keys(ledger).length,2,'Completed and excluded items do not alert');
  await page.reload();await page.locator('.time-rail').waitFor();await page.waitForTimeout(500);
  assert.equal(await page.locator('.app-feedback').count(),0,'Reload does not replay delivered alerts');assert.deepEqual(await record(page,'alerts'),ledger);
  await page.locator('[data-open-panel=settings]').click();await page.locator('[data-enable-alerts]').click();
  await page.locator('.app-feedback').waitFor();assert.match(await page.locator('.app-feedback').innerText(),/رنبت/);
  console.log('RENPET_FOREGROUND_ALERTS',JSON.stringify({engine:engine.name(),summaryOnce:true,ledgerPersists:true,completionAndExclusionRespected:true,inAppFallback:true}));
 }finally{await context.close();await browser.close();}
}
(async()=>{for(const engine of testEngines(chromium,webkit))await verify(engine);})().catch(error=>{console.error(error);process.exitCode=1;});

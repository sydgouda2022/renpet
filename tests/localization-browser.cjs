const {chromium,webkit}=require('playwright');
const assert=require('node:assert/strict');
const {boot,record}=require('./browser-tools.cjs');
const scripts={ar:/\p{Script=Arabic}/u,cop:/\p{Script=Coptic}/u,egy:/\p{Script=Egyptian_Hieroglyphs}/u};
async function check(page,selector,language){
 const data=await page.locator(selector).evaluate(el=>[el.innerText,...Array.from(el.querySelectorAll('option,[aria-label],[title],[placeholder]')).flatMap(e=>[
  e.tagName==='OPTION'?e.textContent:'',e.getAttribute('aria-label')||'',e.getAttribute('title')||'',e.getAttribute('placeholder')||''
 ])].join('\n'));
 assert.match(data,scripts[language],selector+' '+language);
 // These fixtures contain no user-entered text, only app-provided copy.
 for(const other of Object.keys(scripts).filter(l=>l!==language))assert.doesNotMatch(data,scripts[other],selector+' leaked '+other+' into '+language);
 assert.equal(await page.locator('html').getAttribute('lang'),language);
 assert.equal(await page.locator('html').getAttribute('dir'),language==='ar'?'rtl':'ltr');
}
async function scenario(engine){
 const browser=await engine.launch({headless:true});
 try{
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  const page=await context.newPage();page.setDefaultTimeout(15000);
  await boot(page);
  for(const language of ['cop','egy','ar']){
   await page.locator('header [data-open-panel=settings]').click();
   await page.locator('[name=language]').selectOption(language);
   await check(page,'.ux-panel',language);
   assert.equal(await page.locator('[name=language]').inputValue(),language);
   await page.locator('[data-backup]').click();
   await page.locator('.renpet-backup-panel').waitFor();
   await check(page,'.renpet-backup-panel',language);
   await page.locator('[data-backup="import-ics"]').click();
   await check(page,'.renpet-backup-panel',language);
   assert.equal(await page.locator('[data-flow-file]').getAttribute('class'),'sr-only');
   await page.locator('[data-flow-back]').click();
   await page.locator('[data-data-back]').click();
   await page.locator('button[data-dismiss-panel]').click();
   await page.locator('header [data-search]').click();
   await check(page,'.search-panel',language);
   await page.locator('header [data-search]').click();
   await page.locator('header [data-new]').click();
   await check(page,'#event-editor',language);
   await page.locator('[data-cancel-editor]').click();
   await page.waitForFunction(async language=>(await (await import('./storage.js')).readRecord('preferences'))?.language===language,language);
   await page.reload({waitUntil:'domcontentloaded'});
   await page.locator('.time-rail').waitFor();
   assert.equal(await page.locator('html').getAttribute('lang'),language);
   assert.equal((await record(page,'preferences')).language,language);
  }
  // Even when the application module cannot start, the previous language
  // remains available through the language-only boot mirror.
  await page.locator('header [data-open-panel=settings]').click();
  await page.locator('[name=language]').selectOption('cop');
  await page.waitForFunction(()=>localStorage.getItem('renpet.boot-language')==='cop');
  await page.route('**/app.js?v=*',route=>route.abort('failed'));
  await page.reload({waitUntil:'domcontentloaded'});
  await page.locator('.renpet-startup-failed').waitFor();
  await check(page,'.renpet-startup-failed','cop');
  await context.close();
 }finally{await browser.close();}
}
(async()=>{for(const engine of [chromium,webkit])await scenario(engine);console.log('Live localization and language persistence verified in Chromium and WebKit');})().catch(error=>{console.error(error);process.exitCode=1;});

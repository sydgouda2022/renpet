const auditTools=require('./browser-tools.cjs');
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {ROOT}=require('./browser-tools.cjs');
const out='renpet-mobile-evidence';fs.mkdirSync(out,{recursive:true});
async function main(){
 const browser=await chromium.launch({channel:'chrome',headless:true,args:['--no-sandbox']});
 const results=[];
 try{
  for(const [name,width,height] of [
   ['iphone',390,844],['ipad-portrait',768,1024],['ipad-landscape',1194,834]
  ]){
   const context=await browser.newContext({viewport:{width,height},isMobile:width<700,hasTouch:true,serviceWorkers:'block',timezoneId:'Africa/Cairo'});
   const page=await context.newPage();page.setDefaultTimeout(20000);
   await page.clock.install({time:new Date('2026-10-25T09:00:00Z')});
   try{
    await page.goto(ROOT,{waitUntil:'domcontentloaded'});
    await page.locator('.time-rail').waitFor();
    await page.evaluate(()=>document.fonts.ready);
    assert.equal(await page.locator('body').getAttribute('data-season'),'akhet');
    const assets=await page.evaluate(async()=>Promise.all(['akhet','peret','shemu'].map(async id=>{
     const response=await fetch('./assets/seasons/'+id+'.webp');
     return {id,ok:response.ok,size:(await response.arrayBuffer()).byteLength};
    })));
    assert.ok(assets.every(a=>a.ok&&a.size>20000),'All local Egyptian botanical landscapes ship with PWA');
    // The old hidden background had all the lighting but was never painted.
    // The actual scroll panel must own the rendered, light-reactive artwork.
    assert.equal(await page.locator('.season-art').count(),0,'No hidden duplicate scenery');
    const activeMonth=page.locator('.time-panel[data-stream-kind=month]').nth(2);
    const art=await activeMonth.evaluate(el=>({
     image:getComputedStyle(el,'::before').backgroundImage,
     pointer:getComputedStyle(el,'::before').pointerEvents,
     shade:getComputedStyle(el,'::after').opacity,
     surface:getComputedStyle(el.querySelector('.month-section')).backgroundColor
    }));
    assert.ok(art.image.includes('akhet.webp'),'Month renders Akhet landscape: '+art.image);
    assert.equal(art.pointer,'none','Artwork cannot intercept calendar taps');
    assert.ok(art.surface.includes('0.9'),'Month has a translucent writing surface');
    assert.ok(Number(art.shade)>0,'Visible month artwork receives night shading');
    const lighting=await page.evaluate(()=>getComputedStyle(document.body).getPropertyValue('--night-opacity').trim());
    // Setting the local time must visibly affect the *painted* landscape.
    await page.clock.setFixedTime(new Date('2026-10-25T00:00:00Z'));
    await page.locator('[data-primary-view=today]').click();
    const night=await page.evaluate(()=>({
     opacity:Number(document.body.style.getPropertyValue('--night-opacity')),
     brightness:Number(document.body.style.getPropertyValue('--scene-brightness')),
     saturation:Number(document.body.style.getPropertyValue('--scene-saturation'))
    }));
    await page.clock.setFixedTime(new Date('2026-10-25T10:00:00Z'));
    await page.locator('[data-primary-view=today]').click();
    const noon=await page.evaluate(()=>({
     opacity:Number(document.body.style.getPropertyValue('--night-opacity')),
     brightness:Number(document.body.style.getPropertyValue('--scene-brightness')),
     saturation:Number(document.body.style.getPropertyValue('--scene-saturation'))
    }));
    assert.ok(night.opacity>noon.opacity+.30,'Night visibly darkens the seasonal artwork');
    assert.ok(night.brightness<noon.brightness-.25,'Day brightens the same artwork');
    assert.notEqual(night.saturation,noon.saturation,'Color warmth follows local hour');
    assert.ok(Number(lighting)>0&&Number(lighting)<1,'Day-night lighting is a continuous opacity');
    // Each four-month season gets its own landscape, not one repeated year skin.
    await auditTools.upLevel(page);
    const yearPanel=page.locator('.time-panel[data-stream-kind="year"]').nth(1);
    assert.equal(await yearPanel.locator('.year-season').count(),3);
    for(const season of ['akhet','peret','shemu']){
     const card=yearPanel.locator('.year-season[data-season="'+season+'"]');
     assert.equal(await card.locator('.year-month').count(),4,season+' contains four months');
     const style=await card.evaluate(el=>({
      image:getComputedStyle(el).backgroundImage,
      imageSize:getComputedStyle(el,'::before').backgroundSize,
      artImage:getComputedStyle(el,'::before').backgroundImage,
      pseudo:getComputedStyle(el,'::before').content,
      mask:getComputedStyle(el,'::before').maskImage,
      shade:getComputedStyle(el,'::after').opacity,
      border:getComputedStyle(el).borderTopWidth
     }));
     assert.ok(style.artImage.includes('/assets/seasons/'+season+'.webp'),season+' artwork must be painted behind month squares: '+style.artImage);
     assert.notEqual(style.pseudo,'none',season+' botanical image layer must be present');
     assert.ok(['100%','100% auto'].includes(style.imageSize),season+' decorative artwork spans full width');
     assert.ok(style.mask.includes('gradient'),season+' scene borders fade into the year surface');
     assert.ok(Number(style.shade)>0,season+' card keeps dynamic night shading');
     assert.equal(style.border,'0px',season+' has no redundant frame around its natural landscape');
    }
    // The actual Year writing surface must occupy its viewport rather than
    // leave wide decorative margins or undersized month strips.
    const geometry=await yearPanel.evaluate(panel=>{
     const main=document.querySelector('#main-content').getBoundingClientRect();
     const overview=panel.querySelector('.year-overview').getBoundingClientRect();
     const seasons=[...panel.querySelectorAll('.year-season')].map(node=>node.getBoundingClientRect());
     const month=panel.querySelector('.year-month').getBoundingClientRect();
     return {
      mainWidth:main.width,mainHeight:main.height,
      overviewWidth:overview.width,overviewHeight:overview.height,
      seasonHeights:seasons.map(r=>r.height),
      seasonRects:seasons.map(r=>({top:r.top,bottom:r.bottom})),
      firstMonthHeight:month.height,
      lastSeasonBottom:seasons.at(-1).bottom,
      overviewBottom:overview.bottom,
      yearBottom:panel.getBoundingClientRect().bottom,
      firstSeasonTop:seasons[0].top
     };
    });
    assert.ok(geometry.overviewWidth/geometry.mainWidth>.90,
     name+' Year should use available width: '+JSON.stringify(geometry));
    assert.ok(geometry.seasonRects.every((rect,index)=>!index||rect.top>=geometry.seasonRects[index-1].bottom-1),
     name+' readable season groups must not overlap: '+JSON.stringify(geometry));
    assert.ok(geometry.firstMonthHeight>(width<700?48:85),
     name+' miniature months are still too compressed: '+JSON.stringify(geometry));
    assert.ok(geometry.overviewHeight/geometry.mainHeight>.86,
     name+' Year should use most of the screen height: '+JSON.stringify(geometry));
    assert.ok(geometry.overviewBottom<=geometry.yearBottom+3,
     name+' all seasons and epagomenal dates should fit within Year: '+JSON.stringify(geometry));
    await page.screenshot({path:path.join(out,name+'-year-season-cards.png'),fullPage:false});
    await yearPanel.locator('[data-open-month="1"]').click();
    for(const [month,season] of [[5,'peret'],[9,'shemu'],[1,'akhet']]){
     await page.locator('[data-primary-view=today]').click();
     await auditTools.upLevel(page);
     const year=page.locator('.time-panel[data-stream-kind=year]').nth(1);
     await year.locator('[data-open-month="'+month+'"]').click();
     assert.equal(await page.locator('body').getAttribute('data-season'),season);
     assert.equal(await page.locator('body').getAttribute('data-view'),'month');
     const monthPanel=page.locator('.time-panel[data-stream-kind="month"]').nth(2);
     const panelStyle=await monthPanel.evaluate(el=>getComputedStyle(el,'::before').backgroundImage);
     assert.ok(panelStyle.includes('/assets/seasons/'+season+'.webp'),
      season+' Month uses its own landscape: '+panelStyle);
    }
    await page.locator('.time-panel[data-stream-kind=month]').nth(2).locator('.date[data-date]').nth(5).click();
    assert.equal(await page.locator('body').getAttribute('data-view'),'day');
    // Top right displays the actual month name in the active language.
    const names=await page.evaluate(async()=>(await(await fetch('./data.json')).json()).months.ar);
    const dayMonth=page.locator('header .period-value');
    assert.equal(await dayMonth.textContent(),names[0]);
    const parentButton=page.locator('header [data-up-level]');
    assert.equal(await parentButton.getAttribute('aria-label'),'فتح '+names[0]);
    assert.equal(await parentButton.getAttribute('aria-haspopup'),null);
    assert.equal(await page.locator('.month-section').count(),0,'iPad Day is independent, without Month panel');
    const dayScene=page.locator('.time-panel[data-stream-kind="day"]').nth(2);
    const dayArt=await dayScene.evaluate(el=>getComputedStyle(el,'::before').backgroundImage);
    assert.ok(dayArt.includes('akhet.webp'),'Day uses same seasonal landscape as its Egyptian month');
    const rect=await page.evaluate(()=>{
     const main=document.querySelector('#main-content').getBoundingClientRect();
     const rail=document.querySelector('.time-rail').getBoundingClientRect();
     return {mainWidth:main.width,railWidth:rail.width,scrollWidth:document.documentElement.scrollWidth};
    });
    assert.ok(rect.railWidth>=rect.mainWidth*.94,'Day fills available landscape width');
    assert.ok(rect.scrollWidth<=width+3,'No horizontal overrun');
    // Dynamic lighting is an optional persistent visual effect. The
    // Egyptian season artwork must not disappear when it is turned off.
    async function chooseLighting(enabled){
     await page.locator('header [data-open-panel="settings"]').click();
     const input=page.locator('.ux-panel [name="dynamicLighting"]');
     assert.equal(await input.isChecked(),!enabled,'Current lighting setting should match previous choice');
     await input.setChecked(enabled);
     assert.equal(await page.locator('.ux-panel [name="dynamicLighting"]').isChecked(),enabled);
     await page.locator('button[data-dismiss-panel]').click();
    }
    async function neutralLighting(){
     const values=await page.evaluate(()=>({
      night:Number(document.body.style.getPropertyValue('--night-opacity')),
      brightness:Number(document.body.style.getPropertyValue('--scene-brightness')),
      saturation:Number(document.body.style.getPropertyValue('--scene-saturation'))
     }));
     assert.deepEqual(values,{night:0,brightness:1,saturation:1},
      'Static seasonal lighting must not depend on clock time');
    }
    await chooseLighting(false);
    const persistedOff=await page.evaluate(async()=>(
     await(await import('./storage.js')).readRecord('preferences')).dynamicLighting);
    assert.equal(persistedOff,false,'Lighting off must be stored in IndexedDB');
    await neutralLighting();
    const staticDayArt=await dayScene.evaluate(el=>({
     image:getComputedStyle(el,'::before').backgroundImage,
     night:getComputedStyle(el,'::after').opacity
    }));
    assert.ok(staticDayArt.image.includes('akhet.webp'),'Day keeps its season background with lighting off');
    assert.equal(Number(staticDayArt.night),0,'Day overlay is invisible when lighting is off');
    // The same global preference applies to Month and all three Year skins.
    await auditTools.upLevel(page);
    await neutralLighting();
    const staticMonth=page.locator('.time-panel[data-stream-kind="month"]').nth(2);
    assert.ok((await staticMonth.evaluate(el=>getComputedStyle(el,'::before').backgroundImage)).includes('akhet.webp'));
    assert.equal(Number(await staticMonth.evaluate(el=>getComputedStyle(el,'::after').opacity)),0);
    await auditTools.upLevel(page);
    await neutralLighting();
    const staticYear=page.locator('.time-panel[data-stream-kind="year"]').nth(1);
    for(const season of ['akhet','peret','shemu']){
     const card=staticYear.locator('.year-season[data-season="'+season+'"]');
     assert.ok((await card.evaluate(el=>getComputedStyle(el,'::before').backgroundImage)).includes(season+'.webp'));
     assert.equal(Number(await card.evaluate(el=>getComputedStyle(el,'::after').opacity)),0,
      season+' must not receive a night overlay when lighting is off');
    }
    await page.reload({waitUntil:'domcontentloaded'});
    await page.locator('.time-rail').waitFor();
    await neutralLighting();
    await page.locator('header [data-open-panel="settings"]').click();
    assert.equal(await page.locator('.ux-panel [name="dynamicLighting"]').isChecked(),false,
     'Off setting survives a reload');
    await page.locator('.ux-panel [name="dynamicLighting"]').check();
    assert.equal(await page.locator('.ux-panel [name="dynamicLighting"]').isChecked(),true);
    await page.locator('button[data-dismiss-panel]').click();
    const restored=await page.evaluate(()=>({
     night:Number(document.body.style.getPropertyValue('--night-opacity')),
     brightness:Number(document.body.style.getPropertyValue('--scene-brightness'))
    }));
    assert.ok(restored.night>0,'Re-enabled lighting restores day/night shading');
    assert.ok(restored.brightness>1,'Re-enabled lighting restores time-dependent brightness');
    assert.equal(await page.evaluate(async()=>(
     await(await import('./storage.js')).readRecord('preferences')).dynamicLighting),true);
    await page.screenshot({path:path.join(out,name+'-season.png'),fullPage:false});
    results.push({name,width,height,assets:assets.map(x=>x.id),lighting,fullWidthDay:true});
   }finally{await context.close();}
  }
 }finally{await browser.close();}
 fs.writeFileSync(path.join(out,'seasonal-ui.json'),JSON.stringify(results,null,2));
 console.log('RENPET_SEASONAL_UI',JSON.stringify(results));
}
main().catch(e=>{console.error(e);process.exitCode=1});

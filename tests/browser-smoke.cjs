const assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs');
const os=require('node:os');
const {chromium}=require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const ext=path.resolve(__dirname,'..');
(async()=>{
 const profile=fs.mkdtempSync(path.join(os.tmpdir(),'cs-profile-'));
 const fixtureExt=fs.mkdtempSync(path.join(os.tmpdir(),'cs-fixture-'));
 fs.cpSync(ext,fixtureExt,{recursive:true});
 const manifestFile=path.join(fixtureExt,'manifest.json');
 const m=JSON.parse(fs.readFileSync(manifestFile));m.host_permissions.push('https://fixture.test/*');fs.writeFileSync(manifestFile,JSON.stringify(m));
 const ctx=await chromium.launchPersistentContext(profile,{executablePath:process.env.CHROMIUM_PATH,headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--disable-background-networking','--disable-extensions-except='+fixtureExt,'--load-extension='+fixtureExt]});
 try{
 const worker=ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker',{timeout:8000});
 const options=await ctx.newPage();const errors=[]; options.on('pageerror',e=>errors.push(e.message));
 await options.goto(worker.url().replace('background.js','options.html'));
 await options.waitForSelector('#sites li');
 await options.locator('details summary').click(); await options.selectOption('#profileSite','https://fixture.test');
 await options.fill('#policy','general support');
 await options.locator('#preview').click();await options.locator('#saveProfile').click();
 await options.waitForFunction(()=>document.querySelector('#status').textContent.includes('사이트별 설정'));
 const page=await ctx.newPage();await page.route('https://fixture.test/**',r=>r.fulfill({contentType:'text/html',body:'<p id="q">same question</p><iframe src="/child"></iframe>'.replace(r.request().url().endsWith('child')?'<iframe src="/child"></iframe>':'__missing__','')}));
 ctx.setDefaultTimeout(5000); await page.goto('https://fixture.test/');await page.bringToFront();
 const call=async action=>worker.evaluate(async a=>{const [tab]=await chrome.tabs.query({active:true,currentWindow:true});return chrome.tabs.sendMessage(tab.id,a);},action);
 await page.locator('#q').click({clickCount:3});await page.keyboard.press('Alt+g');
 const inspect=fn=>worker.evaluate(async src=>{const [tab]=await chrome.tabs.query({active:true,currentWindow:true});const result=await chrome.scripting.executeScript({target:{tabId:tab.id},func:(task)=>{const host=[...document.documentElement.children].find(el=>chrome.dom.openOrClosedShadowRoot(el));const sh=host&&chrome.dom.openOrClosedShadowRoot(host);if(!sh)return null;const e=id=>sh.getElementById(id);if(task==='write'){e('output').value='order A only';e('output').dispatchEvent(new Event('input'));}if(task==='close')e('close').click();return {w:sh.querySelector('.card').getBoundingClientRect().width,reply:e('output').value,disabled:e('copy').disabled,focus:sh.activeElement?.id};},args:[src]});return result[0].result;},fn);
 await options.waitForTimeout(250);const first=await inspect('read');assert.equal(first.w,360);assert.equal(first.focus,'generate');
 await inspect('write');assert.equal((await inspect('read')).disabled,false);await inspect('close');await page.waitForTimeout(450);
 await page.locator('#q').click({clickCount:3});await page.keyboard.press('Alt+g');await page.waitForTimeout(200);assert.equal((await inspect('read')).reply,'');
 await inspect('close');await page.waitForTimeout(450); await page.frames()[1].locator('#q').click({clickCount:3});await page.keyboard.press('Alt+g');await page.waitForTimeout(200);assert.equal((await inspect('read')).disabled,true);
 await inspect('close');
 await worker.evaluate(()=>chrome.scripting.unregisterContentScripts({ids:['cs-pages']}));
 await page.reload();await page.waitForTimeout(450);await page.locator('#q').click({clickCount:3});
 await worker.evaluate(async()=>{const [tab]=await chrome.tabs.query({active:true,currentWindow:true});await openCard(tab);});
 await page.waitForTimeout(250);assert.equal((await inspect('read')).w,360);
 assert.deepEqual(errors,[]);console.log('PASS real Chromium: fixture host/register, policy save, 360px/focus, manual copy enabled, separate repeated text, child Alt+G, missing-script recovery');
 }finally{await ctx.close();
 for(const dir of [profile,fixtureExt]) if(path.dirname(dir)===os.tmpdir() && /^cs-(profile|fixture)-/.test(path.basename(dir))) fs.rmSync(dir,{recursive:true,force:true});
 }
})().catch(e=>{console.error(e.stack);process.exitCode=1});






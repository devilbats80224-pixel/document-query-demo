import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {accessSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const evidence = resolve(process.env.VERIFY_EVIDENCE || 'verification-evidence');
const temp = mkdtempSync(join(tmpdir(), 'demo-check-'));
const cloudFixture = process.env.VERIFY_CLOUD_FIXTURE === '1';
const modelFixture = process.env.VERIFY_MODEL_FIXTURE === '1';
const chrome = [process.env.CHROME_BIN, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean).find(x => { try { accessSync(x); return true; } catch { return false; } });
mkdirSync(evidence, {recursive:true});
const writes = {};
async function until(fn, label) {
  let error;
  for (let i=0; i<160; i++) {
    try { const value=await fn(); if(value) return value; } catch(e) { error=e; }
    await delay(100);
  }
  throw new Error('Timed out: '+label+(error ? ' '+error.message : ''));
}
let app, browser, sock;
let browserLog='';
try {
  assert(chrome && typeof WebSocket === 'function', 'Need Chrome and Node 22+');
  let log='';
  let base=process.env.VERIFY_BASE_URL;
  if(!base) {
  const entry = cloudFixture ? ['cloud_browser_fixture:app','--app-dir','tests'] : modelFixture ? ['model_browser_fixture:app','--app-dir','tests'] : ['api_fastapi:app'];
  app=spawn(process.env.DEMO_PYTHON || 'python3',['-B','-m','uvicorn',...entry,'--host','127.0.0.1','--port','0'],{
    cwd:root,env:{PATH:process.env.PATH,HOME:temp,PYTHONNOUSERSITE:'1'},stdio:['ignore','pipe','pipe']
  });
  for(const stream of [app.stdout,app.stderr]) stream.on('data',chunk=>log+=chunk);
  app.on('error',e=>log+=e.message);
  base=await until(()=>log.match(/Uvicorn running on (http:\/\/127\.0\.0\.1:\d+)/)?.[1], 'app startup');
  }
  assert.match(base,/^https?:\/\/127\.0\.0\.1:\d+$/,'Only inspect a loopback verification target');
  const health=await (await fetch(base+'/health')).json();
  assert.equal(health.mode,cloudFixture?'vercel_cloud':'local_offline');
  browser=spawn(chrome,['--headless','--no-first-run','--no-default-browser-check','--disable-background-networking',
    '--disable-sync','--disable-dev-shm-usage','--remote-debugging-port=0','--remote-debugging-address=127.0.0.1',
    '--user-data-dir='+join(temp,'profile'),'--window-size=1365,960','about:blank'],{stdio:['ignore','ignore','pipe']});
  browser.stderr.on('data',chunk=>browserLog=(browserLog+chunk).slice(-12000));
  // Keep the independent browser check fail-closed, but surface what failed
  // rather than timing out on a file after Chrome has already exited.
  const stopped=new Promise((_,reject)=>{
    browser.once('error',reject);
    browser.once('exit',(code,signal)=>reject(new Error('Chrome exited: '+(signal||code)+' '+browserLog.trim())));
  });
  const devPort=await Promise.race([until(()=>readFileSync(join(temp,'profile','DevToolsActivePort'),'utf8').split('\n')[0],'Chrome startup'),stopped]);
  const tabs=await until(async ()=>(await (await fetch('http://127.0.0.1:'+devPort+'/json/list')).json()).find(x=>x.type==='page'),'Chrome tab');
  sock=new WebSocket(tabs.webSocketDebuggerUrl);
  await until(()=>sock.readyState===WebSocket.OPEN,'browser connection');
  let seq=0;
  const pending=new Map();
  const dialogs=[];
  sock.addEventListener('message',({data})=>{
    const r=JSON.parse(data);
    if(r.method==='Page.javascriptDialogOpening') dialogs.push(r.params);
    const wait=pending.get(r.id);
    if (!wait) return;
    pending.delete(r.id); clearTimeout(wait.timer);
    if(r.error) wait.reject(new Error(JSON.stringify(r.error))); else wait.resolve(r.result);
  });
  function cmd(method, params={}) {
    return new Promise((resolve,reject)=>{
      const id=++seq;
      const timer=setTimeout(()=>{pending.delete(id); reject(new Error('CDP timeout: '+method));},8000);
      pending.set(id,{resolve,reject,timer});
      sock.send(JSON.stringify({id,method,params}));
    });
  }
  async function run(expression) {
    const r=await cmd('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
    if(r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'Page JavaScript failed');
    return r.result.value;
  }
  const screenshot=async name=>writeFileSync(join(evidence,name+'.png'),
    Buffer.from((await cmd('Page.captureScreenshot',{format:'png'})).data,'base64'));
  const downloads=join(temp,'downloads');
  mkdirSync(downloads);
  await cmd('Page.setDownloadBehavior',{behavior:'allow',downloadPath:downloads});
  async function download(selector, pattern) {
    const seen=new Set(readdirSync(downloads));
    await run(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const file=await until(()=>readdirSync(downloads).find(n=>!seen.has(n)&&pattern.test(n)),'complete browser download '+selector);
    const content=readFileSync(join(downloads,file),'utf8');
    rmSync(join(downloads,file));

    return {file,content};
  }
  await cmd('Page.navigate',{url:base+'/knowledge?source=local&mode=bm25'});
  await until(()=>run("document.readyState==='complete' && location.pathname==='/knowledge' && !!document.querySelector('#local-upload button')"),'upload page');
  await until(async ()=>{
    const file=(await cmd('Runtime.evaluate',{expression:"document.querySelector('#doc-files')"})).result.objectId;
    if(!file) return false;
    await cmd('DOM.setFileInputFiles',{objectId:file,files:[join(root,'demo/docs/PDF-200.pdf')]});
    return run("document.querySelector('#doc-files').files.length===1");
  },'stable browser file input');
  await run("document.querySelector('#local-upload button').click()");
  await until(()=>run("document.querySelector('.library-list')?.textContent.includes('PDF-200.pdf')"),'PDF indexed');
  writes.upload='PDF-200.pdf indexed';

  async function query(q) {
    await run(`document.querySelector('#query').value=${JSON.stringify(q)}; document.querySelector('#knowledge-search button').click()`);
    await until(()=>run(`new URL(location.href).searchParams.get('q')===${JSON.stringify(q)} && !!document.querySelector('#search-results section.answer h2')`),'query result');
    return run("({answer:document.querySelector('#search-results section.answer h2').textContent, sources:document.querySelector('#document-sources').innerText, count:document.querySelectorAll('#document-sources .source-ref').length})");
  }
  const found=await query('PDF-200 ALARM-931');
  assert.equal(found.answer,'找到可引用片段');
  assert.match(found.sources,/PDF-200\.pdf/);
  assert(found.count>0);
  await run("document.querySelector('#document-sources .source-ref').open=true");
  assert.match(await run("document.querySelector('#document-sources').innerText"),/第 2 頁/);
  // DOM text can be correct while the actual browser draws tofu boxes.
  await cmd('DOM.enable');
  await cmd('CSS.enable');
  const {root:{nodeId:documentNode}}=await cmd('DOM.getDocument');
  const {nodeId:headingNode}=await cmd('DOM.querySelector',{nodeId:documentNode,selector:'main h1'});
  const {fonts}=await cmd('CSS.getPlatformFontsForNode',{nodeId:headingNode});
  assert(fonts.some(f=>f.glyphCount>0 && /Noto Sans CJK TC|Noto Sans TC|PingFang TC|Heiti TC/i.test(f.familyName+' '+f.postScriptName)),
    'Chinese rendering: expected a Traditional Chinese font rendering the heading, actual '+fonts.map(f=>f.familyName).join(', '));
  writes.chineseFonts=fonts.map(f=>({family:f.familyName,glyphs:f.glyphCount}));
  await screenshot('answer-with-source');
  writes.answer={status:found.answer,source:'PDF-200.pdf',page:2};
  const none=await query('NOT-IN-SOURCE-8874');
  assert.equal(none.answer,'查無可引用資料');
  assert.equal(none.count,0);
  await screenshot('no-supported-answer');
  writes.noAnswer={status:none.answer,sources:0};
  // User-reported grouped amount result must not render in the 29px step-number column.
  for (const width of [1365,390]) {
    await cmd('Emulation.setDeviceMetricsOverride',{width,height:850,deviceScaleFactor:1,mobile:width<600});
    const amountURL=base+'/agent?source=demo&model=bm25&q='+encodeURIComponent('加總 金額');
    await cmd('Page.navigate',{url:amountURL});
    await until(()=>run("document.readyState==='complete' && !!document.querySelector('.agent-layout .plain-step p')"),'grouped amount result');
    const dims=await run(`(() => {
      const step=document.querySelector('.agent-layout .plain-step');
      const text=step.querySelector('p');
      return {width:step.getBoundingClientRect().width,textWidth:text.getBoundingClientRect().width,result:text.textContent};
    })()`);
    assert(dims.result.includes('1550') && dims.result.includes('TWD'),'query must show the expected result');
    assert(dims.textWidth>=dims.width*.65 && dims.textWidth>=175,`Agent answer too narrow at ${width}px: ${dims.textWidth}px out of ${dims.width}px`);
  }
  writes.agentAmountLayout='Grouped monetary answer uses the result pane at 1365 and 390px';
  const mobile = [];
  const inventory = [];
  const mobileRoutes = ['/workspace','/knowledge?source=local&mode=bm25','/analysis','/agent','/','/extract','/models','/integration','/guide'];
  for (const width of [320,390,430]) {
    await cmd('Emulation.setDeviceMetricsOverride',{width,height:850,deviceScaleFactor:1,mobile:true});
    await cmd('Emulation.setTouchEmulationEnabled',{enabled:true});
    for (const route of mobileRoutes) {
      const expected = new URL(route,base);
      await cmd('Page.navigate',{url:expected.href});
      await until(()=>run(`document.readyState==='complete' && location.href===${JSON.stringify(expected.href)} && !!document.querySelector('main h1')`),route);
      const state=await run(`(() => {
        const root=document.documentElement;
        const nav=[...document.querySelectorAll('.side > a.nav-link, .side .nav-advanced > summary')];
        return {viewport:root.clientWidth, width:root.scrollWidth,
          forms:[...document.querySelectorAll('main form,main input:not([type=hidden]),main select,main button')].filter(el=>el.getClientRects().length).map(el=>{
            const box=el.getBoundingClientRect();return {name:el.tagName+'#'+el.id,left:box.left,right:box.right};
          }).filter(el=>el.left < -1 || el.right>root.clientWidth+1),
          nav:nav.map(el=>[Math.round(el.getBoundingClientRect().height),el.getBoundingClientRect().right]),
          overflowing:[...document.querySelectorAll('main *')].filter(el=>el.getBoundingClientRect().right>root.clientWidth+1 && !el.closest('table,pre')).slice(0,8).map(el=>el.tagName+'.'+el.className)};
      })()`);
      mobile.push({route, requested:width, ...state});
      if(width===390) {
        inventory.push({route,controls:await run(`[...document.querySelectorAll('main input:not([type=hidden]),main select,main button,main textarea:not([hidden]),main summary,main a[href]')].map(e=>({
          tag:e.tagName,id:e.id,name:e.name||'',kind:e.type||'',label:(e.labels?.[0]?.textContent||e.textContent||e.getAttribute('aria-label')||'').trim().replace(/\\s+/g,' ').slice(0,120),
          enabled:!e.matches(':disabled'), visible:e.getClientRects().length>0
        }))`)});
        if(!cloudFixture&&!modelFixture) await screenshot('route-390-'+(expected.pathname.slice(1)||'manufacturing'));
      }
    }
  }
  writes.mobile=mobile;
  writes.initialControlInventory=inventory;
  assert.deepEqual(mobile.filter(r=>r.viewport!==r.width || r.viewport!==r.requested || r.forms.length || r.nav.some(([height,right])=>height<44 || right>r.viewport+1))
    .map(({route,viewport,width,overflowing,forms,nav})=>({route,viewport,width,overflowing,forms,nav})), [], 'Mobile layout must fit and primary navigation needs 44px touch targets');
  // Use actual emulated touch events, not programmatic clicks, for mobile controls.
  await cmd('Page.enable');
  await cmd('Emulation.setDeviceMetricsOverride',{width:320,height:850,deviceScaleFactor:1,mobile:true});
  await cmd('Page.navigate',{url:base+'/knowledge?source=local&mode=bm25'});
  await until(()=>run("document.readyState==='complete' && !!document.querySelector('[data-delete-doc]')"),'mobile library contains PDF');
  async function tap(selector) {
    const pos=await run(`(() => {const el=document.querySelector(${JSON.stringify(selector)}); if(!el) return null;
      el.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
      const r=el.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2,width:r.width,height:r.height,viewport:document.documentElement.clientWidth};})()`);
    assert(pos && pos.width>0 && pos.height>=44, 'Expected visible 44px touch target: '+selector);
    assert(pos.x>0 && pos.x<pos.viewport && pos.y>0 && pos.y<850,'Touch target is on screen: '+selector+' '+JSON.stringify(pos));
    await cmd('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:pos.x,y:pos.y}]});
    await cmd('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  }
  await tap('.upload-management > summary');
  const file=(await cmd('Runtime.evaluate',{expression:"document.querySelector('#doc-files')"})).result.objectId;
  await cmd('DOM.setFileInputFiles',{objectId:file,files:[join(root,'demo/docs/DEVICE-DEMO.md'),join(root,'demo/docs/HANDOFF-DAY.md')]});
  await tap('#local-upload button');
  await until(()=>run("document.querySelector('.library-list')?.textContent.includes('HANDOFF-DAY.md') && document.querySelector('.library-list')?.textContent.includes('DEVICE-DEMO.md')"),'mobile multi-file upload');
  async function confirmTap(selector,accept,pattern) {
    const count=dialogs.length;
    const touched=tap(selector);
    const dialog=await until(()=>dialogs[count],'mobile confirmation');
    assert.match(dialog.message,pattern);
    await cmd('Page.handleJavaScriptDialog',{accept});
    await touched;
  }
  await tap('.upload-management > summary');
  await confirmTap('[data-delete-doc="DEVICE-DEMO.md"]',true,/確定移除/);
  await until(()=>run("!document.querySelector('[data-delete-doc=\"DEVICE-DEMO.md\"]') && !!document.querySelector('[data-delete-doc=\"HANDOFF-DAY.md\"]')"),'mobile individual removal');
  await tap('.upload-management > summary');
  await confirmTap('[data-delete-doc=""]',false,/確定清除全部/);
  assert(await run("!!document.querySelector('[data-delete-doc=\"HANDOFF-DAY.md\"]')"),'cancel preserves uploaded docs');
  await confirmTap('[data-delete-doc=""]',true,/確定清除全部/);
  await until(()=>run("document.querySelector('.library-board')?.innerText.includes('沒有上傳的文件')"),'mobile confirmed reset');
  writes.mobileUpload='320px: multi-file upload, individual removal, cancel and confirm reset passed';
  if(!process.env.VERIFY_BASE_URL && !cloudFixture && !modelFixture) {
    await cmd('Page.navigate',{url:base+'/agent?source=demo&q=PDF-200+ALARM-931'});
    await until(()=>run("document.readyState==='complete' && !!document.querySelector('[data-chat-switch]')"),'offline model controls');
    const modelUI=await run(`(() => {
      const form=document.querySelector('[data-chat-switch]');
      return {disabled:form.querySelector('[value="local:qwen"]').disabled,
        submit:form.querySelector('button').disabled,noModel:form.querySelector('[data-generated-chat]').textContent,
        actual:form.querySelector('[data-used-chat]').textContent,
        retrieval:document.querySelector('.plain-step')?.textContent.includes('查詢結果（非模型生成）')};})()`);
    assert.deepEqual(modelUI,{disabled:true,submit:true,noModel:'沒有可用模型，無法生成回答',
      actual:'本次實際使用：尚未生成',retrieval:true});
    writes.offlineModel='Agent disables unavailable chat and separately presents non-generated retrieval';
  }
  if (modelFixture) {
    await cmd('Page.navigate',{url:base+'/models'});
    await until(()=>run("document.readyState==='complete' && !!document.querySelector('#chat-question')"),'local model page');
    await until(()=>run("document.querySelector('[value=\"ollama:FixtureOrg/gemma-fixture:v1\"]') && !document.querySelector('[data-refresh-catalog]').disabled"),'catalog initial probe completes');
    assert.equal(await run("[...document.querySelectorAll('main form input')].filter(input=>input.maxLength===350).length"),1,'Only one local chat input is allowed');
    assert.equal(await run("document.querySelector('#chat-question').disabled"),false,'Draft can be typed before choosing a model');
    assert.equal(await run("document.querySelector('[data-chat-switch] button').disabled"),true,'Submit is disabled until choosing an available model');
    await tap('#chat-question');
    await cmd('Input.insertText',{text:'僅在本機回答'});
    assert.equal(await run("document.querySelector('#chat-question').value"),'僅在本機回答');
    await run("const picker=document.querySelector('#chat-switch'); picker.value='local:qwen'; picker.dispatchEvent(new Event('change',{bubbles:true}));");
    assert.equal(await run("document.querySelector('#chat-question').value"),'僅在本機回答','Choice preserves draft');
    await tap('[data-chat-switch] button');
    await until(()=>run("document.querySelector('[data-generated-chat]').textContent==='收到：僅在本機回答'"),'local model submits existing draft');
    assert.match(await run("document.querySelector('[data-used-chat]').textContent"),/Qwen/);
    writes.modelTrial='Editable without selection; submit blocked until selection; exact reply and actual model verified.';
    assert(await run(`[...document.querySelectorAll('#chat-switch option')].some(o=>o.value==='ollama:cold-fixture:v1'&&o.disabled&&o.textContent.includes('未載入'))`));
    await run("document.querySelector('[data-activate-models] button').click()");
    await until(()=>run(`document.querySelector('[value="ollama:cold-fixture:v1"]')?.disabled===false`),'manual cold model activates and is now selectable');
    await until(()=>run(`document.querySelector('[value="lmstudio:studio-fixture:Q4"]')?.disabled===false && document.querySelector('[data-local-catalog]').textContent.includes("zz-fixture-21:v1")`),'both providers and the later disk-only inventory entry are visible');
    await run(`{const p=document.querySelector('#chat-switch');p.value='lmstudio:studio-fixture:Q4';p.dispatchEvent(new Event('change',{bubbles:true}));}`);
    await tap('[data-chat-switch] button');
    await until(()=>run(`document.querySelector('[data-generated-chat]').textContent==='studio-fixture:Q4：僅在本機回答' && document.querySelector('[data-used-chat]').textContent.includes('studio-fixture:Q4（LM Studio）')`),'dispatch only to exact selected LM Studio instance');
    const localLoadCalls = () => run("fetch('/__fixture/models/lm-load-calls').then(r=>r.json())");
    const lmButton = label => run(`[...document.querySelectorAll('[data-activate-models] button')].find(b=>b.textContent==='載入並測試 '+${JSON.stringify(label)}).click()`);
    assert.deepEqual(await localLoadCalls(), [], 'Browsing and other model operations never load an LM Studio model');
    assert(await run(`document.querySelector('[value="lmstudio:studio-cold:Q4"]')?.disabled===true`));
    await lmButton('studio-load-failed:Q4');
    await until(()=>run(`document.querySelector('[data-local-catalog]').textContent.includes('沒有啟用') && document.querySelector('[value="lmstudio:studio-load-failed:Q4"]')?.disabled`),'failed native load stays disabled');
    await lmButton('studio-cold:Q4');
    await until(()=>run(`document.querySelector('[value="lmstudio:studio-cold-instance:Q4"]')?.disabled===false && !document.querySelector('[value="lmstudio:studio-cold:Q4"]')`),'JIT-off LM Studio explicitly loads the selected model and lists its instance');
    assert.deepEqual(await localLoadCalls(), ['studio-load-failed:Q4','studio-cold:Q4']);
    await run(`{const p=document.querySelector('#chat-switch');p.value='lmstudio:studio-cold-instance:Q4';p.dispatchEvent(new Event('change',{bubbles:true}));}`);
    await tap('[data-chat-switch] button');
    await until(()=>run(`document.querySelector('[data-generated-chat]').textContent==='studio-cold-instance:Q4：僅在本機回答' && document.querySelector('[data-used-chat]').textContent.includes('studio-cold-instance:Q4（LM Studio）')`),'chat only with the newly verified loaded instance');
    assert.deepEqual(await run("fetch('/__fixture/models/lm-cold-timeouts').then(r=>r.json())"), [40,25],
      'Slow exact instance uses its completed activation proof, without an immediate short catalog probe');
    writes.lmStudioColdActivation='No implicit loads; JIT off, failed load stays disabled, four-second activation and chat with the exact loaded instance';
    await cmd('Page.navigate',{url:base+'/agent'});
    await until(()=>run(`document.readyState==='complete' && document.querySelector('[value="ollama:FixtureOrg/gemma-fixture:v1"]')?.disabled===false && !document.querySelector('[data-refresh-catalog]').disabled`),'Agent shares runtime catalog');
    await run(`{const p=document.querySelector('#chat-switch');p.value='';p.dispatchEvent(new Event('change',{bubbles:true}));}`);
    await tap('#chat-question');
    await cmd('Input.insertText',{text:'已選的模型才回答'});
    await run(`{const p=document.querySelector('#chat-switch');p.value='ollama:FixtureOrg/gemma-fixture:v1';p.dispatchEvent(new Event('change',{bubbles:true}));}`);
    await tap('[data-chat-switch] button');
    await until(()=>run(`document.querySelector('[data-generated-chat]').textContent==='FixtureOrg/gemma-fixture:v1：已選的模型才回答' && document.querySelector('[data-used-chat]').textContent.includes('FixtureOrg/gemma-fixture:v1（Ollama）')`),'dispatch only to exact selected Ollama model');
    assert(await run("fetch('/__fixture/models/drop',{method:'POST'}).then(r=>r.ok)"));
    await tap('[data-chat-switch] button');
    await until(()=>run(`document.querySelector('[data-generated-chat]').textContent.includes('目前不可用') && document.querySelector('[data-used-chat]').textContent==='本次實際使用：尚未生成'`),'disappearing provider cannot silently switch');
    await tap('[data-refresh-catalog]');
    await until(()=>run(`document.querySelector('[value="ollama:FixtureOrg/gemma-fixture:v1"]')?.disabled && document.querySelector('[value="ollama:second-fixture:v1"]')?.disabled===false && !document.querySelector('[data-refresh-catalog]').disabled`),'refresh keeps other models but disables gone selection');
    assert(await run(`document.querySelector('#chat-question').value==='已選的模型才回答' && document.querySelector('[data-chat-switch] button').disabled`));
    writes.discoveredModels='original Models and Agent share catalog; both providers listed with 25 Ollama manifests, unloaded disabled, explicit activation, exact replies, disappearance without fallback, refresh preserves draft';

  } else {
    await cmd('Page.navigate',{url:base+'/analysis'});
    await until(()=>run("document.readyState==='complete' && location.pathname==='/analysis'"),'calc setup');
    assert(await run(`fetch('/analysis/file',{method:'POST',headers:{'X-Demo-Local':'1','X-Demo-Filename':'compact.csv'},body:${JSON.stringify('類別,營收,成本,幣別\n甲,100,60,TWD\n乙,100,20,USD\n')}}).then(x=>x.ok)`));
    await cmd('Page.navigate',{url:base+'/agent/calc?q='+encodeURIComponent('計算毛利率')});
    await until(()=>run("document.readyState==='complete' && !!document.querySelector('#planned-formula')"),'calc controls');
    await tap('form[action="/agent/calc#planned-output"] button');
    await until(()=>run("document.readyState==='complete' && !!document.querySelector('#planned-output table tbody tr')"),'calc output');
    const row=await run(`(()=>{const t=document.querySelector('#planned-output table tbody tr');const c=t.children; const lines=e=>{const r=document.createRange();r.selectNodeContents(e.querySelector('.calculation-value')||e);return r.getClientRects().length};return {unit:c[1].textContent,value:c[3].textContent,unitLines:lines(c[1]),valueLines:lines(c[3])}})()`);
    assert.match(row.unit,/TWD/); assert.match(row.value,/40.00%/);
    assert.equal(row.unitLines,1,'320px calculation currency should remain one line');
    assert.equal(row.valueLines,1,'320px calculation percentage should remain one line');
    await screenshot('mobile-calculation');
    writes.mobileCalculation=row;
    if(!cloudFixture) {
      const data=await download('#planned-output a[href*="download=true"]:not([href*="format=html"])',/\.json$/);
      const html=await download('#planned-output a[href*="format=html"]',/\.html$/);
      assert.match(JSON.stringify(JSON.parse(data.content)),/TWD/);
      assert.match(html.content,/40\.00%/);
      writes.calculationDownloads={json:data.file,html:html.file,expected:'TWD and 40.00%'};
    }

  }
  if (!cloudFixture && !modelFixture) {
    await cmd('Emulation.setDeviceMetricsOverride',{width:390,height:850,deviceScaleFactor:1,mobile:true});
    await cmd('Page.navigate',{url:base+'/'});
    await until(()=>run("document.readyState==='complete' && !!document.querySelector('.mfg-search #line')"),'manufacturing controls');
    await tap('.mfg-search #line');
    await cmd('Input.insertText',{text:'L1'});
    await run("document.querySelector('.mfg-search #sample').value='csv'");
    await tap('.mfg-search button');
    await until(()=>run("new URL(location.href).searchParams.get('line')==='L1' && document.querySelector('main').innerText.includes('3.40%')"),'manufacturing CSV result');
    await cmd('Page.navigate',{url:base+'/extract?file=pdf&source=demo'});
    await until(()=>run("document.readyState==='complete' && !!document.querySelector('#fields')"),'field selectors');
    await run("document.querySelector('#fields').value='Asset,Status,Owner'");
    await tap('#fields + button');
    await until(()=>run("new URL(location.href).searchParams.get('fields')==='Asset,Status,Owner' && [...document.querySelectorAll('#extract-work-area .cards article strong')].map(x=>x.textContent).join('|')==='PDF-200|Ready|文件未提供'"),'extract PDF fields via form');
    const extractJson=await download('#extract-work-area a[href*="download=true"]',/\.json$/);
    const extractPayload=JSON.stringify(JSON.parse(extractJson.content));
    assert.match(extractPayload,/PDF-200/);
    assert.match(extractPayload,/Ready/);
    writes.extractDownload={file:extractJson.file,expected:'PDF-200 and Ready'};
    await cmd('Page.navigate',{url:base+'/integration'});
    await until(()=>run("document.readyState==='complete' && !!document.querySelector('#api-prefs')"),'local settings');
    await run("document.querySelector('#api-chat_url').value='https://example.invalid/not-a-provider';document.querySelector('#api-chat_model').value='fixture'");
    await tap('#api-prefs button');
    await until(()=>run("document.querySelector('#config-status').textContent.includes('聊天網址請用 HTTPS')"),'unsupported settings are rejected');
    await cmd('Page.navigate',{url:base+'/workspace'});
    await until(()=>run("document.readyState==='complete' && !!document.querySelector('#workspace-upload-file')"),'workspace upload controls');
    const workspaceFile=(await cmd('Runtime.evaluate',{expression:"document.querySelector('#workspace-upload-file')"})).result.objectId;
    await cmd('DOM.setFileInputFiles',{objectId:workspaceFile,files:[join(root,'demo/docs/DEVICE-DEMO.md'),join(root,'demo/finance.csv')]});
    await until(()=>run("document.querySelector('#workspace-upload-list')?.innerText.includes('DEVICE-DEMO.md') && document.querySelector('#workspace-upload-list')?.innerText.includes('finance.csv')"),'workspace indexes both uploaded file kinds');
    await cmd('Page.navigate',{url:base+'/analysis?sample=finance'});
    await until(()=>run("document.readyState==='complete' && !!document.querySelector('.formula-form select[name=value]')"),'analysis formula controls');
    await run(`const f=document.querySelector('.formula-form');
      f.querySelector('[name=metric][value=sum]').checked=true; f.elements.value.value='金額'; f.elements.group.value='類別'; f.elements.unit.value='幣別';`);
    await tap('.formula-form button');
    await until(()=>run("new URL(location.href).searchParams.get('metric')==='sum' && document.querySelector('#universal-result').innerText.includes('1550') && document.querySelector('#universal-result').innerText.includes('TWD')"),'analysis selects value and unit, computes expected result');
    const analysisDownload=await download('#universal-result a[href*="download=true"]',/\.json$/);
    const analysisPayload=JSON.stringify(JSON.parse(analysisDownload.content));
    assert.match(analysisPayload,/1550/);
    assert.match(analysisPayload,/TWD/);
    await cmd('Page.navigate',{url:base+'/agent?source=demo&model=bm25&q='+encodeURIComponent('PDF-200 ALARM-931')});
    await until(()=>run("document.readyState==='complete' && !!document.querySelector('#agent-download-json')"),'Agent report actions');
    const agentJson=await download('#agent-download-json',/\.json$/);
    const agentHtml=await download('a[href*="/api/workspace/report.html"]',/\.html$/);
    assert.match(JSON.stringify(JSON.parse(agentJson.content)),/PDF-200/);
    assert.match(agentHtml.content,/PDF-200/);
    assert.match(agentHtml.content,/<(?:!doctype html|html)/i);
    writes.agentAndAnalysisDownloads={analysis:analysisDownload.file,agentJSON:agentJson.file,agentHTML:agentHtml.file};
    await cmd('Page.navigate',{url:base+'/integration'});
    await until(()=>run("document.readyState==='complete' && !!document.querySelector('#workspace-api-form')"),'API playground');
    await run("const f=document.querySelector('#workspace-api-form');f.elements.source.value='demo';f.elements.q.value='PDF-200 ALARM-931'");
    await tap('#workspace-api-form button');
    await until(()=>run("document.querySelector('#workspace-api-message').textContent.includes('HTTP 200') && document.querySelector('#workspace-api-result').textContent.includes('PDF-200') && !document.querySelector('#workspace-api-actions').hidden"),'API playground returns evidence');
    const apiJson=await download('#workspace-api-download',/\.json$/);
    assert.match(JSON.stringify(JSON.parse(apiJson.content)),/PDF-200/);
    await cmd('Network.enable');
    await cmd('Network.setBlockedURLs',{urls:['*/api/workspace/query?*']});
    try {
      await tap('#workspace-api-form button');
      await until(()=>run("document.querySelector('#workspace-api-message').textContent==='無法連上本機 API。' && document.querySelector('#workspace-api-actions').hidden && !document.querySelector('#workspace-api-form button').disabled"),'API disconnect clears stale actions and restores submit');
    } finally {
      await cmd('Network.setBlockedURLs',{urls:[]});
    }
    writes.apiOperation={download:apiJson.file,success:'HTTP 200 with PDF-200 evidence',disconnected:'actions hidden and submit restored'};
    await cmd('Page.navigate',{url:base+'/guide'});
    await until(()=>run("document.readyState==='complete' && !!document.querySelector('#documents a')"),'guide links');
    await run("document.querySelector('#documents a').click()");
    await until(()=>run("location.pathname==='/knowledge' && document.querySelector('#document-sources')?.innerText.includes('PDF-200.pdf')"),'guide opens a real working example');
    writes.additionalFormFlows=['manufacturing line + source → 3.40%', 'PDF fields submit → PDF-200, Ready and no invented Owner', 'unapproved model endpoint → invalid settings feedback', 'overview multi-file upload → DOC and CSV read back', 'analysis value, group and currency → 1550', 'guide example link → PDF citation'];
  }

  // A route-level real operation is not a test of every control. Separated
  // results keep hosted-only and not-exercised actions visible in the artifact.
  const matrix={
    '/workspace':!cloudFixture&&!modelFixture?'DOC and CSV batch upload → both listed':'layout only',
    '/knowledge':'PDF upload, page 2 citation, no evidence, touch deletion and cancel/clear',
    '/analysis':!cloudFixture&&!modelFixture?'sample amount dropdowns and sum → 1550 TWD':modelFixture?'layout only':'upload CSV through analysis → calculate on Agent',
    '/agent':modelFixture?'grouped total layout on desktop and mobile':'grouped total and confirmed formula → 40.00% at 320px',
    '/':!cloudFixture&&!modelFixture?'L1 and CSV selection → weighted 3.40%':'layout only',
    '/extract':!cloudFixture&&!modelFixture?'PDF field submission → PDF-200, Ready, omitted Owner':'layout only',
    '/models':modelFixture?'type, choose Qwen, submit and match exact fixture reply':'layout only; real operation runs separately with the synthetic local-model fixture',
    '/integration':!cloudFixture&&!modelFixture?'unsupported endpoint rejected without sending a secret':'layout only',
    '/guide':!cloudFixture&&!modelFixture?'click PDF example → actual citation':'layout only',
  };
  assert.deepEqual(Object.keys(matrix).sort(),mobileRoutes.map(route=>route.split('?')[0]).sort());
  writes.coverage={environment:cloudFixture?'cloud fixture':modelFixture?'isolated local model fixture':'offline',viewportWidths:[320,390,430],routes:matrix,notExhaustive:'Not every DOM control was exercised; no real model, live cloud credentials or physical phone used.'};
  writeFileSync(join(evidence,'report.json'),JSON.stringify({status:'pass',...writes},null,2)+'\n');
  console.log('DOCUMENT_BROWSER_VERIFICATION_PASS');
} catch(e) {
  if(browserLog) writeFileSync(join(evidence,'chrome-stderr.log'),browserLog);
  writeFileSync(join(evidence,'report.json'),JSON.stringify({status:'fail',...writes,error:e.message},null,2)+'\n');
  throw e;
} finally {
  sock?.close();
  browser?.kill();
  app?.kill();
  await delay(400);
  rmSync(temp,{recursive:true,force:true,maxRetries:3});
}

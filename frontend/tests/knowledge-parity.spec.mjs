import {test,expect} from '@playwright/test';
import {fileURLToPath} from 'node:url';
const pdf=fileURLToPath(new URL('../../demo/docs/PDF-200.pdf',import.meta.url));
const routes=[18778,18779];
const open=(page,port)=>page.goto(`http://127.0.0.1:${port}/knowledge?source=local&mode=bm25`);
const source=page=>page.locator('#document-sources .source-ref');
const lookup=async (page,q)=>{
  await page.getByRole('textbox',{name:'查詢',exact:true}).fill(q);
  await page.locator('#knowledge-search').getByRole('button',{name:'查詢',exact:true}).click();
  await expect(page).toHaveURL(new RegExp('q='+q.replaceAll(' ','\\+')));
};
async function upload(page){
  await page.locator('#doc-files').setInputFiles(pdf);
  await page.getByRole('button',{name:'上傳與建立索引'}).click();
  await expect(page.locator('.library-list')).toContainText('PDF-200.pdf');
}
for(const width of [1365,320,390,430]){
  test(`original vs candidate same cited page and pixels at ${width}px`,async({browser},info)=>{
    const snapshots=[];
    for(const [i,port] of routes.entries()){
      const context=await browser.newContext({viewport:{width,height:900},deviceScaleFactor:1,isMobile:width<600,hasTouch:width<600});
      try{
        const page=await context.newPage();
        await open(page,port);
        await upload(page);
        await lookup(page,'PDF-200 ALARM-931');
        await expect(source(page).first()).toContainText('PDF-200.pdf');
        await expect(source(page).first()).toContainText('第 2 頁');
        expect(await page.evaluate(()=>[document.documentElement.clientWidth,document.documentElement.scrollWidth])).toEqual([width,width]);
        await source(page).first().locator('summary').click();
        await expect(source(page).first()).toContainText('ALARM-931');
        await page.mouse.move(0,0);
        await page.evaluate(async()=>{await document.fonts.ready;document.activeElement?.blur();window.scrollTo(0,0);await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));});
        const file=await page.screenshot({path:info.outputPath(`${i?'candidate':'original'}-${width}.png`),fullPage:true,animations:'disabled'});
        snapshots.push({image:file,text:await source(page).first().innerText()});
        await lookup(page,'NOT-IN-SOURCE-8874');
        await expect(page.locator('#search-results h2')).toHaveText('查無可引用資料');
        await expect(source(page)).toHaveCount(0);
      }finally{await context.close();}
    }
    expect(snapshots[1]?.text).toEqual(snapshots[0]?.text);
    expect(snapshots[1]?.image.equals(snapshots[0]?.image)).toBe(true);
  });
}
test('candidate drop, cancel removal, then remove via unchanged original controls',async({page})=>{
  await open(page,18779);
  const zone=page.locator('#drop-zone');
  const item=await page.evaluateHandle(()=>{const data=new DataTransfer();data.items.add(new File(['DROP-LAB-17 source'], 'drop-lab.txt',{type:'text/plain'}));return data;});
  await zone.dispatchEvent('dragover',{dataTransfer:item});
  await expect(zone).toHaveClass(/drop-active/);
  await zone.dispatchEvent('drop',{dataTransfer:item});
  await expect(page.locator('.library-list')).toContainText('drop-lab.txt');
  await lookup(page,'DROP-LAB-17');
  await expect(source(page)).toHaveCount(1);
  await page.locator('.upload-management > summary').click();
  page.once('dialog',dialog=>dialog.dismiss());
  await page.locator('[data-delete-doc="drop-lab.txt"]').click();
  await expect(page.locator('.library-list')).toContainText('drop-lab.txt');
  page.once('dialog',dialog=>dialog.accept());
  await page.locator('[data-delete-doc="drop-lab.txt"]').click();
  await expect(page.locator('.library-list')).toHaveCount(0);
});
test('candidate search transport failure labels previous evidence and retry clears it',async({page})=>{
  await open(page,18779);
  await upload(page);
  await lookup(page,'PDF-200 ALARM-931');
  const url='**/knowledge?**q=NOT-IN-SOURCE-8874';
  await page.route(url,route=>route.abort());
  await page.getByRole('textbox',{name:'查詢',exact:true}).fill('NOT-IN-SOURCE-8874');
  await page.locator('#knowledge-search').getByRole('button',{name:'查詢',exact:true}).click();
  await expect(page.locator('[data-search-error]')).toContainText('仍是上次成功結果');
  await expect(source(page).first()).toContainText('PDF-200.pdf');
  await page.unroute(url);
  await lookup(page,'NOT-IN-SOURCE-8874');
  await expect(source(page)).toHaveCount(0);
});

test('original example link updates result while keeping its chosen retrieval mode',async({page})=>{
  await page.goto('http://127.0.0.1:18779/knowledge?source=demo&mode=bm25');
  const example=page.locator('[data-knowledge-example]').first();
  const target=new URL(await example.getAttribute('href'),'http://127.0.0.1:18779');
  await example.click();
  await expect(page.getByRole('textbox',{name:'查詢',exact:true})).toHaveValue(target.searchParams.get('q'));
  await expect(page).toHaveURL(url=>url.searchParams.get('q')===target.searchParams.get('q')&&url.searchParams.get('mode')==='bm25');
  await expect(source(page).first()).toBeVisible();
});

test('superseded request cannot replace current citations or busy state',async({page})=>{
  await open(page,18779);
  await upload(page);
  let begin, release;
  const began=new Promise(resolve=>{begin=resolve});
  const hold=new Promise(resolve=>{release=resolve});
  await page.route('**/knowledge?**q=NOT-IN-SOURCE-8874',async route=>{
    begin();
    await hold;
    try{await route.continue();}catch(error){if(!String(error).includes('interception')) throw error;}
  });
  await page.getByRole('textbox',{name:'查詢',exact:true}).fill('NOT-IN-SOURCE-8874');
  await page.locator('#knowledge-search').getByRole('button',{name:'查詢',exact:true}).click();
  await began;
  try{
    await expect(page.locator('#search-results')).toHaveAttribute('aria-busy','true');
    await lookup(page,'PDF-200 ALARM-931');
    await expect(source(page).first()).toContainText('第 2 頁');
  }finally{
    release();
    await page.unrouteAll({behavior:'wait'});
  }
  await expect(page.locator('#search-results')).not.toHaveAttribute('aria-busy','true');
  await expect(source(page).first()).toContainText('第 2 頁');
  await expect(page.locator('[data-search-error]')).toHaveCount(0);
});

test('invalid file and malformed index reply do not advertise a false success',async({page})=>{
  await open(page,18779);
  const file=page.locator('#doc-files');
  const submit=page.getByRole('button',{name:'上傳與建立索引'});
  await file.setInputFiles({name:'unsupported-fixture.bin',mimeType:'application/octet-stream',buffer:Buffer.from('NOT-A-DOCUMENT')});
  await submit.click();
  await expect(page.locator('#upload-status')).toContainText('不支援這個檔案類型');
  await page.route('**/knowledge/files',route=>route.fulfill({json:{name:'PDF-200.pdf',status:'indexed',chunks:'1'}}));
  await file.setInputFiles(pdf);
  await submit.click();
  await expect(page.locator('#upload-status')).toContainText('無法確認索引結果');
  await expect(page.locator('.library-list')).toHaveCount(0);
  await expect(submit).toBeEnabled();
});

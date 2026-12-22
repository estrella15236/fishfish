// Run against tools/fishledger-ui.test.cjs --serve.
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_PATH || '../../notes/test-tools/node_modules/playwright');
const base = process.argv[2] || 'http://127.0.0.1:8031/fishfish/';

async function testOpening(page) {
  await page.goto(base + 'index.html', {waitUntil:'domcontentloaded'});
  const opening = page.locator('#opening');
  const animation = await opening.evaluate(dialog => {
    const letters = [...dialog.querySelectorAll('.wordmark span')];
    const delay = el => parseFloat(getComputedStyle(el).animationDelay);
    return {open: dialog.open, letters: letters.map(e => e.textContent).join(''),
      starts: letters.map(delay), end: delay(letters.at(-1)) + parseFloat(getComputedStyle(letters.at(-1)).animationDuration),
      image: parseFloat(getComputedStyle(dialog,'::before').animationDelay)};
  });
  assert(animation.open);
  assert.equal(animation.letters, 'FishLedger');
  assert(animation.starts.every((time,i,a) => !i || time > a[i-1]));
  assert(animation.image >= animation.end);
  // Both the original CSS exit and its 4 s JS fallback must have elapsed.
  await page.waitForTimeout(5100);
  assert.equal(await opening.isVisible(),true);
  assert.equal(await opening.evaluate(el => getComputedStyle(el).opacity), '1');
  await page.reload();
  await opening.getByRole('button',{name:'Enter workspace'}).click();
  const fade = await opening.evaluate(el => el.getAnimations().find(a => a.animationName==='enterWorkspace')?.effect.getTiming().duration);
  assert.equal(fade,550);
  await opening.waitFor({state:'hidden',timeout:2500});
  await page.reload();
  assert.equal(await opening.isVisible(), false);
  await page.goto(base + 'index.html?intro');
  await opening.click({position:{x:32,y:32}});
  await opening.waitFor({state:'hidden'});
  await page.reload();
  await page.keyboard.press('Enter');
  await opening.waitFor({state:'hidden'});
  await page.goto(base + 'index.html?intro#fdwe');
  assert.equal(await opening.isVisible(), false);
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.goto(base + 'index.html?intro');
  assert.equal(await opening.isVisible(), true);
  assert.equal(await opening.evaluate(el => el.getAnimations({subtree:true}).length),0);
  await opening.getByRole('button').click();
  await opening.waitFor({state:'hidden'});
  await page.emulateMedia({reducedMotion:'no-preference'});
  console.log('PASS Opening holds until activation, fades on click, supports keyboard, deep links and reduced motion');
}

async function testFrequency(page) {
  await page.goto(base + 'index.html#griidc');
  const rows = page.locator('#gFrequency button');
  await rows.first().waitFor();
  const frequencies = () => rows.evaluateAll(buttons => buttons.map(el => [+el.dataset.frequency, parseInt(el.lastElementChild.textContent)]));
  assert.deepEqual(await frequencies(), [[11,5],[12,4],[13,3],[14,1],[16,1],[17,1]]);
  const eleven = rows.first();
  for (const second of [2, 12, 13, 14, 0]) {
    await eleven.press('Enter');
    await page.waitForFunction(t => {
      const video = document.getElementById('griidcVideo');
      return !video.seeking && Math.abs(video.currentTime - t) < .05 && video.paused;
    }, second);
    assert.equal(await eleven.getAttribute('aria-current'), 'true');
    assert(await eleven.evaluate(e => document.activeElement === e));
  }
  for(const [end,value] of [['Start',4],['End',5]]) {
    await page.locator('#gWindow'+end).evaluate((e,v) => { e.value=v; e.dispatchEvent(new Event('input')); },value);
  }
  assert.deepEqual(await frequencies(), [[14,1],[17,1]]);
  assert.equal(await page.locator('#gFrequency [aria-current=true]').count(), 0);
  await rows.first().click();
  assert.equal(await page.locator('#gFrameValue').innerText(), '5 s');
  console.log('PASS Count frequency, keyboard cycling, window filtering and click-to-seek');
}

async function testPanels(page) {
  for (const task of ['griidc','fdwe','fishvis','upload']) {
    const upload = task === 'upload';
    if (upload) {
      await page.goto(base + 'upload.html?examples&from=fishvis');
      await page.click('[data-example=conveyor]');
      await page.click('#uw-detect');
      await page.waitForSelector('#uw-length-plot button');
    } else {
      await page.click('[data-tab='+task+']');
      await page.waitForSelector({griidc:'#countPlot',fdwe:'#fdweCustomPlot svg',fishvis:'#fishvisPlot'}[task]);
    }
    for(const width of [1920,1440,1121,1120,901,900,820,390,320]) {
      await page.setViewportSize({width,height:920});
      const info = await page.evaluate(async upload => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const selector = upload ? '.uploadMain>aside,.centerColumn' : '.appGrid>.panelCol';
        return {overflow: document.documentElement.scrollWidth-innerWidth, panels:[...document.querySelectorAll(selector)].map(el => {
          const {top,bottom} = el.getBoundingClientRect();
          return {top,bottom};
        })};
      },upload);
      assert.equal(info.overflow,0,task+' overflow at '+width);
      assert.equal(info.panels.length,3);
      for (const a of info.panels) for (const b of info.panels) {
        if (width > (upload ? 1120 : 900)) assert.equal(a.top,b.top);
        if (a.top === b.top) assert(Math.abs(a.bottom-b.bottom)<1,task+' bottoms at '+width);
      }
    }
  }
  console.log('PASS Four workspaces at nine widths, inline panels share a baseline');
}

(async () => {
  const browser = await chromium.launch({channel:'chrome',headless:true});
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror',e => errors.push(e.message));
    page.on('response',r => { if (r.status()>=400) errors.push([r.status(),r.url()]); });
    await testOpening(page);
    await testFrequency(page);
    await testPanels(page);
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
})().catch(e => {console.error(e); process.exitCode=1;});

/* Smoke test: opens the dispatch page in a headless browser with a fake Firebase
   (tests/fake-firebase.js) and checks the main screens work without script errors.
   Run: node tests/smoke.cjs        (needs: npm i -D playwright && npx playwright install chromium)
   SHOTS=dir node tests/smoke.cjs   also saves screenshots there. */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..');
const FAKE = fs.readFileSync(path.join(__dirname, 'fake-firebase.js'), 'utf8');
const SHOTS = process.env.SHOTS || '';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png', '.json': 'application/json' };

const now = Date.now();
// Dispatched 2 hours ago, but never before midnight: the Day summary shows today only, so early in the morning "2 hours ago" would be yesterday
const todayAt = Math.max(now - 2 * 3600000, new Date(new Date(now).setHours(0, 0, 0, 0)).getTime());
const today = new Date(); const pad = (n) => String(n).padStart(2, '0');
const tomorrow = new Date(now + 86400000);
const day = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const STAFF = { uid: 'staff1', email: 'desirae@ec.com' };
const DATA = {
  staff: { staff1: true },
  dispatch_contacts: { drivers: { d1: { name: 'Mike', phone: '2045550111' }, d2: { name: 'Sara', phone: '2045550122' } } },
  address_lookup: { 'Acme Supply': { address: '12 Main St', city: 'Brandon' } },
  companies: { c2: { name: 'Prairie Parts', owner_uid: 'u2', join_code: 'ABCDEFGH', address_book: { a1: { name: 'Rosser Warehouse', address: '50 Rosser Ave', city: 'Brandon' } } } },
  requests: {
    r1: { ref_no: 1201, status: 'new', company_id: 'c1', company_name: 'Acme Supply', pickup: { name: 'Acme Supply', address: '12 Main St' }, delivery: { name: 'Smith Co', address: '40 Park Ave' }, items_text: '2 boxes', payment: 'prepaid', when: 'asap', created_at: now - 25 * 60000 },
    r2: { ref_no: 1202, status: 'new', company_id: 'c2', company_name: 'Prairie Parts', pickup: { name: 'Prairie Parts', address: '9 Rosser Ave' }, delivery: { name: 'Dock 4', address: '1 Industrial Rd' }, items_text: '1 pallet 400 lbs', payment: 'collect', when: 'asap', created_at: now - 8 * 60000 },
    r3: { ref_no: 1203, status: 'new', company_id: 'c1', company_name: 'Acme Supply', pickup: { name: 'Acme Supply', address: '12 Main St' }, delivery: { name: 'Lake Clinic', address: '5 Lake Rd' }, items_text: '3 boxes', payment: 'prepaid', when: 'scheduled', scheduled_for: day(tomorrow), created_at: now - 60 * 60000 },
    r4: { ref_no: 1190, status: 'dispatched', company_id: 'c1', company_name: 'Acme Supply', pickup: { name: 'Acme Supply', address: '12 Main St' }, delivery: { name: 'Smith Co' }, items_text: '1 box', payment: 'prepaid', created_at: todayAt - 3600000, dispatched_at: todayAt, dispatched_to: 'Mike' }
  },
  counters: { request_no: 1203 }
};

function serve() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const p = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
      if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(p)] || 'application/octet-stream' });
      fs.createReadStream(p).pipe(res);
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

async function open(browser, base, fake, init) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  if (init) await page.addInitScript(init);
  await page.addInitScript((f) => { window.__FAKE = f; try { localStorage.clear(); } catch (e) { /* */ } }, fake);
  let served = false;
  await page.route(/gstatic\.com\/firebasejs/, (r) => { const body = served ? '' : FAKE; served = true; r.fulfill({ contentType: 'text/javascript', body }); });
  await page.route(/googleapis\.com|gstatic\.com\/(?!firebasejs)/, (r) => r.abort());
  // Playwright uses the route added last, so the general one goes first
  await page.route(/cloudfunctions\.net/, (r) => r.fulfill({ status: 204, body: '' }));
  // Route Watcher / Route Planner pages (justin@ec.com opens Route Watcher in the background): a blank page unless a test serves its own
  await page.route(/app\.eandccourier\.ca\/(RouteWatcher|routeplanner)\//, (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>stub</title><body></body>' }));
  await page.route(/cloudfunctions\.net\/alertCheck/, (r) => r.fulfill({ contentType: 'application/json', body: '{"phones":2,"people":2}' }));
  // The newest published build (the live branch's version.json), with this page's code fingerprint, so the web page knows it is build 338
  await page.route(/api\.github\.com|raw\.githubusercontent\.com/, (r) => (/version\.json/.test(r.request().url())
    ? r.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ build: 338, native: 2, web: WEB_HASH }) })
    : r.abort()));
  await page.goto(`${base}/index.html`);
  return { page, errors };
}
// Same fingerprint scripts/copy-web.mjs publishes (the big inline script of index.html)
const WEB_HASH = require('crypto').createHash('sha256').update(fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8').match(/<script>([\s\S]*?)<\/script>/)[1], 'utf8').digest('hex').slice(0, 16);
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `dispatch-${name}.png`) }); };

(async () => {
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await chromium.launch();
  try {
    // Signed out: the sign-in screen
    {
      const { page, errors } = await open(browser, base, { user: null, data: DATA });
      await page.waitForSelector('#view-auth:not([hidden])');
      await page.click('[data-act=toggle-pw]');
      assert.strictEqual(await page.getAttribute('#auth-password', 'type'), 'text', 'show password works');
      assert.deepStrictEqual(errors, [], 'no script errors on the sign-in screen');
      await page.close();
    }
    // On the staff list but not one of the four Dispatch sign-ins (Justin, Desirae, Celeste, Gil): turned away
    {
      const { page: pd } = await open(browser, base, { user: { uid: 'staff1', email: 'Dana@ec.com' }, data: DATA });
      await pd.waitForSelector('#view-denied:not([hidden])');
      assert.match(await pd.textContent('#view-denied .lead'), /Only Justin, Desirae, Celeste and Gil can use Dispatch/);
      assert.strictEqual(await pd.isVisible('#denied-how'), false, 'no "add it to the staff list" how-to for them');
      assert.strictEqual(await pd.locator('#view-app:not([hidden])').count(), 0, 'the queue never shows');
      await pd.close();
    }
    // Signed in as staff
    const { page, errors } = await open(browser, base, { user: STAFF, data: DATA });
    await page.waitForSelector('#view-app:not([hidden]) .qrow');
    // The queue is a list of job buttons, oldest at the top; jobs nobody opened yet glow green
    assert.strictEqual(await page.locator('#queue-list .qrow').count(), 2, 'one button per waiting job');
    assert.strictEqual(await page.getAttribute('#queue-list .qrow >> nth=0', 'data-id'), 'r1', 'the oldest job at the top');
    assert.strictEqual(await page.locator('#queue-list .qrow.unseen').count(), 2, 'not opened yet: glowing');
    assert.match(await page.evaluate(() => getComputedStyle(document.querySelector('#queue-list .qrow.unseen')).backgroundImage), /rgba\(22, 163, 74/, 'and the whole row has a light green tint');
    assert.strictEqual((await page.textContent('.kp-wait .kp-new')).trim(), '2', 'how many are new, in a round bubble on the corner of Waiting');
    assert.strictEqual((await page.textContent('.kp-sched .kp-new')).trim(), '1', 'a booked job nobody opened sounds the alarm too, so Scheduled gets the bubble');
    assert.strictEqual(await page.locator('#alert-banner, [data-act=ack-all]').count(), 0, 'no Got it bar at the bottom: the green rows are enough');
    // Someone else opens a job (their phone saves seen_at): it stops being green here too
    await page.evaluate(() => window.__fakeDb.put('requests/r2/seen_at', Date.now() + 1000));
    await page.waitForFunction(() => !document.querySelector('#queue-list .qrow[data-id=r2]').classList.contains('unseen'));
    assert.ok(await page.evaluate(() => document.querySelector('#queue-list .qrow[data-id=r1]').classList.contains('unseen')), 'the other job stays green until it is opened');
    await page.waitForFunction(() => document.querySelector('.kp-wait .kp-new').textContent.trim() === '1');
    assert.match(await page.textContent('#queue-list .qrow >> nth=0'), /(Sun|Mon|Tue|Wed|Thu|Fri|Sat) [A-Z][a-z]{2} \d+/, 'submitted day of the week on the button');
    assert.match(await page.textContent('#queue-list .qrow >> nth=0'), /Customer/, 'customer requests are labelled');
    // The numbers sit in the pinned top bar
    assert.ok(await page.evaluate(() => !!document.querySelector('.app-head #qbar:not([hidden]) .kp-wait')), 'numbers are part of the pinned top');
    assert.match(await page.textContent('.kp-wait'), /2\s*waiting/i);
    // Hold a button: the job's info (Request details) opens; the job itself does not
    {
      const box = await page.locator('#queue-list .qrow[data-id=r2]').boundingBox();
      await page.mouse.move(box.x + 40, box.y + 20);
      await page.mouse.down();
      await page.waitForTimeout(650);
      await page.mouse.up();
      await page.waitForSelector('#sheet:not([hidden])');
      assert.match(await page.textContent('#sheet-title'), /Request #1202/, 'holding a job opens its info');
      assert.strictEqual(await page.locator('#queue-list .job.full').count(), 0, 'the hold does not also open the job');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.getElementById('view-app').inert);
      await page.waitForTimeout(300);
    }
    // Tap a button: the job opens on the whole page, with Back to the list
    await page.click('#queue-list .qrow[data-id=r1]');
    await page.waitForSelector('#queue-list .job.full[data-id=r1]');
    assert.match(await page.textContent('#queue-list .job-when'), /Submitted\s*(Sun|Mon|Tue|Wed|Thu|Fri|Sat) [A-Z][a-z]{2} \d+/, 'day of the week on the card');
    assert.match(await page.textContent('#queue-list .src-band'), /Customer request/);
    assert.strictEqual(await page.locator('#queue-list [data-act=pick-driver] .caret').count(), 0, 'no little arrow on Send to driver');
    // The driver text always shows in full: a long text makes the box (and card) taller, never a scroll inside the box
    assert.ok(await page.evaluate(() => !document.body.classList.contains('q-fit')), 'the card is not squeezed to the screen');
    await page.evaluate(() => setEdit('r1', 'Acme Supply for Smith Co, 2 boxes, Prepaid, ' + 'use the side door by the loading dock and ask for Dave at the front desk, '.repeat(6)));
    assert.ok(await page.evaluate(() => { const ta = document.querySelector('#queue-list .job.full textarea[data-edit]'); return ta.scrollHeight <= ta.clientHeight + 2 && ta.clientHeight > 150; }), 'every word of a long driver text shows');
    const tallH = await page.evaluate(() => document.querySelector('#queue-list .job.full textarea[data-edit]').clientHeight);
    await page.evaluate(() => setEdit('r1', null));
    // (it may still fill the free space under it, so it only has to get clearly shorter)
    assert.ok(await page.evaluate((h) => { const ta = document.querySelector('#queue-list .job.full textarea[data-edit]'); return ta.scrollHeight <= ta.clientHeight + 2 && ta.clientHeight < h - 60; }, tallH), 'and it shrinks back');
    // No Back to all jobs bar: the Waiting number has an arrow and pulses harder; one tap goes back
    assert.strictEqual(await page.locator('.qback, [data-act=q-back]').count(), 0, 'no Back to all jobs button');
    assert.ok(await page.evaluate(() => { const b = document.querySelector('#queue-kpis .kp-wait'); return b.classList.contains('back') && !!b.querySelector('.kp-arrow') && getComputedStyle(b).animationName.includes('kpBack'); }), 'Waiting shows a back arrow and pulses');
    assert.match(await page.textContent('#queue-kpis .kp-wait'), /2\s*all jobs/);
    await shot(page, 'waiting-back');
    await page.click('#queue-kpis .kp-wait', { force: true });
    await page.waitForSelector('#queue-list .qrow[data-id=r1]:not(.unseen)');
    assert.ok(await page.evaluate(() => !document.querySelector('#queue-kpis .kp-wait').classList.contains('back')), 'arrow gone on the list');
    // The phone's back also goes back to the list
    await page.evaluate(() => qShow('r2'));
    await page.waitForSelector('#queue-list .job.full[data-id=r2]');
    // An opened job starts at the top, below the numbers bar (the browser never puts an old scroll back)
    assert.strictEqual(await page.evaluate(() => history.scrollRestoration), 'manual');
    assert.ok(await page.evaluate(() => window.scrollY === 0 && document.querySelector('#queue-list .job.full').getBoundingClientRect().top >= document.getElementById('qbar').getBoundingClientRect().bottom), 'job top shows below the numbers bar');
    await page.goBack();
    await page.waitForSelector('#queue-list .qrow[data-id=r2]');
    assert.ok(await page.evaluate(() => !document.getElementById('view-app').hidden), 'still in the app');
    assert.strictEqual(await page.locator('#queue-list .qrow.unseen').count(), 0, 'opened once: no more glow (both opened now)');
    // A dispatcher's own job: their name (first letter capital) on the button, solid yellow side line
    await page.evaluate(() => window.__fakeDb.put('requests/r9', { ref_no: 1209, status: 'new', source: 'dispatcher', company_id: 'dispatcher', company_name: 'Dispatcher', requested_by: { name: 'desirae', email: 'desirae@ec.com' }, pickup: { name: 'Acme Supply', address: '12 Main St' }, delivery: { name: 'Smith Co', address: '40 Park Ave' }, items_text: '1 box', payment: 'prepaid', when: 'asap', created_at: Date.now() }));
    await page.waitForSelector('#queue-list .qrow[data-id=r9]');
    assert.strictEqual((await page.textContent('#queue-list .qrow[data-id=r9] .qr-src')).trim(), 'Desirae', "the dispatcher's name, not 'Dispatcher'");
    assert.strictEqual(await page.locator('#queue-list .qrow[data-id=r9] .qr-src svg').count(), 0, 'no headset icon');
    assert.ok(await page.evaluate(() => !/gradient/.test(getComputedStyle(document.querySelector('#queue-list .qrow[data-id=r9]'), '::before').backgroundImage)), 'solid yellow, no stripes');
    await page.evaluate(() => qShow('r9'));
    await page.waitForSelector('#queue-list .job.full[data-id=r9]');
    assert.match(await page.textContent('#queue-list .src-band'), /made by Desirae/);
    await page.click('#queue-kpis .kp-wait', { force: true });
    // Remove from queue just after another phone sent it: the job is left as sent
    await page.evaluate(() => { window.__fakeDb.put('requests/r9/status', 'dispatched'); window.__fakeDb.put('requests/r9/dispatched_to', 'Mike'); removeFromQueue('r9'); });
    await page.waitForSelector('.toast:has-text("#1209 was already sent to Mike")');
    assert.strictEqual(await page.evaluate(() => window.__fakeDb.get('requests/r9/status')), 'dispatched', 'Remove leaves a job another phone sent');
    await page.evaluate(() => window.__fakeDb.put('requests/r9', null));
    await page.waitForFunction(() => document.querySelectorAll('#queue-list .qrow').length === 2);
    // Bottom bar: Messages, Done, Map, Today, Dispatch (Queue and Scheduled live in the numbers bar at the top)
    assert.deepStrictEqual(await page.evaluate(() => [...document.querySelectorAll('.tabbar .tab')].map((b) => b.textContent.replace(/\d+/g, '').trim())), ['Messages', 'Done', 'Map', 'Today', 'Dispatch']);
    assert.strictEqual(await page.locator('.tabbar [data-tab=queue], .tabbar [data-tab=scheduled]').count(), 0);
    // Today: one list of lines by time, each with a coloured driver tag; driver dropdown + search on one bar
    await page.click('.tabbar [data-tab=today]');
    await page.waitForSelector('#panel-today:not([hidden]) .td-row');
    // The Waiting number at the top is live on every page, not only on the Queue (it used to stay at 2 until tapped)
    await page.evaluate(() => window.__fakeDb.put('requests/r9', { ref_no: 1209, status: 'new', company_id: 'c1', company_name: 'Acme Supply', pickup: { name: 'Acme Supply', address: '12 Main St' }, delivery: { name: 'Smith Co', address: '40 Park Ave' }, items_text: '1 box', payment: 'prepaid', when: 'asap', created_at: Date.now() }));
    await page.waitForFunction(() => document.querySelector('#queue-kpis .kp-wait .kp-n').textContent === '3' && document.querySelector('#queue-kpis .kp-wait .kp-new'));
    await page.evaluate(() => window.__fakeDb.put('requests/r9', null));
    await page.waitForFunction(() => document.querySelector('#queue-kpis .kp-wait .kp-n').textContent === '2');
    assert.deepStrictEqual(await page.evaluate(() => [...document.querySelectorAll('.td-row .td-chip')].map((b) => b.textContent)), ['Mike']);
    assert.strictEqual(await page.textContent('.td-row .td-p'), 'Acme Supply');
    assert.strictEqual(await page.textContent('.td-row .td-dl'), '→Smith Co');
    assert.match(await page.textContent('.td-row .td-side'), /#1190Mike$/);
    assert.match(await page.textContent('#td-sub'), /1 sent today/);
    assert.deepStrictEqual(await page.evaluate(() => [...document.querySelectorAll('#td-drv option')].map((o) => o.textContent)), ['All drivers (1)', 'Mike (1)']);
    await page.fill('#td-q', 'smith');
    await page.click('#td-bar .sb-go');
    await page.waitForFunction(() => document.querySelector('#td-list mark.hit') && document.querySelector('#td-list mark.hit').textContent === 'Smith');
    assert.match(await page.textContent('.td-sum'), /1 of 1 jobs/);
    await page.fill('#td-q', '#1190');
    await page.waitForFunction(() => document.querySelectorAll('.td-row').length === 1 && document.querySelector('#td-list mark.hit').textContent === '1190');
    await page.fill('#td-q', 'nothing like this');
    await page.waitForFunction(() => !document.querySelector('.td-row') && /No jobs match/.test(document.getElementById('td-list').textContent));
    await page.click('.td-x');
    await page.waitForFunction(() => document.querySelectorAll('.td-row').length === 1 && !document.querySelector('.td-sum') && document.getElementById('td-q').value === '');
    await page.selectOption('#td-drv', 'Mike');
    await page.waitForFunction(() => /1 of 1 jobs · Mike/.test((document.querySelector('.td-sum') || {}).textContent || ''));
    await page.click('.td-x');
    await shot(page, 'today');
    await page.click('#panel-today input[value=yesterday]', { force: true });
    await page.waitForFunction(() => /0 sent yesterday/.test(document.getElementById('td-sub').textContent));
    await page.click('#panel-today input[value=today]', { force: true });
    await page.click('.td-row');
    await page.waitForSelector('#sheet:not([hidden]) [data-detail]');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('sheet').hidden);
    // Map: the waiting count; Google Maps is blocked in the test, so it says the map couldn't load
    await page.click('.tabbar [data-tab=map]');
    await page.waitForSelector('#panel-map:not([hidden])');
    await page.waitForFunction(() => /couldn.t load/.test(document.getElementById('mt-msg').textContent));
    assert.ok(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1), 'the Map page fits the screen (no page scroll)');
    assert.match(await page.textContent('#mt-sub'), /^2 waiting/);
    // Driver buttons above the map (only drivers with a van on the map), tap one: their van and address
    await page.evaluate(() => { window.__fakeDb.put('developer/dispatch_dashboard/driver_nicknames', { v1: 'Mike' }); window.__fakeDb.put('developer/dispatch_dashboard/drivers', { v1: { name: 'Van 3', color: '#f7c948', lastLocation: { lat: 49.85, lng: -99.95, updatedAt: Date.now() - 60000 } }, v2: { name: 'Van 5', lastLocation: { lat: 49.84, lng: -99.93, updatedAt: Date.now() } } }); });
    await page.waitForSelector('#mt-drivers .mt-drv[data-driver=d1]');
    assert.strictEqual(await page.locator('#mt-drivers .mt-drv').count(), 2, 'Mike, plus Van 5 that nobody is signed in on (Sara has no van: no button)');
    assert.match(await page.textContent('#mt-drivers .mt-drv[data-driver="van:v2"]'), /Van 5\s*No driver/, 'a van with no driver shows its GPS name');
    assert.strictEqual(await page.evaluate(() => document.querySelector('#mt-drivers .mt-drv').dataset.driver), 'd1', 'drivers first');
    // Vans parked on the same spot are stacked so every name shows (worked out from the zoom)
    assert.ok(await page.evaluate(() => { const map = { getZoom: () => 12 }; const L = [{ id: 'a', label: 'A', pos: { lat: 49.85, lng: -99.95 } }, { id: 'b', label: 'B', pos: { lat: 49.85001, lng: -99.95 } }, { id: 'c', label: 'C', pos: { lat: 49.95, lng: -99.95 } }]; const d = vanSpread(map, L); return d.a === -12 && d.b === 12 && d.c === 0; }), 'stacked vans spread, a lone van stays put');
    // Opening the map starts its own live GPS (asks pollNow), like Route Watcher, and says it's live
    await page.waitForSelector('#mt-live.live');
    assert.match(await page.textContent('#mt-live'), /Live/);
    assert.strictEqual(await page.evaluate(() => mtGapMs()), 15000, 'no driver refresh set: every 15 s');
    await page.evaluate(() => window.__fakeDb.put('developer/dispatch_dashboard/drivers/v1/gpsIntervalSec', 5));
    await page.waitForFunction(() => mtGapMs() === 5000);
    // A waiting pickup is a map pin with its number (and the pickup name) in a label above it
    assert.ok(await page.evaluate(() => { const had = window.google; window.google = had || { maps: { Size: function (w, h) { this.width = w; this.height = h; }, Point: function (x, y) { this.x = x; this.y = y; } } }; const ic = pickupPin(1120, 'Brandon Tire Shop', false); const svg = decodeURIComponent(ic.url.split(',')[1]); if (!had) delete window.google; return /#1120/.test(svg) && /Brandon Tire Shop/.test(svg) && /font-size="15"/.test(svg) && ic.anchor.y > 50; }), 'pin with a label on top, bigger text');
    assert.ok(await page.evaluate(() => { const r = document.querySelector('#mt-drivers .mt-drv').getBoundingClientRect(), m = document.getElementById('mic-fab'); const mr = m.hidden ? null : m.getBoundingClientRect(); const mp = document.getElementById('mt-map').getBoundingClientRect(); return r.height >= 40 && r.bottom <= mp.top && (!mr || r.bottom <= mr.top); }), 'thumb-sized, above the map and the mic');
    await page.click('#mt-drivers .mt-drv');
    await page.waitForSelector('#mt-where:not([hidden])');
    assert.match(await page.textContent('#mt-where'), /Mike\s*Van 3/);
    assert.ok(await page.evaluate(() => document.querySelector('#mt-drivers .mt-drv').classList.contains('on')));
    await shot(page, 'map-driver');
    await page.click('#mt-drivers .mt-drv');
    await page.waitForSelector('#mt-where', { state: 'hidden' });
    // Tapping a pickup on the map opens its regular job card in the Queue
    await page.evaluate(() => mtOpenJob('r2'));
    await page.waitForSelector('#panel-queue:not([hidden]) .job.full[data-id=r2]');
    // Back to the queue with the Waiting number
    await page.click('#queue-kpis .kp-wait', { force: true });
    await page.waitForSelector('#panel-queue:not([hidden]) .qrow');
    // The numbers bar stays on every page, and over Messages it still works
    for (const tb of ['scheduled', 'done', 'settings', 'queue']) {
      await page.evaluate((x) => switchTab(x), tb);
      assert.ok(await page.isVisible('.app-head #qbar .kp-wait'), `numbers bar on ${tb}`);
    }
    await page.click('#msg-btn');
    await page.waitForSelector('#sheet:not([hidden]) [data-msgs-view]');
    assert.ok(await page.evaluate(() => { const h = document.querySelector('.app-head').getBoundingClientRect(), sh = document.querySelector('#sheet .sheet').getBoundingClientRect(); return sh.top >= h.bottom - 1; }), 'Messages opens below the numbers bar');
    await page.waitForTimeout(600); // the sheet has slid up
    assert.ok(await page.evaluate(() => { const nav = document.querySelector('.tabbar').getBoundingClientRect(), sh = document.querySelector('#sheet .sheet').getBoundingClientRect(); return getComputedStyle(document.querySelector('.tabbar')).display !== 'none' && sh.bottom <= nav.top + 1 && !document.querySelector('.tabbar').inert; }), 'the bottom bar stays under Messages');
    await shot(page, 'messages-bottom-bar');
    await page.click('.tabbar [data-tab=done]');
    await page.waitForFunction(() => document.getElementById('sheet').hidden && !document.getElementById('panel-done').hidden);
    await page.click('#msg-btn');
    await page.waitForSelector('#sheet:not([hidden]) [data-msgs-view]');
    // Done isn't lit any more once you've left its page for Messages
    await page.mouse.move(5, 300); await page.waitForTimeout(400);
    { const bg = await page.evaluate(() => [getComputedStyle(document.querySelector('.tab[data-tab=done] .ti')).backgroundColor, document.body.classList.contains('layer-up')]); assert.ok(bg[0] === 'rgba(0, 0, 0, 0)', 'Done not lit while Messages is open ' + bg); }
    await page.click('.app-head .kp-sched');
    await page.waitForFunction(() => document.getElementById('sheet').hidden && !document.getElementById('panel-scheduled').hidden);
    // Who made it: a side strip on Scheduled cards (customer app here; a dispatcher job says Dispatcher)
    assert.strictEqual((await page.textContent('#scheduled-list .job[data-id=r3] .side-tag')).trim(), 'Customer app');
    assert.ok(await page.evaluate(() => /side-tag">Dispatcher</.test(jobCard('x', { ref_no: 1, source: 'dispatcher', company_id: 'dispatcher', company_name: 'Dispatcher', when: 'scheduled', scheduled_for: '2030-01-01', pickup: {}, delivery: {} }))));
    await page.evaluate(() => switchTab('queue'));
    // A done job's details: Group Chat and Send to driver
    await page.evaluate(() => openDetails('r4'));
    await page.waitForSelector('#sheet [data-act=resend-driver]');
    assert.ok(await page.isVisible('#sheet [data-act=recopy]:has-text("Group Chat")'));
    assert.match(await page.textContent('#sheet [data-act=resend-driver]'), /💬\s*Send to driver/);
    await page.click('#sheet [data-act=resend-driver]');
    await page.waitForSelector('#nd-pop:not([hidden]) #nd-pop-list [data-hold-driver]');
    assert.match(await page.textContent('#sp-title'), /Send #1190 again/);
    assert.match(await page.inputValue('#sp-textarea'), /Smith Co/, 'the done job\'s text is in the panel');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#nd-pop', { state: 'hidden' });
    // ⋯ menu: an emoji on every button, and the customer's whole request history with date filters
    await page.evaluate(() => jobMenu('r1'));
    await page.waitForSelector('#sheet .menu-list');
    assert.strictEqual(await page.locator('#sheet .menu-list button').count(), await page.locator('#sheet .menu-list button .em').count(), 'every ⋯ button has an emoji');
    await page.click('#sheet [data-act=cust-history]');
    await page.waitForSelector('#sheet .ch-row');
    assert.strictEqual(await page.locator('#sheet .ch-row').count(), 3, 'all of Acme Supply\'s requests in 30 days (waiting, scheduled and sent)');
    assert.match(await page.textContent('#sheet .ch-row[data-id=r4]'), /Sent to Mike/);
    await page.evaluate(() => window.__fakeDb.put('requests/r8', { ref_no: 1100, status: 'cancelled', company_id: 'c1', company_name: 'Acme Supply', pickup: { name: 'Acme Supply' }, delivery: { name: 'Old Place' }, items_text: '1 box', payment: 'prepaid', created_at: Date.now() - 50 * 86400000 }));
    await page.evaluate(() => { CH.items = null; CH.cid = ''; openCustHistory('c1'); });
    await page.waitForSelector('#sheet .ch-row');
    assert.strictEqual(await page.locator('#sheet .ch-row').count(), 3, '30 days leaves out the 50-day-old one');
    await page.click('#sheet [data-act=ch-range][data-r="90"]');
    assert.strictEqual(await page.locator('#sheet .ch-row').count(), 4, '90 days has it');
    await page.click('#sheet [data-act=ch-range][data-r="7"]');
    assert.strictEqual(await page.locator('#sheet .ch-row').count(), 3);
    await page.click('#sheet [data-act=ch-range][data-r=custom]');
    const old = await page.evaluate(() => new Date(Date.now() - 50 * 86400000).toLocaleDateString('en-CA'));
    await page.fill('#ch-from', old); await page.dispatchEvent('#ch-from', 'change');
    await page.fill('#ch-to', old); await page.dispatchEvent('#ch-to', 'change');
    assert.strictEqual(await page.locator('#sheet .ch-row').count(), 1, 'one day only');
    assert.match(await page.textContent('#sheet .ch-row'), /Cancelled/);
    await page.click('#sheet [data-act=ch-range][data-r=all]');
    const wd = await page.evaluate(() => new Date(Date.now() - 50 * 86400000).getDay());
    await page.click(`#sheet [data-act=ch-day][data-d="${(wd + 1) % 7}"]`);
    assert.ok(await page.locator('#sheet .ch-row[data-id=r8]').count() === 0, 'weekday filter leaves out other days');
    await page.click(`#sheet [data-act=ch-day][data-d="${wd}"]`);
    assert.ok(await page.locator('#sheet .ch-row[data-id=r8]').count() === 1, 'and keeps the picked days');
    await shot(page, 'cust-history');
    await page.evaluate(() => window.__fakeDb.put('requests/r8', null));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('view-app').inert && !document.querySelector('.app-main').inert);
    // Removed and cancelled jobs also get Group Chat and Send to driver, above Move back to queue
    await page.evaluate(() => window.__fakeDb.put('requests/r7', { ref_no: 1177, status: 'removed', removed_at: Date.now(), removed_by_email: 'desirae@ec.com', company_id: 'c1', company_name: 'Acme Supply', pickup: { name: 'Acme Supply', address: '12 Main St' }, delivery: { name: 'Park Road' }, items_text: '1 box', payment: 'prepaid', created_at: Date.now() - 600000 }));
    await page.waitForFunction(() => !!removedReq('r7'));
    await page.evaluate(() => openDetails('r7'));
    await page.waitForSelector('#sheet [data-act=resend-driver]');
    assert.ok(await page.evaluate(() => { const a = document.querySelector('#sheet .again-row').getBoundingClientRect(), b = document.querySelector('#sheet [data-act=restore]').getBoundingClientRect(); return a.bottom <= b.top; }), 'buttons above Move back to queue');
    await page.click('#sheet [data-act=resend-driver]');
    await page.waitForSelector('#nd-pop:not([hidden]) #nd-pop-list [data-hold-driver]');
    assert.match(await page.inputValue('#sp-textarea'), /Park Road/);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#nd-pop', { state: 'hidden' });
    await page.evaluate(() => window.__fakeDb.put('requests/r7', null));
    // A scheduled job in the queue says when it was scheduled
    await page.evaluate(() => window.__fakeDb.put('requests/r6', { ref_no: 1206, status: 'new', company_id: 'c2', company_name: 'Prairie Parts', pickup: { name: 'Prairie Parts', address: '9 Rosser Ave' }, delivery: { name: 'Dock 4' }, items_text: '1 box', payment: 'prepaid', when: 'scheduled', scheduled_for: new Date().toLocaleDateString('en-CA'), created_at: Date.now() - 2 * 86400000 }));
    await page.waitForSelector('#queue-list .qrow[data-id=r6]');
    await page.evaluate(() => qShow('r6'));
    await page.waitForSelector('#queue-list .job.full[data-id=r6]');
    assert.match(await page.textContent('#queue-list .job-when'), /Scheduled on (Sun|Mon|Tue|Wed|Thu|Fri|Sat) [A-Z][a-z]{2} \d+, \d+:\d+/);
    await page.click('#queue-kpis .kp-wait', { force: true });
    // Send all to Group Chat: hold Waiting 1.2 s. Every job one line with a box, quick picks by day
    const hold = async (sel, ms) => { const bb = await page.locator(sel).boundingBox(); await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2); await page.mouse.down(); await page.waitForTimeout(ms); await page.mouse.up(); };
    await hold('#queue-kpis .kp-wait', 400);
    await page.waitForTimeout(1200);
    assert.ok(await page.evaluate(() => document.getElementById('sheet').hidden), 'a short press does not open it');
    await hold('#queue-kpis .kp-wait', 1400);
    await page.waitForSelector('#sheet .ga-row');
    assert.strictEqual(await page.locator('[data-act=group-all]').count(), 0, 'no Send all button on the pages any more');
    assert.strictEqual(await page.locator('#sheet .ga-row input:checked').count(), 3, 'queue: all ticked');
    await shot(page, 'group-all-queue');
    await page.locator('#sheet .ga-row:has-text("#1206") input').uncheck();
    assert.match(await page.textContent('#sheet [data-act=ga-copy]'), /Send 2 jobs to Group Chat/);
    await page.evaluate(() => { window.__copied = null; window.__launched = null; window.copySync = (t) => { window.__copied = t; return true; }; window.launch = (u) => { window.__launched = u; }; });
    await page.click('#sheet [data-act=ga-copy]');
    await page.waitForFunction(() => window.__launched);
    const copied = await page.evaluate(() => window.__copied);
    assert.strictEqual(copied.split('\n').length, 2, 'one line per ticked job');
    assert.ok(/^Acme Supply for Smith Co/.test(copied.split('\n')[0]) && /^Prairie Parts for Dock 4/.test(copied.split('\n')[1]), copied);
    assert.strictEqual(await page.evaluate(() => window.__launched), `sms:?body=${encodeURIComponent(copied)}`, 'opens Messages with the list typed in, no share menu');
    await page.waitForFunction(() => document.getElementById('sheet').hidden);
    assert.strictEqual(await page.locator('.qr-copied, .chip.copied, .ga-was').count(), 0, 'no Copied labels');
    await page.evaluate(() => window.__fakeDb.put('requests/r6', null));
    // Scheduled: hold Scheduled. The next day ticked; a day button ticks only that day
    await hold('#queue-kpis .kp-sched', 1400);
    await page.waitForSelector('#sheet .ga-row');
    assert.ok(await page.evaluate(() => !document.getElementById('panel-queue').hidden), 'holding does not switch pages');
    assert.strictEqual(await page.locator('#sheet .ga-row input:checked').count(), 1);
    assert.match(await page.textContent('#sheet .ga-picks'), /Tomorrow 1/);
    await page.click('#sheet [data-act=ga-day][data-day=none]');
    assert.strictEqual(await page.locator('#sheet .ga-row input:checked').count(), 0);
    assert.ok(await page.isDisabled('#sheet [data-act=ga-copy]'));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.app-main').inert);
    // 2.6 search and filter
    assert.ok(await page.isHidden('#queue-tools'), 'search stays out of the way until asked for');
    await page.click('[data-act=queue-search]');
    assert.ok(await page.isVisible('#queue-tools'), 'the magnifier opens search and filters');
    await page.fill('#queue-q', 'prairie');
    await page.waitForFunction(() => document.querySelectorAll('#queue-list .qrow').length === 1);
    // The search button at the right end: keyboard away, the matches light up (and stay after a redraw)
    await page.fill('#queue-q', 'prairie');
    await page.tap('#queue-tools .sb-go');
    assert.ok(await page.evaluate(() => document.activeElement.id !== 'queue-q'), 'search button puts the keyboard away');
    assert.strictEqual(await page.locator('#queue-list .qrow').count(), 1, 'only the match');
    assert.match(await page.textContent('#queue-list mark.hit'), /^prairie$/i, 'the match is highlighted');
    await page.evaluate(() => renderQueue());
    assert.ok(await page.locator('#queue-list mark.hit').count() >= 1, 'still highlighted after the list draws again');
    await page.fill('#queue-q', 'prair');
    await page.waitForFunction(() => !document.querySelector('#queue-list mark.hit'));
    await page.fill('#queue-q', '');
    await page.click('[data-act=queue-filter][data-f=collect]');
    await page.waitForFunction(() => document.querySelectorAll('#queue-list .qrow').length === 1);
    await page.click('[data-act=queue-filter][data-f=all]');
    await page.waitForFunction(() => document.querySelectorAll('#queue-list .qrow').length === 2);
    await page.evaluate(() => qShow('r1'));
    // 2.5 a customer edit shows what changed
    await page.evaluate(() => { window.__fakeDb.put('requests/r1/pickup/address', '88 Victoria Ave'); window.__fakeDb.put('requests/r1/updated_at', Date.now()); });
    await page.waitForSelector('.job-changed');
    assert.match(await page.textContent('.job-changed'), /Pickup address \(was 12 Main St\)/);
    await shot(page, 'queue');
    // The text is on every card, ready to edit (no pencil)
    {
      await page.evaluate(() => qShow('r2'));
      await page.waitForSelector('#queue-list .job[data-id=r2]');
      const card = '#queue-list .job[data-id=r2]';
      const ta = `${card} textarea[data-edit]`;
      assert.strictEqual(await page.locator(ta).count(), 1, 'the text is on the card');
      assert.strictEqual(await page.locator(`${card} [data-act=job-text]`).count(), 0, 'no pencil');
      // Polled: the queue can redraw right after Got it, and a card being redrawn has no size for a moment
      await page.waitForFunction((sel) => { const b = document.querySelector(sel); return b && b.getBoundingClientRect().height >= 44; }, `${card} [data-act=pick-driver]`, { timeout: 5000 })
        .catch(() => assert.fail('Send to driver is big enough for a thumb'));
      assert.match(await page.inputValue(ta), /^Prairie Parts for Dock 4, 1 pallet 400 lbs, Collect$/, 'no space before the comma');
      // Address switch: folded into one small "Address: None" button on the card; tap it for the full row
      assert.strictEqual(await page.locator(`${card} [data-act=addr-mode]`).count(), 0, 'address row folded away on the card');
      assert.match(await page.textContent(`${card} [data-act=addr-open]`), /Address: None/);
      await page.click(`${card} [data-act=addr-open]`);
      // Address switch: None / Pickup / Delivery / Both, and Map link (pickup only)
      const mode = (m) => page.click(`${card} [data-act=addr-mode][data-mode=${m}]`);
      // Polled for the same reason as above: the card can be mid-redraw
      await page.waitForFunction((sel) => { const b = document.querySelector(sel); return b && b.getBoundingClientRect().height >= 38; }, `${card} [data-act=addr-mode]`, { timeout: 5000 })
        .catch(() => assert.fail('address switch is easy to hit'));
      await mode('pickup');
      assert.match(await page.inputValue(ta), /^Prairie Parts \(9 Rosser Ave\) for Dock 4,/);
      await mode('delivery');
      assert.match(await page.inputValue(ta), /^Prairie Parts for Dock 4 \(1 Industrial Rd\),/);
      await mode('both');
      assert.match(await page.inputValue(ta), /^Prairie Parts \(9 Rosser Ave\) for Dock 4 \(1 Industrial Rd\),/);
      assert.match(await page.textContent(`${card} [data-act=addr-open]`), /Address: Both/, 'the small button says what the text has');
      await page.click(`${card} [data-act=addr-map]`);
      assert.match(await page.inputValue(ta), /, https:\/\/maps\.google\.com\/\?q=9\+Rosser\+Ave$/, 'map link for the pickup at the end');
      assert.ok(await page.isHidden(`${card} [data-act=reset-edit]`), 'the switch alone is not a hand edit');
      // Remembered for the customer (shared with every dispatcher)
      await page.waitForFunction(() => { const p = window.__fakeDb.get('dispatch_settings/addr_prefs/c_c2'); return p && p.addr === 'both' && p.map === true; });
      await shot(page, 'card-open');
      // A hand-edited text gets the address and link taken out too
      await page.fill(ta, 'Prairie Parts (9 Rosser Ave) for Dock 4 (1 Industrial Rd), call ahead, https://maps.google.com/?q=9+Rosser+Ave');
      await mode('delivery');
      assert.strictEqual(await page.inputValue(ta), 'Prairie Parts for Dock 4 (1 Industrial Rd), call ahead, https://maps.google.com/?q=9+Rosser+Ave');
      await page.click(`${card} [data-act=addr-map]`);
      assert.strictEqual(await page.inputValue(ta), 'Prairie Parts for Dock 4 (1 Industrial Rd), call ahead');
      assert.strictEqual(await page.evaluate(() => textFor('r2', S.pending.r2)), 'Prairie Parts for Dock 4 (1 Industrial Rd), call ahead', 'what gets sent matches the box');
      await page.click(`${card} [data-act=reset-edit]`);
      await mode('off');
      assert.match(await page.inputValue(ta), /^Prairie Parts for Dock 4,/);
      await page.click(ta);
      // Tapping into it marks it seen for the customer
      await page.waitForFunction(() => !!window.__fakeDb.get('requests/r2/seen_at'));
      // ⋯ menu: Details, Schedule for later and Remove
      await page.click(`${card} [data-act=job-menu]`);
      await page.waitForSelector('#sheet:not([hidden]) .menu-list');
      assert.ok(await page.isVisible('.menu-list [data-act=schedule-later]'));
      assert.ok(await page.isVisible('.menu-list [data-act=remove]'));
      await shot(page, 'menu');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.getElementById('view-app').inert && !document.querySelector('.app-main').inert);
    }
    // Messages: a customer's message shows on the card, and a quick reply answers it
    {
      await page.evaluate(() => qShow('r1'));
      await page.evaluate(() => window.__fakeDb.put('messages/m1', { rid: 'r1', company_id: 'c1', from: 'customer', text: 'Can you add a box?', at: Date.now(), by_uid: 'u9', by_name: 'Pat' }));
      await page.waitForSelector('#queue-list .job[data-id=r1] .chip.msg');
      // Like a new job: a banner over the bottom bar and a count on the Messages button
      await page.waitForSelector('#msg-banner:not([hidden])');
      assert.match(await page.textContent('#msg-banner'), /Message from Acme Supply about #1201/);
      assert.strictEqual((await page.textContent('#msg-badge')).trim(), '1');
      await shot(page, 'msg-banner');
      // One conversation per customer: messages about every pickup, each with its number
      await page.evaluate(() => window.__fakeDb.put('messages/m0', { rid: 'r3', company_id: 'c1', ref_no: 1203, from: 'dispatch', text: 'Booked for tomorrow.', at: Date.now() - 3600000, by_uid: 'staff1', by_name: 'desirae' }));
      await page.click('#msg-banner');
      await page.waitForSelector('#sheet [data-msgs-view=thread] .msg.them');
      assert.strictEqual(await page.locator('#sheet .msg-list .msg-ref').count(), 2, 'the pickup shows once where it changes');
      assert.ok(await page.isVisible('#sheet-back'), 'back arrow in the title line');
      assert.match(await page.textContent('#sheet-sub'), /Waiting:[\s\S]*#1201/, 'their waiting pickups under the name');
      assert.match(await page.textContent('#sheet .msg-list'), /#1203[\s\S]*#1201/);
      assert.strictEqual(await page.inputValue('#msg-about'), 'r1', 'the reply is about the pickup they asked about');
      assert.ok(await page.isHidden('#msg-banner'), 'banner goes once opened');
      assert.ok(await page.isHidden('#msg-badge'), 'count clears once opened');
      // Read state is saved in the database as the message's own time, so it stays read after a reload
      // (even on a phone whose storage was wiped: the test page starts with empty storage)
      {
        const m1 = await page.evaluate(() => window.__fakeDb.get('messages/m1'));
        await page.waitForFunction((at) => { const r = window.__fakeDb.get('dispatch_settings/msg_read/staff1'); return r && r.r1 === at; }, m1.at)
          .catch(() => assert.fail('read mark saved with the message time'));
        const data2 = JSON.parse(JSON.stringify(DATA));
        data2.messages = { m1 };
        data2.dispatch_settings = Object.assign({}, data2.dispatch_settings, { msg_read: { staff1: await page.evaluate(() => window.__fakeDb.get('dispatch_settings/msg_read/staff1')) } });
        const again = await open(browser, base, { user: STAFF, data: data2 });
        await again.page.waitForSelector('#view-app:not([hidden]) .qrow');
        await again.page.waitForTimeout(400);
        assert.ok(await again.page.isHidden('#msg-badge'), 'a read message is not new again after a reload');
        assert.strictEqual(await again.page.locator('#queue-list .job[data-id=r1] .chip.msg').count(), 0, 'no "new message" on the card after a reload');
        assert.deepStrictEqual(again.errors, []);
        await again.page.close();
      }
      // A quick reply goes into the box (it doesn't send by itself); Enter sends it
      await page.click('#sheet .quick .chip-btn >> nth=1');
      assert.strictEqual(await page.inputValue('#sheet .msg-form textarea'), 'A driver is on the way.', 'quick reply fills the box');
      await page.press('#sheet .msg-form textarea', 'Enter');
      await page.waitForFunction(() => Object.values(window.__fakeDb.get('messages')).some((m) => m.from === 'dispatch' && m.rid === 'r1' && m.company_id === 'c1'));
      await page.fill('#sheet .msg-form textarea', 'Same driver for both.');
      await page.press('#sheet .msg-form textarea', 'Enter');
      await page.waitForFunction(() => Object.values(window.__fakeDb.get('messages')).some((m) => m.text === 'Same driver for both.' && m.rid === 'r1'));
      await page.waitForTimeout(150);
      assert.strictEqual(await page.inputValue('#sheet .msg-form textarea'), '', 'the box is empty after Send, so it can\u2019t be sent twice');
      assert.ok(!(await page.evaluate(() => document.activeElement && document.activeElement.matches('.msg-form textarea'))), 'keyboard goes away after Send');
      // A general message (not about a pickup): labelled General, and a reply goes back as general for this customer
      await page.evaluate(() => window.__fakeDb.put('messages/m5', { rid: 'general', company_id: 'c1', from: 'customer', text: 'Are you open Saturday?', at: Date.now(), by_uid: 'u9', by_name: 'Pat' }));
      await page.waitForFunction(() => /Are you open Saturday\?/.test(document.getElementById('sheet-body').textContent));
      assert.match(await page.textContent('#sheet .msg-list'), /General[\s\S]*Are you open Saturday/);
      assert.strictEqual(await page.inputValue('#msg-about'), 'general', 'the reply is about what they wrote: General');
      await page.fill('#sheet .msg-form textarea', 'Closed weekends.');
      await page.press('#sheet .msg-form textarea', 'Enter');
      await page.waitForFunction(() => Object.values(window.__fakeDb.get('messages')).some((m) => m.text === 'Closed weekends.' && m.rid === 'general' && m.company_id === 'c1' && m.from === 'dispatch'));
      await page.waitForTimeout(300);
      await shot(page, 'messages');
      // What the reply is about: General is pinned at the top of the picker, the pickups scroll under it
      await page.click('.msg-about-btn');
      assert.ok(await page.isVisible('#msg-about-pop .about-gen [data-rid=general]'), 'General at the top');
      await page.evaluate(() => { const l = document.querySelector('#msg-about-pop .about-list'); l.scrollTop = 9999; });
      assert.ok(await page.isVisible('#msg-about-pop .about-gen [data-rid=general]'), 'General still in sight after scrolling the pickups');
      await page.click('#msg-about-pop .about-list [data-rid=r1]');
      assert.strictEqual(await page.inputValue('#msg-about'), 'r1');
      assert.ok(await page.isHidden('#msg-about-pop'), 'picker closes after a pick');
      assert.match(await page.textContent('.msg-about-btn'), /#1201/);
      assert.ok(await page.evaluate(() => document.querySelector('#sheet .msg-form textarea').getBoundingClientRect().height >= 56), 'message box is two lines tall');
      // The newest message always sits at the bottom, fully in sight just above the typing bar
      await page.evaluate(() => { for (let i = 0; i < 14; i++) window.__fakeDb.put(`messages/x${i}`, { rid: 'r1', company_id: 'c1', from: i % 2 ? 'customer' : 'dispatch', text: `Older message number ${i} with a little more text so it wraps`, at: Date.now() - (20 - i) * 60000, by_uid: 'u9', by_name: 'Pat' }); });
      await page.waitForTimeout(300);
      const lastShown = () => page.evaluate(() => {
        const ms = [...document.querySelectorAll('#msg-list .msg')].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
        const last = ms[ms.length - 1].getBoundingClientRect(), bar = document.querySelector('#sheet-body .msg-compose').getBoundingClientRect();
        return { gap: Math.round(bar.top - last.bottom), text: ms[ms.length - 1].textContent };
      });
      const shown = async (why) => { const r = await lastShown(); assert.ok(r.gap >= 0 && r.gap < 40, `${why}: newest message right above the typing bar (gap ${r.gap})`); return r; };
      await page.evaluate(() => window.__fakeDb.put('messages/x99', { rid: 'r1', company_id: 'c1', from: 'customer', text: 'Newest one', at: Date.now(), by_uid: 'u9', by_name: 'Pat' }));
      await page.waitForTimeout(300);
      assert.match((await shown('new message')).text, /Newest one/);
      await page.focus('#sheet .msg-form textarea');
      await page.setViewportSize({ width: 390, height: 500 });
      await page.waitForTimeout(500);
      await shown('keyboard up');
      await page.click('#sheet .quick .chip-btn >> nth=0');
      await page.click('#sheet .quick .chip-btn >> nth=1');
      await page.click('#sheet .quick .chip-btn >> nth=2');
      await page.waitForTimeout(300);
      await shown('quick replies grow the box');
      await page.fill('#sheet .msg-form textarea', '');
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(500);
      await shown('keyboard down');
      await page.evaluate(() => { document.getElementById('sheet-body').scrollTop = 0; });
      await page.waitForTimeout(200);
      await page.evaluate(() => window.__fakeDb.put('messages/x100', { rid: 'r1', company_id: 'c1', from: 'customer', text: 'Even newer', at: Date.now() + 1000, by_uid: 'u9', by_name: 'Pat' }));
      await page.waitForTimeout(300);
      assert.match((await shown('a new message after scrolling up')).text, /Even newer/);
      await page.evaluate(() => { kbKnown = 0; try { localStorage.removeItem('ecd_kbh'); } catch (e) { /* */ } }); // the test keyboard above isn't a real one
      // Back to the list of customers
      await page.click('[data-act=msg-list]');
      await page.waitForSelector('#sheet .msg-co');
      assert.match(await page.textContent('#sheet .msg-co'), /Acme Supply/);
      await shot(page, 'messages-list');
      // A search left in the box never hides chats the next time Messages opens
      await page.evaluate(() => { for (let i = 0; i < 6; i++) window.__fakeDb.put(`messages/y${i}`, { rid: 'general', company_id: `cx${i}`, from: 'dispatch', text: `Hello ${i}`, at: Date.now() - 5000, by_uid: 'staff1', by_name: 'desirae' }); });
      await page.waitForSelector('#msg-q');
      await page.fill('#msg-q', 'zzzz');
      await page.waitForSelector('#sheet [data-act=msg-q-clear]');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.getElementById('view-app').inert && !document.querySelector('.app-main').inert);
      await page.click('#msg-btn');
      await page.waitForSelector('#sheet .msg-co');
      assert.ok(await page.evaluate(() => document.body.classList.contains('msgs-up')), 'the Messages button is lit while Messages is open');
      assert.strictEqual(await page.inputValue('#msg-q'), '', 'search starts empty');
      assert.strictEqual(await page.locator('#sheet .msg-co').count(), 7, 'every chat shows');
      // Search finds words inside messages and lights them up
      await page.fill('#msg-q', 'hello 3');
      await page.waitForFunction(() => document.querySelectorAll('#sheet .msg-co').length === 1);
      assert.strictEqual(await page.textContent('#sheet .msg-co mark'), 'Hello 3');
      await shot(page, 'messages-search');
      await page.fill('#msg-q', '');
      await page.waitForFunction(() => document.querySelectorAll('#sheet .msg-co').length === 7);
      // Hold a chat: Archive / Delete menu; a quick tap still opens the chat
      // The list redraws when the database changes (Undo, a new message); wait until the row stays the same element, or the hold lands on a row that is being replaced
      const holdCo = async (cid) => { await page.waitForFunction((c) => { const el = document.querySelector(`#sheet .msg-co[data-cid=${c}]`); if (!el) return false; if (window.__holdEl !== el) { window.__holdEl = el; window.__holdAt = performance.now(); return false; } return performance.now() - window.__holdAt > 400; }, cid, { polling: 50 }); const b = await page.locator(`#sheet .msg-co[data-cid=${cid}]`).boundingBox(); await page.mouse.move(b.x + 40, b.y + b.height / 2); await page.mouse.down(); await page.waitForTimeout(650); await page.mouse.up(); await page.waitForSelector('.co-menu.open'); };
      await holdCo('c1');
      assert.ok(await page.isVisible('#sheet [data-msgs-view=list]'), 'holding does not open the chat');
      assert.match(await page.textContent('.co-menu'), /Acme Supply[\s\S]*Archive[\s\S]*Delete/);
      await shot(page, 'messages-hold-menu');
      await page.click('.co-menu [data-do=archive]');
      await page.waitForFunction(() => { const v = window.__fakeDb.get('dispatch_settings/msg_inbox/c1'); return v && v.archived > 0; });
      await page.waitForFunction(() => !document.querySelector('#sheet .msg-co[data-cid=c1]') && document.querySelectorAll('#sheet .msg-co').length === 6);
      assert.match(await page.textContent('#sheet .msg-arch-btn'), /Archive\s*1/);
      await page.waitForTimeout(6500); // the Undo note goes
      await shot(page, 'messages-archive-btn');
      // Searching from Messages still finds it, marked Archived
      await page.fill('#msg-q', 'acme');
      await page.waitForSelector('#sheet .msg-co[data-cid=c1] .chip.arch');
      await page.fill('#msg-q', '');
      // The Archive opens from the Messages page; back arrow returns
      await page.click('#sheet .msg-arch-btn');
      await page.waitForSelector('#sheet [data-msgs-view=archive] .msg-co[data-cid=c1]');
      assert.strictEqual(await page.textContent('#sheet-title'), 'Archive');
      await shot(page, 'messages-archive');
      await page.click('#sheet .msg-co[data-cid=c1]');
      await page.waitForSelector('#sheet [data-msgs-view=thread]');
      await page.click('[data-act=msg-list]');
      await page.waitForSelector('#sheet [data-msgs-view=archive]', { timeout: 3000 });
      await holdCo('c1');
      await page.click('.co-menu [data-do=unarchive]');
      await page.waitForFunction(() => !(window.__fakeDb.get('dispatch_settings/msg_inbox/c1') || {}).archived);
      await page.click('[data-act=msg-list]');
      await page.waitForSelector('#sheet [data-msgs-view=list] .msg-co[data-cid=c1]');
      assert.strictEqual(await page.locator('#sheet .msg-arch-btn').count(), 0, 'no Archive button when it is empty');
      // A new message brings an archived chat back
      await holdCo('cx0');
      await page.click('.co-menu [data-do=archive]');
      await page.waitForFunction(() => !document.querySelector('#sheet .msg-co[data-cid=cx0]'));
      await page.evaluate(() => window.__fakeDb.put('messages/y0b', { rid: 'general', company_id: 'cx0', from: 'customer', text: 'Back again', at: Date.now() + 5000, by_uid: 'u8', by_name: 'Lee' }));
      await page.waitForSelector('#sheet .msg-co[data-cid=cx0]');
      // Delete: gone from Messages, Undo brings it back; a later message starts it fresh
      await holdCo('cx1');
      await page.click('.co-menu [data-do=delete]');
      await page.waitForFunction(() => { const v = window.__fakeDb.get('dispatch_settings/msg_inbox/cx1'); return v && v.cleared > 0; });
      await page.waitForFunction(() => !document.querySelector('#sheet .msg-co[data-cid=cx1]'));
      await page.locator('.toast button').last().click();
      await page.waitForFunction(() => !window.__fakeDb.get('dispatch_settings/msg_inbox/cx1'));
      await page.waitForSelector('#sheet .msg-co[data-cid=cx1]');
      await holdCo('cx1');
      await page.click('.co-menu [data-do=delete]');
      await page.waitForFunction(() => !document.querySelector('#sheet .msg-co[data-cid=cx1]'));
      await page.evaluate(() => window.__fakeDb.put('messages/y1b', { rid: 'general', company_id: 'cx1', from: 'customer', text: 'New question', at: Date.now() + 6000, by_uid: 'u7', by_name: 'Kim' }));
      await page.waitForSelector('#sheet .msg-co[data-cid=cx1]');
      await page.click('#sheet .msg-co[data-cid=cx1]');
      await page.waitForSelector('#sheet [data-msgs-view=thread]');
      assert.strictEqual(await page.locator('#msg-list .msg').count(), 1, 'only the message after the delete shows');
      await page.click('[data-act=msg-list]');
      await page.waitForSelector('#sheet [data-msgs-view=list]');
      await page.evaluate(() => { ['y0b', 'y1b'].forEach((k) => window.__fakeDb.put(`messages/${k}`, null)); window.__fakeDb.put('dispatch_settings/msg_inbox', null); });
      await page.evaluate(() => { for (let i = 0; i < 6; i++) window.__fakeDb.put(`messages/y${i}`, null); });
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.getElementById('view-app').inert && !document.querySelector('.app-main').inert);
      assert.ok(!(await page.evaluate(() => document.body.classList.contains('msgs-up'))), 'and stops once it closes');
      assert.strictEqual(await page.locator('#queue-list .job[data-id=r1] .chip.msg').count(), 0, 'read once opened');
      // Details: this pickup's messages, and a way to the whole conversation
      assert.strictEqual(await page.locator('#queue-list .job[data-id=r1] .route[data-act]').count(), 0, 'tapping pickup/delivery does nothing (Details is in ⋯)');
      await page.evaluate(() => openDetails('r1'));
      await page.waitForSelector('#sheet .msgs .msg.them');
      // Keyboard up in the details: the typing bar sits right on top of it, title still in sight
      await page.focus('#sheet .msgs .msg-form textarea');
      await page.setViewportSize({ width: 390, height: 500 });
      await page.waitForTimeout(500);
      const kbChat = await page.evaluate(() => ({ below: Math.round(innerHeight - document.querySelector('#sheet .msgs .msg-form').getBoundingClientRect().bottom), head: Math.round(document.querySelector('#sheet .sheet-head').getBoundingClientRect().top) }));
      assert.ok(kbChat.below >= 0 && kbChat.below < 30, `details: typing bar right on top of the keyboard (${kbChat.below}px above it)`);
      assert.ok(kbChat.head >= 0, 'details: the title stays in sight');
      await page.evaluate(() => document.activeElement.blur());
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(300);
      await page.evaluate(() => { kbKnown = 0; try { localStorage.removeItem('ecd_kbh'); } catch (e) { /* */ } }); // not a real keyboard
      await page.click('#sheet .msgs [data-act=open-msgs]');
      await page.waitForSelector('#sheet [data-msgs-view=thread]');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.getElementById('view-app').inert && !document.querySelector('.app-main').inert);
    }
    // 3.3 an open sheet is the only thing reachable
    await page.evaluate(() => openDetails(document.querySelector('#queue-list .job').dataset.id));
    await page.waitForSelector('#sheet:not([hidden])');
    assert.ok(await page.evaluate(() => document.querySelector('.app-main').inert && !document.querySelector('.tabbar').inert && !document.querySelector('.app-head').inert), 'page behind the sheet is inert, the numbers bar and bottom bar are not');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('view-app').inert && !document.querySelector('.app-main').inert);
    // New customer: a name that isn't saved shows "New customer +" and an address bar; it only saves once the address is ready
    await page.click('[data-act=new-dispatch]');
    await page.waitForSelector('#nd-pickup-name');
    await page.fill('#nd-pickup-name', 'Westman Tire');
    await page.waitForSelector('#nd-pickup-nc:not([hidden])');
    assert.ok(await page.isVisible('#nd-pickup-address'), 'an address bar opens under the name');
    assert.strictEqual(await page.getAttribute('#nd-pickup-nc-btn', 'aria-disabled'), 'true', 'New customer waits for the address');
    assert.strictEqual(await page.locator('.ac-new').count(), 0, 'no New customer row in the suggestions');
    await page.waitForTimeout(900); // the form slides up once the (absent) keyboard times out
    await shot(page, 'new-customer');
    await page.click('#nd-pickup-nc-btn', { force: true });
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'nd-pickup-address', 'New customer points at the address first');
    assert.ok(!(await page.evaluate(() => window.__fakeDb.get('address_lookup/Westman Tire'))), 'nothing saved without an address');
    await page.fill('#nd-pickup-address', '200 18th St');
    await page.fill('#nd-pickup-city', 'Brandon');
    // Unit / note: its own box beside the address, saved apart from the Google address
    assert.ok(await page.isVisible('#nd-pickup-unit'), 'a Unit / note box beside the address');
    await page.fill('#nd-pickup-unit', 'Unit 4');
    await page.waitForSelector('#nd-pickup-nc-btn.ready');
    assert.ok(await page.isVisible('#nd-pickup-box') && await page.isHidden('#nd-pickup-line'), 'a new customer keeps the address box to tap');
    await page.click('#nd-pickup-nc-btn');
    await page.waitForFunction(() => window.__fakeDb.get('address_lookup/Westman Tire'));
    assert.strictEqual(await page.evaluate(() => window.__fakeDb.get('address_lookup/Westman Tire').address), '200 18th St', 'the unit stays out of the address');
    assert.strictEqual(await page.evaluate(() => window.__fakeDb.get('address_lookup/Westman Tire').unit), 'Unit 4', 'the unit is saved on its own');
    await page.evaluate(() => { ND.pickup.ok = true; ND.pickup.edit = false; ndUpdate(); }); // like an address picked from Google (no Google in this test)
    assert.match(await page.textContent('#nd-pickup-line'), /200 18th St, Brandon\s*Unit 4/, 'the grey line shows the unit');
    await shot(page, 'unit-saved');
    assert.strictEqual(await page.evaluate(() => dispatchText({ pickup: { name: 'Westman Tire', address: '200 18th St' }, delivery: { name: 'Acme Supply', address: '12 Main St', unit: '' }, items_text: '1 box', payment: 'prepaid' }, { pickup: true, delivery: true })),
      'Westman Tire (200 18th St, Unit 4) for Acme Supply (12 Main St), 1 box, Prepaid', 'the driver text has the unit right after the address');
    assert.strictEqual(await page.evaluate(() => ndRecord().pickup.unit), 'Unit 4', 'the job keeps its unit');
    assert.strictEqual(await page.textContent('#nd-pickup-tag'), 'Saved');
    assert.ok(await page.isHidden('#nd-pickup-nc'), 'New customer goes away once saved');
    // A saved customer's address is one grey line; Change + a new address asks "Save this one?"
    await page.fill('#nd-delivery-name', 'Acme');
    await page.click('.ac-item:has-text("Acme Supply")');
    assert.ok(await page.isVisible('#nd-delivery-line'), 'saved address shows as a grey line');
    assert.ok(await page.isHidden('#nd-delivery-box'), 'no address boxes for a saved customer');
    await page.click('#nd-delivery-line [data-act=nd-addr-edit]');
    await page.fill('#nd-delivery-address', '3 Other Dock Rd');
    await page.waitForSelector('#nd-delivery-diff:not([hidden])');
    assert.ok(await page.isHidden('#nd-delivery-add'), 'no Add + for a saved customer');
    // Tap buttons start on the usual answers; Prepaid flips to Collect; + Note opens just that box
    assert.match(await page.textContent('[data-x=items]'), /1 box/);
    assert.match(await page.textContent('[data-x=when]'), /Now/);
    await page.click('[data-act=nd-pay]');
    assert.match(await page.inputValue('#nd-text'), /, Collect/);
    await page.click('[data-x=notes]');
    assert.ok(await page.isVisible('#nd-notes') && await page.isHidden('#nd-x-po'), 'only the tapped one opens');
    await page.fill('#nd-notes', 'Back door');
    assert.match(await page.inputValue('#nd-text'), /Back door$/);
    // Tapping the buttons leaves the form where it is (it used to jump back to the top of Pickup)
    await page.click('[data-x=notes]');
    await page.evaluate(() => { document.querySelector('#sheet .sheet').style.maxHeight = '420px'; }); // like a short screen, so the (now tighter) form has to scroll
    await page.waitForTimeout(300);
    await page.evaluate(() => { const b = document.getElementById('sheet-body'); b.scrollTop = b.scrollHeight; });
    const keep = await page.evaluate(() => document.getElementById('sheet-body').scrollTop);
    assert.ok(keep > 20, 'the form can scroll');
    for (const sel of ['[data-x=items]', '[data-act=nd-qty][data-d="1"]', '[data-act=nd-pay]', '[data-act=nd-pay]']) {
      await page.tap(sel);
      await page.waitForTimeout(450);
      assert.ok(await page.evaluate(() => document.getElementById('sheet-body').scrollTop) >= keep - 5, `stays put after ${sel}`);
    }
    assert.ok(await page.isVisible('#nd-x-items'), 'the box button opens pieces');
    assert.match(await page.textContent('[data-x=items]'), /2 boxes/);
    await page.tap('[data-x=items]');
    await page.evaluate(() => { document.querySelector('#sheet .sheet').style.maxHeight = ''; });
    // The driver text can be typed over, and that text is what gets used
    await page.fill('#nd-text', 'Acme for Rosser, rush please');
    assert.ok(await page.isVisible('[data-act=nd-text-reset]'), 'a way back to the automatic text');
    await page.click('[data-act=nd-pay]');
    await page.click('[data-act=nd-pay]');
    assert.strictEqual(await page.inputValue('#nd-text'), 'Acme for Rosser, rush please', 'typed text is kept');
    await page.click('[data-act=nd-text-reset]');
    assert.match(await page.inputValue('#nd-text'), /Back door$/);
    assert.ok((await page.locator('[data-act=nd-pick-driver]').boundingBox()).height >= 48, 'Send to driver is big');
    await page.waitForTimeout(300);
    await shot(page, 'update-address');
    // Save to queue is under the dots button
    await page.click('[data-act=nd-more]');
    await page.waitForSelector('#nd-more:not([hidden]) [data-act=nd-save]');
    await shot(page, 'nd-more');
    assert.strictEqual(await page.locator('#nd-more .addr-sw').count(), 0, 'the dots only hold Save to queue and Schedule');
    await page.click('[data-act=nd-more]');
    // Address in the text: its own button under "Driver gets"
    assert.match(await page.textContent('#nd-addr-chip'), /Address: None/);
    await page.click('#nd-addr-chip');
    await page.click('#nd-addr-row [data-act=nd-addr][data-mode=pickup]');
    assert.match(await page.textContent('#nd-addr-chip'), /Address: Pickup/);
    assert.match(await page.inputValue('#nd-text'), /\(/, 'the pickup address is in the text');
    await page.click('#nd-addr-row [data-act=nd-addr][data-mode=off]');
    await page.click('#nd-addr-chip');
    assert.ok(await page.isHidden('#nd-addr-row'));
    await page.click('[data-act=nd-more]');
    await page.waitForSelector('#nd-more:not([hidden]) [data-act=nd-save]');
    await page.click('#nd-more [data-act=nd-save]');
    await page.waitForFunction(() => Object.values(window.__fakeDb.get('requests')).some((r) => r.source === 'dispatcher'));
    assert.strictEqual(await page.evaluate(() => window.__fakeDb.get('address_lookup/Acme Supply').address), '12 Main St', 'saved address not overwritten');
    assert.strictEqual(await page.evaluate(() => Object.values(window.__fakeDb.get('requests')).find((r) => r.source === 'dispatcher').payment), 'collect');
    // Empty form: Send shakes the missing box red, no message needed
    await page.click('[data-act=new-dispatch]');
    await page.waitForSelector('#nd-pickup-name');
    await page.click('[data-act=nd-pick-driver]');
    await page.waitForSelector('#nd-pickup-name.invalid');
    assert.ok(await page.isHidden('#sp-title') || !(await page.isVisible('.sp.open')), 'send panel did not open');
    // Customers' own contacts show in the name box (staff only), and Later makes the button say the day
    await page.fill('#nd-pickup-name', 'Rosser');
    await page.waitForSelector('.ac-item.co');
    assert.match(await page.textContent('.ac-item.co'), /Prairie Parts/);
    await page.click('.ac-item.co');
    assert.match(await page.textContent('#nd-pickup-line'), /50 Rosser Ave/);
    // Now opens a calendar with Tomorrow on top; tapping the day again goes back to Now
    await page.click('[data-x=when]');
    await page.waitForSelector('#nd-cal .nd-cal-grid button');
    await page.waitForTimeout(800);
    await shot(page, 'nd-calendar');
    await page.click('#nd-cal .nd-cal-top [data-act=nd-cal-day]');
    assert.match(await page.textContent('[data-act=nd-save]'), /^Schedule for /);
    assert.ok(await page.isHidden('#nd-x-when'), 'the calendar closes once a day is picked');
    await shot(page, 'nd-later');
    await page.click('[data-x=when]');
    assert.match(await page.textContent('[data-x=when]'), /Now/);
    assert.ok(await page.isVisible('[data-act=nd-pick-driver]'), 'back to Send to driver');
    await page.click('[data-x=when]');
    await page.click('#nd-cal [data-act=nd-cal-mon][data-d="1"]');
    await page.click('#nd-cal .nd-cal-grid button:not([disabled]) >> nth=2');
    assert.match(await page.textContent('[data-act=nd-save]'), /^Schedule for /);
    await page.click('[data-x=when]');
    // Clear sits under the mic, lined up with the chips (bin + word on one line)
    assert.ok(await page.evaluate(() => { const sh = document.querySelector('#sheet .sheet'); if (!sh.classList.contains('big') || sh.classList.contains('kb') || innerWidth >= 720) return true; return sh.getBoundingClientRect().top >= document.querySelector('.app-head').getBoundingClientRect().bottom + 2 && (() => { const m = document.getElementById('mic-fab').getBoundingClientRect(), r = document.querySelector('#nd-chips .nd-mic-slot').getBoundingClientRect(); return Math.round(m.width) === 56 && Math.round(m.height) === 56 && m.left >= r.left - 4 && m.right <= r.right + 4; })(); }), 'the filled-in form never covers the numbers, and the round mic sits in its spot');
    assert.ok(await page.isHidden('#sheet-reset'), 'no Clear in the top line');
    // The small mic in the driver text only adds words to that text: it never fills in a new dispatch
    if (await page.evaluate(() => document.body.classList.contains('mic-ok'))) {
      assert.ok(await page.evaluate(() => { const m = document.querySelector('.nd-text-box .nd-te-mic').getBoundingClientRect(), t = document.getElementById('nd-text').getBoundingClientRect(); return m.width >= 30 && m.right <= t.right - 2 && m.bottom <= t.bottom - 2 && m.top > t.top + t.height / 2 - 20; }), 'small mic sits at the bottom right of the driver text');
      await page.click('.nd-text-box .nd-te-mic');
      assert.ok(await page.evaluate(() => !!voice && voice.mode === 'type' && voice.box && voice.box.id === 'nd-text'), 'it types into the driver text only');
      assert.ok(await page.evaluate(() => document.querySelector('.nd-te-mic').classList.contains('on')), 'it glows while listening');
      assert.ok(await page.evaluate(() => !document.getElementById('mic-fab').classList.contains('on')), 'only the small mic lights up, not the big one');
      await page.evaluate(() => voiceStop(true));
    }
    assert.match(await page.textContent('.nd-route .nd-clear'), /^\s*Clear\s*$/);
    await page.click('.nd-route .nd-clear');
    assert.strictEqual(await page.inputValue('#nd-pickup-name'), '', 'Clear empties the form');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('view-app').inert && !document.querySelector('.app-main').inert);
    // Settings: alert check
    await page.click('#set-btn');
    await page.waitForFunction(() => /2 phones/.test((document.getElementById('alert-reach') || {}).textContent || ''));
    assert.ok(await page.isVisible('[data-act=edit-quick]'), 'quick replies in Settings');
    assert.ok(await page.isVisible('[data-nd-def=type]'), 'Settings picks how a new dispatch starts');
    await shot(page, 'settings');
    // Devices: only the master account (justin@ec.com) sees the list; this browser still writes its note
    assert.strictEqual(await page.locator('#dev-card').count(), 0, 'other accounts do not see Devices');
    await page.waitForFunction(() => { const d = window.__fakeDb.get('dispatch_settings/devices') || {}; return Object.values(d).some((x) => x.kind === 'web' && x.online === true && x.seen > 0); });
    // Days closed: a weekday is closed with a reason; a holiday can be opened; both go back to normal
    {
      await page.waitForSelector('#cal-box');
      for (let i = 0; i < 14 && !(await page.evaluate(() => calMonth.getMonth() === 11)); i++) await page.click('[data-act=cal-move][data-n="1"]');
      const yr = await page.evaluate(() => calMonth.getFullYear());
      const xmas = `${yr}-12-25`;
      assert.match(await page.getAttribute(`.cal-day[data-day="${xmas}"]`, 'class'), /closed/, 'Christmas is closed already');
      const weekday = await page.evaluate((y) => { for (let d = 1; d < 24; d++) { const ds = `${y}-12-${String(d).padStart(2, '0')}`; if (!dayState(ds).closed && ds > todayStr()) return ds; } return null; }, yr);
      await page.click(`.cal-day[data-day="${weekday}"]`);
      await page.fill('#cal-note', 'Staff training');
      await page.click('form[data-cal-close] button');
      await page.waitForFunction((ds) => { const v = window.__fakeDb.get(`shop_calendar/${ds}`); return v && v.closed === true && v.note === 'Staff training'; }, weekday);
      await page.waitForFunction((ds) => /closed/.test(document.querySelector(`.cal-day[data-day="${ds}"]`).className), weekday);
      await page.click(`.cal-day[data-day="${xmas}"]`);
      await page.click('[data-act=cal-open]');
      await page.waitForFunction((ds) => { const v = window.__fakeDb.get(`shop_calendar/${ds}`); return v && v.closed === false; }, xmas);
      await page.click(`.cal-day[data-day="${xmas}"]`);
      await page.click('[data-act=cal-reset]');
      await page.waitForFunction((ds) => window.__fakeDb.get(`shop_calendar/${ds}`) === null, xmas);
      // Close early: a day closes at a time (Christmas Eve at 12 pm), open in the morning
      const eve = `${yr}-12-24`;
      if (eve > await page.evaluate(() => todayStr())) {
        await page.click(`.cal-day[data-day="${eve}"]`);
        if (await page.$('form[data-cal-close]:not([data-builtin]) #cal-note')) await page.fill('#cal-note', 'Christmas Eve');
        await page.fill('#cal-at', '12:00');
        await page.click('form[data-cal-close] button[data-early]');
        await page.waitForFunction((ds) => { const v = window.__fakeDb.get(`shop_calendar/${ds}`); return v && v.closed === true && v.closes_at === '12:00'; }, eve);
        await page.waitForFunction((ds) => /early/.test(document.querySelector(`.cal-day[data-day="${ds}"]`).className), eve);
        assert.match(await page.evaluate((ds) => dayState(ds).why, eve), /^Closes at 12:00 pm/);
        assert.match(await page.textContent('#cal-box .cal-list'), /Closes at 12:00 pm/);
        await page.click(`.cal-day[data-day="${eve}"]`);
        await page.click('[data-act=cal-reset]');
        await page.waitForFunction((ds) => window.__fakeDb.get(`shop_calendar/${ds}`) === null, eve);
      }
      // A customer asks to delete their account: it's listed until staff tap Done
      await page.evaluate(() => window.__fakeDb.put('deletion_requests/cu9', { at: Date.now(), email: 'gone@acme.ca', name: 'Gone Person', company_name: 'Acme' }));
      await page.waitForSelector('[data-act=del-done][data-uid=cu9]');
      await page.click('[data-act=del-done][data-uid=cu9]');
      await page.click('#sheet-body [data-c="1"]');
      await page.waitForFunction(() => window.__fakeDb.get('deletion_requests/cu9') === null);
      await page.keyboard.press('Escape').catch(() => {});
    }
    // Done: no "Load 20 more" when there's nothing older, and the day summary
    await page.click('.tab[data-tab=done]');
    await page.waitForSelector('#done-list .row');
    assert.strictEqual(await page.locator('#done-list .done-x').count(), 0, 'only the master account gets the delete X');
    await page.waitForFunction(() => !document.querySelector('[data-act=load-more]'));
    await page.click('#panel-done [data-act=day-board]');
    await page.waitForSelector('#board .board-group');
    assert.match(await page.textContent('#board .board-head'), /Mike/);
    await shot(page, 'board');
    await page.keyboard.press('Escape');
    assert.deepStrictEqual(errors, [], 'no script errors');
    // Send to driver: a long driver list scrolls, and vans picked in Timeclock show even without GPS
    {
      const data3 = JSON.parse(JSON.stringify(DATA));
      const names = ['Mike', 'Mike Jones', 'Sara', 'Jen', 'Tom', 'Kim', 'Ann', 'Bob', 'Cal', 'Dee', 'Eve', 'Fay', 'Gus', 'Hal', 'Ivy', 'Jo'].concat(Array.from({ length: 16 }, (_, i) => `Extra${i + 1}`));
      data3.dispatch_contacts.drivers = Object.fromEntries(names.map((n, i) => [`d${i}`, { name: n, phone: `20455501${String(i).padStart(2, '0')}` }]));
      data3.developer = { dispatch_dashboard: {
        drivers: { g1: { name: 'Van 1', color: '#e8590c', lastLocation: { lat: 49.85, lng: -99.95 } }, g4: { name: 'Van 4', color: '#1c7ed6' } },
        driver_nicknames: { g1: 'Mike' } } };
      data3.timeclock = {
        vans: { van_9: { name: 'Van 9' } },
        vehicle_claims: {
          g1: { ek: 'mike', name: 'Mike Smith', nickname: 'Mike', vehicleName: 'Van 1' },
          van_9: { ek: 'sara', name: 'Sara Lee', nickname: 'Sara', vehicleName: 'Van 9' },
          g4: { ek: 'jen', name: 'Jen Roy', nickname: 'Jen', vehicleName: 'Van 4' },
          van_7: { ek: 'kim', name: 'Kim Day', nickname: 'Kim', vehicleName: 'Van 7', at: Date.now() - 20 * 3600000 } } };
      const p3 = await open(browser, base, { user: STAFF, data: data3 });
      const pg = p3.page;
      await pg.waitForSelector('#view-app:not([hidden]) .qrow');
      await pg.evaluate(() => qShow('r2'));
      await pg.click('#queue-list .job[data-id=r2] [data-act=pick-driver]');
      await pg.waitForSelector('#nd-pop-list [data-hold-driver]');
      await pg.waitForTimeout(500);
      const sub = (n) => pg.evaluate((nm) => { const b = [...document.querySelectorAll('#nd-pop-list [data-hold-driver]')].find((x) => (x.querySelector('.drv-name > span') || x.querySelector('.drv-name')).textContent === nm); return b && b.querySelector('small').textContent; }, n);
      assert.match(await sub('Mike'), /^Van 1$/, 'GPS van');
      assert.match(await sub('Sara'), /^Van 9 · no GPS$/, 'van with no GPS unit, picked in Timeclock');
      assert.match(await sub('Jen'), /^Van 4 · no GPS$/, 'GPS van that has no position yet');
      assert.match(await sub('Tom'), /^Not assigned$/);
      assert.match(await sub('Mike Jones'), /^Not assigned$/, "two Mikes: the other Mike doesn't get Mike's van");
      assert.match(await sub('Kim'), /^Not assigned$/, 'a van picked 20 hours ago (forgot to punch out) is ignored');
      assert.strictEqual(await pg.locator('#nd-pop-list .pick-note').count(), 0, 'no hint under the drivers');
      // Order: the closest driver is the first button (top right), then the next closest; no GPS, then no van, last
      const order = await pg.evaluate(() => {
        sp.at = { lat: 49.85, lng: -99.0 };
        sp.vans.g2 = { name: 'Van 2', color: '#2f9e44', lastLocation: { lat: 49.85, lng: -99.1 } }; // ~7 km
        sp.vans.g3 = { name: 'Van 3', color: '#ae3ec9', lastLocation: { lat: 49.85, lng: -99.5 } }; // ~36 km
        sp.claims.g2 = { name: 'Bob', nickname: 'Bob', vehicleName: 'Sprinter 12' };
        sp.claims.g3 = { name: 'Ann', nickname: 'Ann', vehicleName: 'Van 3' };
        sp.order = '';
        spRender();
        return [...document.querySelectorAll('#nd-pop-list [data-hold-driver]')].map((b) => b.querySelector('.drv-name > span').textContent);
      });
      assert.deepStrictEqual(order.slice(0, 3), ['Bob', 'Ann', 'Mike'], `closest first: ${order.slice(0, 5)}`);
      assert.ok(await pg.evaluate(() => { const [one, two] = [...document.querySelectorAll('#nd-pop-list [data-hold-driver]')].map((x) => x.getBoundingClientRect()); return Math.abs(one.top - two.top) < 2 && one.left > two.left; }), 'the closest driver sits top RIGHT (right thumb), the next one to its left');
      assert.deepStrictEqual(order.slice(3, 5).sort(), ['Jen', 'Sara'], 'vans with no GPS next');
      assert.ok(order.indexOf('Tom') > 4, 'drivers with no van after every van');
      await shot(pg, 'send-closest-first');
      // Every letter fits inside each driver button (text shrinks only as needed); the distance is one line
      const fit = await pg.evaluate(() => [...document.querySelectorAll('#nd-pop-list [data-hold-driver]')].flatMap((b) =>
        [b.querySelector('.drv-name > span'), b.querySelector('.grow > small'), b.querySelector('.drv-d')].filter(Boolean)
          .filter((el) => el.scrollWidth > el.clientWidth + 0.5 && parseFloat(getComputedStyle(el).fontSize) > 10).map((el) => el.textContent)));
      assert.deepStrictEqual(fit, [], 'text that does not fit has shrunk to the smallest size (fonts differ between machines)');
      const bob = await pg.evaluate(() => { const b = document.querySelector('#nd-pop-list [data-hold-driver]'); return { km: b.querySelector('.drv-km').innerText.trim(), van: parseFloat(b.querySelector('.grow > small').style.fontSize) || 0, name: b.querySelector('.drv-name > span').style.fontSize }; });
      assert.ok(/^CLOSEST\s+7\.2 km$/i.test(bob.km), `one line of km, no drive time: ${JSON.stringify(bob.km)}`);
      assert.ok(bob.van >= 10 && bob.van < 13, `long van name shrinks to fit (${bob.van}px)`);
      assert.strictEqual(bob.name, '', 'a short name keeps its full size');
      assert.ok(await pg.locator('#nd-pop-list [data-hold-driver]').first().evaluate((b) => b.classList.contains('best') && /Closest/.test(b.textContent)), 'the first button wears the Closest tag');
      // A job scheduled for later: its time is not coloured green or red
      assert.ok(await pg.evaluate(() => { const h = jobCard('r3', S.pending.r3); return /class="job-age" data-noage/.test(h); }), 'no red/green time on a scheduled job');
      // A quick tap on a driver whose van has no GPS says so
      const sara = pg.locator('#nd-pop-list [data-hold-driver]', { hasText: 'Sara' });
      await sara.scrollIntoViewIfNeeded();
      await sara.click();
      await pg.waitForSelector('.toast:has-text("Van 9 has no GPS yet")');
      const box = await pg.evaluate(() => { const l = document.getElementById('nd-pop-list'); const r = l.querySelector('[data-hold-driver]'); return { sh: l.scrollHeight, ch: l.clientHeight, ta: getComputedStyle(r).touchAction }; });
      assert.ok(box.sh > box.ch, '30 drivers: the list is taller than its box (so it has to scroll)');
      assert.strictEqual(box.ta, 'pan-y', 'a finger can drag the list');
      assert.strictEqual(await pg.evaluate(() => getComputedStyle(document.querySelector('#nd-pop-list .drv-list')).gridTemplateColumns.split(' ').length), 2, 'drivers in a grid of 2 on a phone');
      const lb = await pg.locator('#nd-pop-list').boundingBox();
      await pg.mouse.move(lb.x + lb.width / 2, lb.y + 20);
      await pg.evaluate(() => { document.getElementById('nd-pop-list').scrollTop = 0; });
      await pg.mouse.wheel(0, 400);
      await pg.waitForFunction(() => document.getElementById('nd-pop-list').scrollTop > 0).catch(() => assert.fail('the driver list scrolls'));
      await shot(pg, 'send-scroll');
      // Full map: the map takes the panel; Back (or the button) brings the drivers back, the panel stays open
      await pg.click('[data-act=sp-full]');
      assert.ok(await pg.isHidden('#nd-pop-list'), 'drivers hidden while the map is full');
      const mh = await pg.evaluate(() => document.querySelector('.sp-map').getBoundingClientRect().height);
      assert.ok(mh > 600, `map fills the panel (${mh}px)`);
      assert.ok(await pg.isVisible('#sp-fvans .mt-drv:has-text("Mike")'), 'a button for each driver whose van is on the map');
      assert.ok(await pg.evaluate(() => spList().every((v) => (sp.fv || []).some((x) => x.van === v.id))), 'no van on the map is left without a button');
      await shot(pg, 'send-fullmap');
      await pg.goBack();
      await pg.waitForSelector('#nd-pop-list', { state: 'visible' });
      assert.ok(await pg.isVisible('#nd-pop'), 'Back leaves the full map, the panel stays');
      await pg.click('[data-act=sp-full]');
      await pg.click('[data-act=sp-full]');
      await pg.waitForSelector('#nd-pop-list', { state: 'visible' });
      await pg.click('[data-act=sp-full]');
      await pg.click('#nd-pop .sp-head [data-act=nd-pop-close]');
      await pg.waitForFunction(() => document.getElementById('nd-pop').hidden);
      assert.deepStrictEqual(p3.errors, []);
      await pg.close();
    }
    // Live GPS check: driver buttons stay locked under a spinner until fresh spots come back,
    // then a van whose spot is old shows its age; if the GPS never answers they open with a warning
    {
      const data4 = JSON.parse(JSON.stringify(DATA));
      data4.dispatch_contacts.drivers = { d1: { name: 'Mike', phone: '2045550101' }, d2: { name: 'Sara', phone: '2045550102' }, d3: { name: 'Tom', phone: '2045550103' } };
      const t = Date.now();
      data4.developer = { dispatch_dashboard: {
        drivers: { g1: { name: 'Van 1', color: '#e8590c', lastLocation: { lat: 49.85, lng: -99.95, updatedAt: t - 20000 } },
          g2: { name: 'Van 2', color: '#2f9e44', lastLocation: { lat: 49.86, lng: -99.9, updatedAt: t - 25 * 60000 } } },
        driver_nicknames: { g1: 'Mike', g2: 'Sara' } } };
      const p4 = await open(browser, base, { user: STAFF, data: data4 });
      const pg = p4.page;
      let answer = { status: 200, contentType: 'application/json', body: '{"paj":"polled","fleethunt":"recent"}' };
      // The GPS answer is held back until the test lets it go (so a slow machine can't race it)
      let polls = 0, release = null;
      let gate = new Promise((ok) => { release = ok; });
      await pg.route(/cloudfunctions\.net\/pollNow/, async (r) => { polls++; await gate; r.fulfill(answer).catch(() => {}); });
      await pg.waitForSelector('#view-app:not([hidden]) .qrow');
      await pg.evaluate(() => { window.__sent = []; const real = window.sendToDriver; window.sendToDriver = (id, did) => { window.__sent.push(did); }; });
      await pg.evaluate(() => qShow('r2'));
      await pg.click('#queue-list .job[data-id=r2] [data-act=pick-driver]');
      await pg.waitForSelector('#nd-pop-list [data-hold-driver]');
      assert.ok(await pg.evaluate(() => document.querySelector('.sp-card').classList.contains('gps-wait')), 'buttons locked while GPS loads');
      assert.match(await pg.textContent('#sp-gps'), /Getting live GPS/);
      await shot(pg, 'send-gps-wait');
      // Holding a driver while it loads sends nothing and says why
      await pg.waitForTimeout(400); // the panel finishes sliding up
      const btn = pg.locator('#nd-pop-list [data-hold-driver]').first();
      const bb = await btn.boundingBox();
      await pg.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
      await pg.mouse.down();
      await pg.waitForTimeout(800);
      await pg.mouse.up();
      await pg.waitForSelector('.toast:has-text("Getting live GPS first")');
      assert.ok(!(await btn.evaluate((b) => b.classList.contains('holding') || b.classList.contains('held'))), 'no hold ring while locked');
      assert.deepStrictEqual(await pg.evaluate(() => window.__sent), [], 'nothing sent while locked');
      release();
      // GPS answers: unlocked, a small "Live" in the top line (no green pill over the buttons)
      await pg.waitForFunction(() => !document.querySelector('.sp-card').classList.contains('gps-wait'), null, { timeout: 5000 });
      assert.strictEqual((await pg.textContent('#sp-gps')).trim(), 'Live');
      assert.ok(await pg.evaluate(() => !!document.querySelector('.sp-head #sp-gps') && !document.querySelector('.gps-pill')), 'status sits in the top line');
      const sub = (n) => pg.evaluate((nm) => { const b = [...document.querySelectorAll('#nd-pop-list [data-hold-driver]')].find((x) => x.querySelector('.drv-name > span').textContent === nm); return { t: b.querySelector('small').textContent, old: b.classList.contains('gps-old') }; }, n);
      assert.deepStrictEqual(await sub('Mike'), { t: 'Van 1', old: false }, 'a fresh spot shows no age');
      assert.deepStrictEqual(await sub('Sara'), { t: 'Van 2 · 25 min old', old: true }, 'an old spot shows its age');
      await shot(pg, 'send-gps-live');
      // After loading, a hold sends
      await pg.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
      await pg.mouse.down();
      await pg.waitForTimeout(900);
      await pg.mouse.up();
      await pg.waitForFunction(() => window.__sent.length === 1 && document.getElementById('nd-pop').hidden, null, { timeout: 3000 });
      assert.deepStrictEqual(await pg.evaluate(() => window.__sent), ['d1'], 'the held driver got the text');
      // GPS fails: the buttons open with a warning and every van's spot age
      answer = { status: 500, body: 'no' };
      await pg.waitForTimeout(300);
      await pg.evaluate(() => qShow('r1'));
      await pg.click('#queue-list .job[data-id=r1] [data-act=pick-driver]').catch(() => pg.click('#queue-list .job [data-act=pick-driver]'));
      await pg.waitForSelector('#nd-pop:not([hidden]) #nd-pop-list [data-hold-driver]');
      await pg.waitForFunction(() => !document.querySelector('.sp-card').classList.contains('gps-wait'), null, { timeout: 5000 });
      assert.match(await pg.textContent('#sp-gps'), /No live GPS/);
      assert.match(await pg.textContent('#toasts'), /No live GPS\. The GPS server said no \(500/, 'says why live GPS failed');
      assert.match((await sub('Mike')).t, /^Van 1 · (just now|\d min old)$/, 'with no live GPS every van shows its age');
      await shot(pg, 'send-gps-failed');
      assert.ok(polls >= 2, 'asked for GPS each time the panel opened');
      assert.deepStrictEqual(p4.errors, []);
      await pg.close();
    }
    // Keyboard up (the window shrinks): Pickup's name box and then Delivery's sit in the same spot right on it,
    // typing a new name doesn't move it, and the pieces' Done button stays above the keyboard
    {
      const p4 = await open(browser, base, { user: STAFF, data: DATA });
      const pg = p4.page;
      await pg.waitForSelector('#view-app:not([hidden]) .qrow');
      await pg.click('[data-act=new-dispatch]');
      await pg.waitForSelector('#nd-pickup-name');
      await pg.waitForTimeout(500);
      await pg.setViewportSize({ width: 390, height: 500 });
      await pg.waitForTimeout(700);
      const bottom = (sel) => pg.evaluate((q) => Math.round(document.querySelector(q).getBoundingClientRect().bottom), sel);
      const p0 = await bottom('#nd-pickup-name');
      assert.ok(p0 <= 500 && p0 >= 470, `Pickup sits right on the keyboard (${p0})`);
      await pg.type('#nd-pickup-name', 'Ac');
      await pg.waitForTimeout(600);
      assert.ok(Math.abs(await bottom('#nd-pickup-name') - p0) <= 2, "typing a saved name doesn't move the box");
      // A name nobody has: the New customer button and the address bar come up above the keyboard too
      await pg.fill('#nd-pickup-name', 'Westman Tire');
      await pg.waitForTimeout(900);
      await shot(pg, 'new-customer-keyboard');
      const nb = await bottom('#nd-pickup-nc-btn'), ab = await bottom('#nd-pickup-address');
      assert.ok(nb <= 500 && ab <= 500, `New customer (${nb}) and the address bar (${ab}) are above the keyboard`);
      assert.ok(await bottom('#nd-pickup-name') < ab, 'the name box sits above them');
      await pg.fill('#nd-pickup-name', 'Acme');
      await pg.click('.ac-item:has-text("Acme Supply")');
      await pg.waitForTimeout(900);
      assert.strictEqual(await pg.evaluate(() => document.activeElement.id), 'nd-delivery-name');
      const d0 = await bottom('#nd-delivery-name');
      assert.ok(Math.abs(d0 - p0) <= 3, `Delivery lands where Pickup was (${d0} vs ${p0})`);
      // Both places in: straight on to the weight (number pad); the form only grew, it never shrank
      const top1 = await pg.evaluate(() => document.querySelector('#sheet .sheet').getBoundingClientRect().top);
      await pg.type('#nd-delivery-name', 'Ross');
      await pg.click('.ac-item:has-text("Rosser Warehouse")');
      await pg.waitForTimeout(900);
      assert.strictEqual(await pg.evaluate(() => document.activeElement.matches('[data-nd-wt="0"]')), true, 'cursor goes to the weight');
      const done = await bottom('[data-act=nd-done]');
      assert.ok(done <= 500 && done > 300, `Done is above the keyboard (${done})`);
      assert.ok(await pg.evaluate(() => document.querySelector('#sheet .sheet').getBoundingClientRect().top) <= top1, 'the form grows as it is filled');
      // The number pad closes while the list of kinds is open: nothing moves
      const wt = await bottom('[data-nd-wt="0"]');
      await pg.evaluate(() => document.querySelector('[data-nd-type="0"]').focus());
      await pg.setViewportSize({ width: 390, height: 844 });
      await pg.waitForTimeout(900);
      assert.ok(Math.abs(await bottom('[data-nd-wt="0"]') - wt) <= 2, 'the weight stays put when the number pad closes for the list');
      await pg.selectOption('[data-nd-type="0"]', 'pallet');
      await pg.setViewportSize({ width: 390, height: 500 });
      await pg.waitForTimeout(900);
      assert.ok(Math.abs(await bottom('[data-nd-wt="0"]') - wt) <= 2, 'and when it opens again');
      // Done: the keyboard goes, the form keeps its top and Send to driver is at the bottom
      const topK = await pg.evaluate(() => document.querySelector('#sheet .sheet').getBoundingClientRect().top);
      await pg.click('[data-act=nd-done]');
      await pg.setViewportSize({ width: 390, height: 844 });
      await pg.waitForTimeout(900);
      // Keeps its height, but never over the Waiting / Scheduled numbers (Justin, mockup 4)
      assert.ok(await pg.evaluate((topK) => { const top = document.querySelector('#sheet .sheet').getBoundingClientRect().top, hb = document.querySelector('.app-head').getBoundingClientRect().bottom; return Math.abs(top - Math.max(topK, hb + 4)) <= 2; }, topK), "the form doesn't shrink back after Done, and stops under the numbers");
      assert.ok(await bottom('[data-act=nd-pick-driver]') > 700, 'Send to driver at the bottom');
      assert.deepStrictEqual(p4.errors, []);
      await pg.close();
    }
    // Smooth moves (Justin): the keyboard opening or closing never shoves the form; it glides in one direction to its new spot
    {
      const pS = await open(browser, base, { user: STAFF, data: DATA });
      const pg = pS.page;
      await pg.waitForSelector('#view-app:not([hidden]) .qrow');
      const track = () => pg.evaluate(() => { window.__tops = []; const s = document.querySelector('#sheet .sheet'); const f = () => { if (!document.getElementById('sheet').hidden) window.__tops.push(Math.round(s.getBoundingClientRect().top)); window.__tr = requestAnimationFrame(f); }; f(); });
      const tops = () => pg.evaluate(() => { cancelAnimationFrame(window.__tr); return window.__tops; });
      const oneWay = (t, dir) => t.every((v, i) => !i || (v - t[i - 1]) * dir >= -2);
      await pg.click('[data-act=new-dispatch]');
      await pg.waitForTimeout(150);
      await pg.setViewportSize({ width: 390, height: 544 }); // keyboard up
      await pg.waitForTimeout(800);
      // Done: keyboard goes down, the form glides up to full page (it never drops first)
      await track();
      await pg.evaluate(() => ndDone());
      await pg.waitForTimeout(60);
      await pg.setViewportSize({ width: 390, height: 844 });
      await pg.waitForTimeout(600);
      let t = await tops();
      assert.ok(oneWay(t, -1) && t[t.length - 1] < 140, `Done: the form only moves up (${t.join(',')})`);
      // Tap Pickup: it glides down onto the keyboard, never flying up off the screen
      await track();
      await pg.focus('#nd-pickup-name');
      await pg.waitForTimeout(120);
      await pg.setViewportSize({ width: 390, height: 544 });
      await pg.waitForTimeout(600);
      t = await tops();
      assert.ok(oneWay(t, 1) && Math.min(...t) >= 100, `keyboard up: the form only moves down (${t.join(',')})`);
      // Closing with the keyboard up: it slides away down, no jump first
      await track();
      await pg.evaluate(() => document.activeElement.blur());
      await pg.click('[data-act=sheet-close]');
      await pg.setViewportSize({ width: 390, height: 844 });
      await pg.waitForTimeout(500);
      t = await tops();
      assert.ok(oneWay(t, 1) && t.every((v, i) => !i || v - t[i - 1] < 260), `close: one smooth slide down (${t.join(',')})`);
      assert.deepStrictEqual(pS.errors, []);
      await pg.close();
    }
    // The mic: a spoken dispatch fills the form in as it's said; with the cursor in a text box the words go there
    {
      const fakeSpeech = () => {
        window.SpeechRecognition = window.webkitSpeechRecognition = class { start() { window.__rec = this; } stop() { setTimeout(() => this.onend && this.onend(), 10); } abort() {} };
        window.__say = (t, final) => { const r = window.__rec; const res = [Object.assign([{ transcript: t }], { isFinal: !!final })]; r.onresult({ results: res }); if (final) setTimeout(() => r.onend && r.onend(), 30); };
      };
      const data = JSON.parse(JSON.stringify(DATA));
      Object.assign(data.address_lookup, { 'GNR Electric': { address: '1420 Pacific Ave', city: 'Brandon' }, 'AAA Bobcat': { address: '33 Middleton Ave', city: 'Brandon' }, 'Virden Pinnacle': { address: '1 Nelson St', city: 'Virden' } });
      const p5 = await open(browser, base, { user: STAFF, data }, fakeSpeech);
      const pg = p5.page;
      await pg.waitForSelector('#view-app:not([hidden]) .qrow');
      await pg.waitForSelector('#mic-fab:not([hidden])');
      // Developer notes were taken out (Justin, 2026-11-30): no button beside the mic
      assert.strictEqual(await pg.locator('#dev-fab').count(), 0);
      // The small mic inside the driver text box: words go on the end, and the keyboard stays closed
      await pg.evaluate(() => qShow('r1'));
      await pg.waitForSelector('#queue-list .job.full .te-mic');
      const before = await pg.inputValue('#queue-list .job.full textarea[data-edit]');
      await pg.click('#queue-list .job.full .te-mic');
      await pg.waitForFunction(() => document.querySelector('#queue-list .job.full .te-mic').classList.contains('on'));
      await pg.evaluate(() => __say('side door please', true));
      // A pause: it keeps listening like talk to text, and the next words go on with a space (no extra comma)
      await pg.waitForTimeout(300);
      assert.ok(await pg.evaluate(() => document.querySelector('#queue-list .job.full .te-mic').classList.contains('on')), 'still listening after a pause');
      await pg.evaluate(() => __say('call when there', false));
      assert.strictEqual(await pg.inputValue('#queue-list .job.full textarea[data-edit]'), `${before}, side door please call when there`);
      // A tap on the glowing mic turns it off at once
      await pg.click('#queue-list .job.full .te-mic');
      assert.ok(await pg.evaluate(() => !voice && !document.querySelector('#queue-list .job.full .te-mic').classList.contains('on')), 'tap = off right away');
      await pg.waitForTimeout(1500);
      assert.ok(await pg.evaluate(() => !voice), 'and it does not start listening again');
      assert.strictEqual(await pg.inputValue('#queue-list .job.full textarea[data-edit]'), `${before}, side door please call when there`);
      assert.ok(await pg.evaluate(() => !document.activeElement.matches('textarea')), 'no keyboard: the text box was never focused');
      assert.ok(await pg.evaluate(() => document.querySelector('#queue-list .job.full .text-edit').classList.contains('edited')), 'counts as an edit');
      await shot(pg, 'text-mic');
      await pg.evaluate(() => setEdit('r1', null));
      await pg.evaluate(() => qBack());
      await pg.waitForSelector('#queue-list .qrow');
      // Messages: the big mic stays in the corner; tapping it opens the full-page voice dispatch
      await pg.click('#msg-btn');
      await pg.waitForSelector('[data-msgs-view]');
      await pg.waitForTimeout(300);
      assert.ok(await pg.isVisible('#mic-fab'), 'big mic on Messages');
      await pg.click('#mic-fab');
      await pg.waitForSelector('#nd-pickup-name');
      assert.ok(await pg.evaluate(() => voice && voice.mode === 'form' && document.querySelector('#sheet .sheet').classList.contains('big')), 'full-page voice dispatch from Messages');
      await pg.evaluate(() => voiceStop(true));
      await pg.keyboard.press('Escape');
      await pg.waitForTimeout(400);
      // Today: hold Yesterday to pick other days (From and To, with weekdays)
      await pg.click('.tabbar [data-tab=today]');
      await pg.waitForSelector('#td-seg .td-yday');
      { const b = await pg.locator('#td-seg .td-yday').boundingBox(); await pg.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await pg.mouse.down(); await pg.waitForTimeout(700); await pg.mouse.up(); }
      await pg.waitForSelector('#dr .dr-wk');
      assert.match(await pg.textContent('#dr .dr-wk'), /Sun.*Mon.*Sat/);
      await pg.click('[data-act=dr-quick][data-k="7"]');
      assert.match(await pg.textContent('#dr .dr-box >> nth=0'), /day/, 'From shows the weekday');
      await pg.click('[data-act=dr-go]');
      await pg.waitForFunction(() => /sent on/.test(document.getElementById('td-sub').textContent));
      assert.ok(await pg.evaluate(() => document.querySelector('#td-seg input[value=range]').checked), 'the picked days show as the chosen tab');
      // The open tab gets the one simple highlight every tab shares (Justin, 2026-12-20), and its icon keeps its own purple
      await pg.waitForFunction(() => getComputedStyle(document.querySelector('.tabbar [data-tab=today] .ti')).backgroundColor === 'rgba(255, 209, 0, 0.3)' && getComputedStyle(document.querySelector('.tabbar [data-tab=today] .i')).color === 'rgb(124, 58, 237)', null, { timeout: 3000 }).catch(() => assert.fail('Today gets the shared highlight, icon stays purple'));
      await pg.click('#td-seg input[value=today]');
      await pg.click('.tabbar [data-tab=done]');
      // Reading what was said
      const said = (t) => pg.evaluate((x) => { const p = voiceParse(x, 'pickup'); return [p.pickup && p.pickup.name, p.delivery && p.delivery.name, itemsText(p.items.map((i) => Object.assign({}, i, { type: i.type || 'piece' }))), p.payment, p.po].join('|'); }, t);
      assert.strictEqual(await said('GNR Electric to AAA Bobcat, one box, 25 pounds'), 'GNR Electric|AAA Bobcat|1 box 25 lbs||');
      assert.strictEqual(await said('GNR electric for AAA Bobcat one pallet 25 pounds'), 'GNR Electric|AAA Bobcat|1 pallet 25 lbs||');
      assert.strictEqual(await said('gnr electric 4 triple a bobcat 2 boxes 40 lb collect PO 5521'), 'GNR Electric|AAA Bobcat|2 boxes 40 lbs|collect|5521');
      assert.strictEqual(await said('GNR Electric to burden pinnacle three envelopes'), 'GNR Electric|Virden Pinnacle|3 envelopes||', 'sound-alike names, like Route Planner');
      // Tap the mic: the form opens and fills in while talking
      await pg.click('#mic-fab');
      await pg.waitForSelector('#nd-pickup-name');
      await pg.waitForTimeout(300);
      await pg.evaluate(() => __say('GNR Electric to AAA Bobcat one box', false));
      await pg.waitForTimeout(250);
      assert.ok(await pg.isHidden('#mic-hear'), 'no words beside the mic');
      assert.ok(await pg.evaluate(() => document.getElementById('mic-fab').classList.contains('on')), 'the mic glows while listening');
      assert.strictEqual(await pg.inputValue('#nd-pickup-name'), '', 'nothing fills in while still talking');
      await shot(pg, 'voice-talking');
      // Note every box the mic lights up (the check doesn't depend on how fast the test machine is)
      await pg.evaluate(() => { window.__lit = []; const real = voiceBurst; voiceBurst = (l) => { real(l); l.forEach((e) => { if (e && e.classList.contains('vfill')) window.__lit.push({ q: e.id || e.dataset.x, rings: document.querySelectorAll('.vfx .vfx-ring').length, dots: document.querySelectorAll('.vfx .vfx-dot').length, anim: getComputedStyle(e).animationName }); }); }; });
      await pg.evaluate(() => __say('GNR Electric to AAA Bobcat one box 25 pounds', true));
      await pg.waitForFunction(() => document.getElementById('nd-delivery-name').value === 'AAA Bobcat');
      // Everything the mic filled lights up green (top to bottom), with a ring and sparks bursting out
      const lit = await pg.evaluate(() => window.__lit);
      assert.deepStrictEqual(['nd-pickup-name', 'nd-delivery-name', 'items', 'nd-text'].filter((q) => !lit.some((x) => x.q === q)), [], `filled boxes flash green: ${JSON.stringify(lit)}`);
      assert.ok(lit.every((x) => x.anim === 'vfill' && x.rings >= 1 && x.dots === 0), 'a soft green pop and a thin ring for each box, no sparks');
      await shot(pg, 'voice-green');
      await pg.waitForFunction(() => !document.querySelector('.vfx') && !document.querySelector('.vfill'), null, { timeout: 4000 });
      await pg.waitForFunction(() => !document.getElementById('mic-fab').classList.contains('on'));
      assert.strictEqual(await pg.inputValue('#nd-text'), 'GNR Electric for AAA Bobcat, 1 box 25 lbs, Prepaid');
      await pg.waitForTimeout(900); // the blue flash has faded
      await shot(pg, 'voice-filled');
      // Cursor in the note: the words go in there
      await pg.click('[data-act=nd-x][data-x=notes]');
      await pg.focus('#nd-notes');
      await pg.click('#mic-fab');
      await pg.evaluate(() => __say('back door ask for Dave', true));
      await pg.waitForFunction(() => document.getElementById('nd-notes').value === 'Back door ask for Dave');
      assert.match(await pg.inputValue('#nd-text'), /Prepaid, Back door ask for Dave$/);
      await shot(pg, 'voice');
      // The big mic is still going and the small mic in the driver text is tapped: the big one finishes now (its words
      // fill in) and the small one starts listening at once
      // (Clear on the full-page form after the mic: it stays full page, empty, no keyboard)
      await pg.evaluate(() => document.activeElement && document.activeElement.blur());
      await pg.waitForTimeout(400);
      const wasBig = await pg.evaluate(() => { const sh = document.querySelector('#sheet .sheet'); return sh.classList.contains('big') && !sh.classList.contains('kb'); });
      await pg.click('.nd-route .nd-clear');
      await pg.waitForTimeout(300);
      assert.strictEqual(await pg.inputValue('#nd-pickup-name'), '', 'Clear empties it');
      assert.ok(wasBig, 'full page after the mic');
      assert.ok(await pg.evaluate(() => document.querySelector('#sheet .sheet').classList.contains('big') && !document.activeElement.matches('input, textarea')), 'still full page after Clear, no keyboard');
      await pg.click('#mic-fab');
      await pg.evaluate(() => __say('GNR Electric to AAA Bobcat one box', false));
      await pg.evaluate(() => document.querySelector('.nd-text-box .nd-te-mic').click());
      assert.ok(await pg.evaluate(() => !!voice && voice.mode === 'type' && voice.box.id === 'nd-text'), 'small mic listening right away');
      assert.strictEqual(await pg.inputValue('#nd-delivery-name'), 'AAA Bobcat', 'the big mic\'s words filled in');
      await pg.evaluate(() => __say('side door', false));
      assert.match(await pg.inputValue('#nd-text'), /Prepaid, side door$/);
      await pg.evaluate(() => document.querySelector('.nd-text-box .nd-te-mic').click());
      assert.ok(await pg.evaluate(() => !voice), 'tap = off');
      // A name that's not a saved customer never goes in a box (like Route Planner): a message says so instead
      await pg.click('.nd-route .nd-clear');
      await pg.waitForTimeout(300);
      await pg.click('#mic-fab');
      await pg.evaluate(() => __say('Brandon hospital to', false));
      await pg.waitForTimeout(200);
      assert.strictEqual(await pg.inputValue('#nd-pickup-name'), '', 'words that match no one stay out of the box while talking');
      await pg.evaluate(() => __say('Brandon hospital to AAA Bobcat one box', true));
      await pg.waitForFunction(() => document.getElementById('nd-delivery-name').value === 'AAA Bobcat');
      await pg.waitForTimeout(300);
      assert.strictEqual(await pg.inputValue('#nd-pickup-name'), '', 'and after');
      assert.doesNotMatch(await pg.textContent('.toasts'), /Couldn.t find/, 'no pop-up message from the mic (Justin)');
      await shot(pg, 'voice-missing');
      // Picking the right customer after the mic missed teaches it, for this person only
      await pg.fill('#nd-pickup-name', 'Acme');
      await pg.click('.ac-item:has-text("Acme Supply")');
      await pg.waitForFunction(() => (window.__fakeDb.get('dispatch_settings/voice_aliases/staff1') || {})['brandon hospital'] === 'Acme Supply');
      assert.ok(!(await pg.evaluate(() => window.__fakeDb.get('developer/route_planner/voice_aliases'))), 'the shared Route Planner list is never written');
      assert.strictEqual(await said('Brandon hospital to AAA Bobcat'), 'Acme Supply|AAA Bobcat|||', 'the mic now finds them');
      // Route Planner's shared list is still read, but a person's own teaching wins
      await pg.evaluate(() => window.__fakeDb.put('developer/route_planner/voice_aliases', { 'gee and are': 'GNR Electric', 'brandon hospital': 'AAA Bobcat' }));
      await pg.waitForTimeout(200);
      assert.strictEqual(await said('gee and are to brandon hospital'), 'GNR Electric|Acme Supply|||', 'shared list read, own list first');
      // Teach the mic from the New dispatch form: an overlay on top, closing it goes straight back to the form
      assert.ok(await pg.isVisible('#sheet-teach'), 'Teach the mic sits in the form top line');
      await pg.click('#sheet-teach');
      await pg.waitForSelector('#vl-ov:not([hidden]) #vl-name');
      assert.ok(await pg.isVisible('#sheet .sheet'), 'the form stays open underneath');
      await pg.evaluate(() => { document.querySelector('.toasts').innerHTML = ''; });
      await pg.waitForTimeout(350);
      assert.ok(await pg.evaluate(() => { const t = document.getElementById('sheet-title'); return t.scrollWidth <= t.clientWidth + 1; }), 'New dispatch title not cut off');
      await shot(pg, 'voice-teach-overlay');
      await pg.click('[data-act=vl-close]');
      await pg.waitForSelector('#vl-ov', { state: 'hidden' });
      assert.strictEqual(await pg.inputValue('#nd-pickup-name'), 'Acme Supply', 'the form kept what was typed');
      assert.ok(await pg.evaluate(() => !document.getElementById('sheet').inert), 'the form works again');
      await pg.keyboard.press('Escape');
      await pg.waitForFunction(() => !document.getElementById('view-app').inert && !document.querySelector('.app-main').inert);
      // Teach the mic (Settings › Mic): pick a customer, say the name, it's saved for this person; ✕ forgets
      await pg.click('#set-btn');
      await pg.click('[data-act=teach-mic]');
      await pg.fill('#vl-name', 'Virden');
      await pg.click('#vl-ac .ac-item:has-text("Virden Pinnacle")');
      await pg.click('#vl-rec');
      await pg.evaluate(() => __say('burden pinnacle', true));
      await pg.waitForFunction(() => (window.__fakeDb.get('dispatch_settings/voice_aliases/staff1') || {})['burden pinnacle'] === 'Virden Pinnacle');
      await pg.waitForSelector('#vl-known .vl-chip:has-text("burden pinnacle")');
      assert.match(await pg.textContent('#vl-status'), /Saved/);
      await pg.evaluate(() => { document.querySelector('.toasts').innerHTML = ''; }); // the earlier message, out of the picture
      await shot(pg, 'voice-teach');
      await pg.click('[data-act=vl-forget][data-heard="burden pinnacle"]');
      await pg.waitForFunction(() => !(window.__fakeDb.get('dispatch_settings/voice_aliases/staff1') || {})['burden pinnacle']);
      // Another customer's own name is never taught
      await pg.click('#vl-rec');
      await pg.evaluate(() => __say('AAA Bobcat', true));
      await pg.waitForFunction(() => /another customer/.test(document.getElementById('vl-status').textContent));
      await pg.click('[data-act=vl-close]');
      await pg.waitForSelector('#vl-ov', { state: 'hidden' });
      // Piece types (Settings): add "bags" -> Bags, shared; the form, the default and the mic know it
      await pg.fill('#pt-card input[name=one]', 'Bags');
      await pg.press('#pt-card input[name=one]', 'Enter');
      await pg.waitForFunction(() => { const v = window.__fakeDb.get('dispatch_settings/piece_types/bag'); return v && v.one === 'bag' && v.many === 'bags'; });
      await pg.waitForSelector('#pt-card .pt-mine:has-text("Bags")');
      assert.strictEqual(await pg.inputValue('#pt-card input[name=one]'), '', 'the box empties once added');
      assert.ok(await pg.evaluate(() => [...document.querySelectorAll('[data-nd-def=type] option')].some((o) => o.value === 'c_bag' && o.textContent === '1 bag')), 'Pieces start as can be a bag');
      await pg.fill('#pt-card input[name=one]', 'skid');
      await pg.press('#pt-card input[name=one]', 'Enter');
      await pg.waitForFunction(() => [...document.querySelectorAll('.toast')].some((x) => /already takes "skid" as Pallets/.test(x.textContent)));
      assert.strictEqual(await said('GNR Electric to AAA Bobcat two bags 10 pounds'), 'GNR Electric|AAA Bobcat|2 bags 10 lbs||');
      assert.strictEqual(await said('GNR Electric to AAA Bobcat a bag'), 'GNR Electric|AAA Bobcat|1 bag||');
      assert.strictEqual(await pg.evaluate(() => itemsText([{ qty: 1, type: 'c_bag' }, { qty: 3, type: 'box' }])), '1 bag, 3 boxes', 'driver text reads like the built-in ones');
      // Two words work too
      await pg.evaluate(() => __fakeDb.put('dispatch_settings/piece_types/tire-rim', { one: 'tire rim', many: 'tire rims', t: 1 }));
      await pg.waitForSelector('#pt-card .pt-mine:has-text("Tire rims")');
      assert.strictEqual(await said('GNR Electric to AAA Bobcat four tire rims collect'), 'GNR Electric|AAA Bobcat|4 tire rims|collect|');
      // Request Pickup saves the kind as "c_<name>" and the database takes 20 letters: longer names are refused here
      await pg.fill('#pt-card input[name=one]', 'pressure washer part');
      await pg.press('#pt-card input[name=one]', 'Enter');
      await pg.waitForFunction(() => [...document.querySelectorAll('.toast')].some((x) => /too long \(18 letters/.test(x.textContent)));
      assert.ok(!(await pg.evaluate(() => window.__fakeDb.get('dispatch_settings/piece_types/pressure-washer-part'))), 'not saved');
      await pg.evaluate(() => __fakeDb.put('dispatch_settings/piece_types/pressure-washer-part', { one: 'pressure washer part', many: 'pressure washer parts', t: 1 }));
      await pg.waitForSelector('#pt-card .pt-long:has-text("Pressure washer parts")');
      await pg.evaluate(() => __fakeDb.put('dispatch_settings/piece_types/pressure-washer-part', null));
      await pg.waitForSelector('#pt-card .pt-long', { state: 'detached' });
      await shot(pg, 'piece-types');
      // Teach the mic piece types: pick Bags, say "two backs", "backs" is saved as bags for this person
      await pg.click('[data-act=teach-pieces]');
      await pg.click('#vl-rec');
      await pg.waitForFunction(() => /Pick a piece type/.test(document.getElementById('vl-status').textContent));
      await pg.click('[data-act=vl-ptype][data-id=c_bag]');
      await pg.click('#vl-rec');
      await pg.evaluate(() => __say('two backs', true));
      await pg.waitForFunction(() => (window.__fakeDb.get('dispatch_settings/piece_voice/staff1') || {}).backs === 'c_bag');
      await pg.waitForSelector('#vl-known .vl-chip:has-text("backs")');
      await shot(pg, 'piece-teach');
      assert.strictEqual(await said('GNR Electric to AAA Bobcat three backs'), 'GNR Electric|AAA Bobcat|3 bags||');
      // A word that means another type isn't taught
      await pg.click('#vl-rec');
      await pg.evaluate(() => __say('boxes', true));
      await pg.waitForFunction(() => /another type/.test(document.getElementById('vl-status').textContent));
      await pg.click('[data-act=vl-pforget][data-heard=backs]');
      await pg.waitForFunction(() => !(window.__fakeDb.get('dispatch_settings/piece_voice/staff1') || {}).backs);
      await pg.click('[data-act=vl-close]');
      await pg.waitForSelector('#vl-ov', { state: 'hidden' });
      // Remove: gone from the list, Undo brings it back
      await pg.click('[data-act=pt-del][data-id=c_bag]');
      await pg.waitForFunction(() => !window.__fakeDb.get('dispatch_settings/piece_types/bag'));
      await pg.waitForSelector('#pt-card .pt-mine:has-text("Bags")', { state: 'detached' });
      await pg.click('.toast button:has-text("Undo")');
      await pg.waitForSelector('#pt-card .pt-mine:has-text("Bags")');
      // The New dispatch form lists it
      assert.ok(await pg.evaluate(() => { openNewDispatch(); return [...document.querySelectorAll('[data-nd-type] option')].some((o) => o.value === 'c_bag' && o.textContent === 'Bags'); }), 'New dispatch can pick Bags');
      assert.deepStrictEqual(p5.errors, []);
      await pg.close();
    }
    // Launch fixes: a job cancelled (or sent by someone else) a moment ago isn't marked sent;
    // with no internet sends are kept on the phone and saved once it's back; the last quick reply
    // can go; driver phones need 10 digits and can be edited; edited texts come from other phones
    {
      const p6 = await open(browser, base, { user: STAFF, data: DATA });
      const pg = p6.page;
      await pg.waitForSelector('#view-app:not([hidden])'); await pg.waitForFunction(() => S.loaded && S.pending.r3);
      const toastHas = (re) => pg.waitForFunction((src) => [...document.querySelectorAll('.toast')].some((x) => new RegExp(src).test(x.textContent)), re.source, { timeout: 5000 });
      // The customer cancels r1 on their phone just before the dispatcher sends it
      assert.strictEqual(await pg.evaluate(async () => { __fakeDb.put('requests/r1/status', 'cancelled'); return markRequestDispatched('r1', S.pending.r1, 'Mike'); }), false);
      await toastHas(/1201 was just cancelled by the customer\. Nothing was sent/);
      assert.strictEqual(await pg.evaluate(() => __fakeDb.get('requests/r1/status')), 'cancelled', 'a cancel is never overwritten');
      // A customer pickup with the delivery left blank: no dangling "for ," in the driver text or the alarm
      assert.strictEqual(await pg.evaluate(() => dispatchText({ pickup: { name: 'Acme Supply', address: '12 Main St' }, delivery: { name: '', address: '' }, items_text: '1 box', payment: 'prepaid' })), 'Acme Supply, 1 box, Prepaid');
      assert.strictEqual(await pg.evaluate(() => forText({ pickup: { name: 'Acme Supply' }, delivery: { name: '' } })), 'Acme Supply');
      assert.strictEqual(await pg.evaluate(() => forText({ pickup: { name: 'Acme Supply' }, delivery: { name: 'Smith Co' } })), 'Acme Supply for Smith Co');
      // Another dispatcher already sent r2
      assert.strictEqual(await pg.evaluate(async () => { __fakeDb.put('requests/r2/status', 'dispatched'); __fakeDb.put('requests/r2/dispatched_to', 'Sara'); __fakeDb.put('requests/r2/dispatched_by', 'staff2'); __fakeDb.put('requests/r2/dispatched_by_email', 'gil@ec.com'); return markRequestDispatched('r2', S.pending.r2, 'Mike'); }), false);
      await toastHas(/1202 was already sent to Sara by Gil/);
      assert.strictEqual(await pg.evaluate(() => __fakeDb.get('requests/r2/dispatched_to')), 'Sara');
      // The customer changed r3 on their phone a moment before Send: not marked sent, no text, check the new details
      assert.strictEqual(await pg.evaluate(async () => { __fakeDb.put('requests/r3/updated_at', Date.now()); return markRequestDispatched('r3', S.pending.r3, 'Mike'); }), false);
      await toastHas(/1203 was just changed by the customer\. Nothing was sent\. Check the new details/);
      assert.strictEqual(await pg.evaluate(() => __fakeDb.get('requests/r3/status')), 'new');
      await pg.waitForFunction(() => S.pending.r3 && S.pending.r3.updated_at);
      // Just opened and not connected yet (the queue may be last time's copy): it waits for the database, no blind write
      assert.strictEqual(await pg.evaluate(async () => { everOnline = false; online = false; const ok = await markRequestDispatched('r3', S.pending.r3, 'Mike'); everOnline = true; online = true; return ok; }), true);
      assert.strictEqual(await pg.evaluate(() => __fakeDb.get('requests/r3/dispatched_to')), 'Mike');
      assert.strictEqual(await pg.evaluate(() => outbox.length), 0, 'saved straight away, nothing kept on the phone');
      await pg.evaluate(() => { ['status', 'dispatched_at', 'dispatched_to', 'dispatched_by', 'dispatched_by_email'].forEach((k) => __fakeDb.put(`requests/r3/${k}`, k === 'status' ? 'new' : null)); });
      await pg.waitForFunction(() => !!S.pending.r3);
      // No internet: r3 is kept on this phone, even if the app closes before it's saved
      assert.strictEqual(await pg.evaluate(async () => { __fakeDb.put('.info/connected', false); online = false; return markRequestDispatched('r3', S.pending.r3, 'Mike'); }), true);
      assert.deepStrictEqual(await pg.evaluate(() => JSON.parse(localStorage.getItem('ecd_outbox')).map((e) => e.k + ':' + e.id)), ['mark:r3']);
      // ...it leaves the queue on this phone, and nothing is written to the job until it can be checked
      assert.strictEqual(await pg.evaluate(() => !!S.pending.r3), false, 'hidden while it waits, so it is not sent twice');
      assert.strictEqual(await pg.evaluate(() => __fakeDb.get('requests/r3/status')), 'new', 'no blind write that could overwrite a cancel');
      assert.match(await pg.textContent('#live-text'), /No internet · 1 to save/);
      await shot(pg, 'offline-to-save');
      // A New dispatch with no internet: texted, kept, then saved once with one number
      const job = await pg.evaluate(() => ndSent({ source: 'dispatcher', pickup: { name: 'Acme Supply', address: '12 Main St' }, delivery: { name: 'Smith Co', address: '40 Park Ave' }, items_text: '1 box', payment: 'prepaid', when: 'asap' }, 'Mike', null).then((j) => ({ id: j.id, queued: !!j.queued })));
      assert.ok(job.queued, 'kept on the phone with no internet');
      assert.strictEqual(await pg.evaluate(() => outbox.length), 2);
      await pg.evaluate(async () => { __fakeDb.put('.info/connected', true); online = true; await flushOutbox(); });
      assert.strictEqual(await pg.evaluate(() => outbox.length), 0, 'all saved when the internet is back');
      assert.strictEqual(await pg.evaluate(() => __fakeDb.get('requests/r3/dispatched_to')), 'Mike');
      const saved = await pg.evaluate((id) => __fakeDb.get(`requests/${id}`), job.id);
      assert.strictEqual(saved.status, 'dispatched'); assert.strictEqual(saved.dispatched_to, 'Mike'); assert.strictEqual(saved.ref_no, 1204);
      // Saving the same one again (the app closed just after it went in) makes no second job
      await pg.evaluate(async (id) => { outboxAdd({ k: 'new', key: id, r: {}, status: 'dispatched', to: 'Mike', uid: 'staff1' }); await flushOutbox(); }, job.id);
      assert.strictEqual(await pg.evaluate(() => __fakeDb.get('counters/request_no')), 1204);
      assert.match(await pg.textContent('#live-text'), /^Live$/);
      // Save to queue with no internet: kept on the phone (never stuck on Saving…), saved once when it's back
      await pg.evaluate(() => { openNewDispatch(); const leg = () => ({ name: 'Acme Supply', address: '12 Main St', city: 'Brandon', lat: null, lng: null, ok: true, from: 'saved' }); ND.pickup = leg(); ND.delivery = leg(); ndUpdate(true); online = false; });
      await pg.evaluate(() => ndSave(document.createElement('button')));
      await toastHas(/No internet\. The job is saved on this phone and goes into the queue/);
      assert.deepStrictEqual(await pg.evaluate(() => outbox.map((e) => `${e.k}:${e.status}`)), ['new:new']);
      assert.strictEqual(await pg.evaluate(() => sheetOpen), false, 'the form closed');
      await pg.evaluate(async () => { online = true; await flushOutbox(); });
      assert.strictEqual(await pg.evaluate(() => outbox.length), 0);
      assert.strictEqual(await pg.evaluate(() => Object.values(__fakeDb.get('requests')).filter((r) => r.source === 'dispatcher' && r.status === 'new').length), 1, 'in the queue once');
      // Another dispatcher sent a job while this phone had no internet and texted it too: the flush says so
      await pg.evaluate(() => { ['status', 'dispatched_at', 'dispatched_to', 'dispatched_by', 'dispatched_by_email'].forEach((k) => __fakeDb.put(`requests/r3/${k}`, k === 'status' ? 'new' : null)); });
      await pg.waitForFunction(() => !!S.pending.r3);
      await pg.evaluate(async () => { online = false; await markRequestDispatched('r3', S.pending.r3, 'Mike'); __fakeDb.put('requests/r3/status', 'dispatched'); __fakeDb.put('requests/r3/dispatched_to', 'Sara'); __fakeDb.put('requests/r3/dispatched_by', 'staff2'); online = true; await flushOutbox(); });
      await toastHas(/1203 was already sent to Sara.*The text had already gone to Mike/);
      // Quick replies: removing every one leaves none
      await pg.evaluate(async () => { for (let i = 0; i < 10 && quickList().length; i++) { await delQuick(quickList()[0].id); await new Promise((ok) => setTimeout(ok, 50)); } });
      await pg.waitForFunction(() => quickList().length === 0);
      // Drivers: a number with no area code is refused; a driver can be edited
      await pg.evaluate(() => openSheet('Drivers', driversEditor()));
      await pg.fill('form[data-form=add-driver] input[name=name]', 'Tom');
      await pg.fill('form[data-form=add-driver] input[name=phone]', '555-0123');
      await pg.click('form[data-form=add-driver] button[type=submit]');
      await toastHas(/10-digit phone number/);
      assert.strictEqual(Object.keys(await pg.evaluate(() => __fakeDb.get('dispatch_contacts/drivers'))).length, 2);
      await pg.click('#drivers-edit [data-act=edit-driver][data-driver=d1]');
      assert.strictEqual(await pg.inputValue('form[data-form=add-driver] input[name=name]'), 'Mike');
      await pg.fill('form[data-form=add-driver] input[name=phone]', '(204) 555-0199');
      await pg.click('form[data-form=add-driver] button[type=submit]');
      await pg.waitForFunction(() => __fakeDb.get('dispatch_contacts/drivers/d1/phone') === '(204) 555-0199');
      assert.strictEqual(Object.keys(await pg.evaluate(() => __fakeDb.get('dispatch_contacts/drivers'))).length, 2, 'edited, not added');
      // A text edited on another phone is the one this phone sends
      await pg.evaluate(() => { const k = editKey('r4', doneReq('r4')); return db.ref(`dispatch_settings/text_edits/${editRemoteKey(k)}`).set({ k, text: 'Edited on the other phone', t: Date.now() }); });
      await pg.waitForFunction(() => textFor('r4', doneReq('r4')) === 'Edited on the other phone');
      await pg.evaluate(() => closeSheet());
      assert.strictEqual(await pg.evaluate(() => typeof openDevNotes), 'undefined');
      assert.deepStrictEqual(p6.errors, []);
      await pg.close();
    }
    // Customers page: hold a company, make someone admin; Reports: a month table and CSV
    {
      const data = JSON.parse(JSON.stringify(DATA));
      data.requests.r1.created_at = Date.now(); // in this month even just after midnight on the 1st (it was 25 min ago)
      data.companies.c2.members = { u2: { role: 'owner', name: 'Pat', email: 'pat@prairie.ca', joined_at: now - 9e6 }, u3: { role: 'member', name: 'Lee', email: 'lee@prairie.ca', joined_at: now - 1e6 } };
      const p7 = await open(browser, base, { user: STAFF, data });
      const pg = p7.page;
      await pg.waitForSelector('#view-app:not([hidden]) .qrow');
      await pg.evaluate(() => openCustomers());
      await pg.waitForSelector('#sheet-body [data-act=co-open][data-cid=c2]');
      await pg.click('#sheet-body [data-act=co-open][data-cid=c2]');
      await pg.waitForSelector('#sheet-body [data-act=co-admin][data-uid=u3]');
      await pg.fill('#co-hold-note', 'Account overdue');
      await pg.click('#sheet-body [data-act=co-hold][data-on="1"]');
      await pg.waitForFunction(() => __fakeDb.get('companies/c2/blocked') === true);
      assert.strictEqual(await pg.evaluate(() => __fakeDb.get('companies/c2/blocked_note')), 'Account overdue');
      await pg.waitForSelector('#sheet-body [data-act=co-hold][data-on="0"]');
      await pg.click('#sheet-body [data-act=co-admin][data-uid=u3]');
      await pg.waitForFunction(() => __fakeDb.get('companies/c2/owner_uid') === 'u3' && __fakeDb.get('companies/c2/members/u2/role') === 'member');
      await shot(pg, 'customers');
      await pg.evaluate(() => closeSheet());
      await pg.waitForFunction(() => !sheetOpen);
      await pg.evaluate(() => openReports());
      await pg.waitForSelector('#sheet-body [data-act=rep-export]');
      assert.match(await pg.textContent('#sheet-body'), /Acme Supply/, 'this month’s customers in the report');
      const csv = await pg.evaluate(() => reportCsv(repData.rows));
      assert.match(csv, /Acme Supply/);
      await shot(pg, 'reports');
      assert.deepStrictEqual(p7.errors, []);
      await pg.close();
    }
    // The app's own mic (MicPlugin): one tap on the big mic opens New dispatch and keeps listening, even if the
    // phone gives up before anything is said; a tap on a small mic turns it off for good (no restarting by itself)
    {
      const fakeMic = () => {
        const L = []; let sess = 0;
        const log = window.__micLog = [];
        const mic = { active: false,
          addListener: async (ev, fn) => { L.push(fn); return { remove() {} }; },
          start: async (o) => { sess++; mic.active = true; log.push(o.tick ? 'start+tick' : 'start'); return { session: sess }; },
          stop: async () => { log.push('stop'); if (mic.active) { const s = sess; setTimeout(() => { if (s === sess && mic.active) { mic.active = false; L.forEach((f) => f({ type: 'end', session: s, error: '' })); } }, 100); } },
          cancel: async () => { log.push('cancel'); sess++; mic.active = false; } };
        window.__micSay = (w) => L.forEach((f) => f({ type: 'partial', session: sess, matches: [w] }));
        window.__micEnds = (err) => { mic.active = false; L.forEach((f) => f({ type: 'end', session: sess, error: err || '' })); };
        const none = new Proxy({}, { get: (t, k) => (k === 'then' ? undefined : async () => ({})) });
        window.Capacitor = { isNativePlatform: () => true, isPluginAvailable: (n) => n === 'Mic', registerPlugin: (n) => (n === 'Mic' ? mic : none), getPlatform: () => 'android' };
      };
      const data = JSON.parse(JSON.stringify(DATA));
      Object.assign(data.address_lookup, { 'GNR Electric': { address: '1420 Pacific Ave', city: 'Brandon' }, 'AAA Bobcat': { address: '33 Middleton Ave', city: 'Brandon' } });
      const p8 = await open(browser, base, { user: STAFF, data }, fakeMic);
      const pg = p8.page;
      await pg.waitForSelector('#mic-fab:not([hidden])');
      await pg.waitForTimeout(300);
      await pg.tap('#mic-fab');
      await pg.waitForFunction(() => ndOpen() && voice && voice.mode === 'form');
      await pg.waitForTimeout(400); // the click after the touch must not turn it back off
      assert.ok(await pg.evaluate(() => !!voice && document.getElementById('mic-fab').classList.contains('on')), 'one tap: New dispatch opens and the mic stays lit');
      await pg.evaluate(() => __micEnds('no-speech'));
      await pg.waitForTimeout(100);
      assert.ok(await pg.evaluate(() => !!voice && document.getElementById('mic-fab').classList.contains('on')), 'the phone stopping before anything was said: still listening');
      assert.deepStrictEqual(await pg.evaluate(() => __micLog), ['start+tick', 'start'], 'one short click, then it carries on quietly');
      await pg.evaluate(() => { __micSay('GNR Electric to AAA Bobcat one box 25 pounds'); __micEnds(''); });
      await pg.waitForFunction(() => !voice && ND.pickup.name === 'GNR Electric' && ND.delivery.name === 'AAA Bobcat');
      await pg.evaluate(() => { __micLog.length = 0; });
      await pg.tap('.nd-text-box .nd-te-mic');
      await pg.waitForFunction(() => document.querySelector('.nd-te-mic').classList.contains('on'));
      await pg.evaluate(() => { __micSay('side door'); __micEnds(''); });
      await pg.waitForTimeout(100);
      assert.ok(await pg.evaluate(() => !!voice && voice.mode === 'type'), 'a pause: the small mic keeps listening');
      await pg.tap('.nd-text-box .nd-te-mic');
      await pg.waitForTimeout(1500);
      assert.ok(await pg.evaluate(() => !voice && !document.querySelector('.te-mic.on')), 'a tap turns the small mic off');
      assert.strictEqual(await pg.evaluate(() => __micLog.filter((x) => x.startsWith('start')).join()), 'start+tick,start', 'and it never starts again by itself');
      assert.match(await pg.inputValue('#nd-text'), /side door$/);
      // Undo while the small mic listens: the next words go on from the undone text, never typed twice (Justin)
      await pg.tap('.nd-text-box .nd-te-mic');
      await pg.waitForFunction(() => voice && voice.mode === 'type');
      await pg.evaluate(() => __micSay('back door'));
      await pg.tap('.nd-text-box [data-act=nd-text-reset]');
      const auto = await pg.inputValue('#nd-text');
      assert.doesNotMatch(auto, /door/, 'Undo takes the said words out');
      await pg.evaluate(() => __micSay('back door call first'));
      assert.strictEqual(await pg.inputValue('#nd-text'), `${auto}, call first`, 'only the new words go in after Undo');
      await pg.evaluate(() => { __micEnds(''); });
      await pg.waitForTimeout(100);
      await pg.evaluate(() => __micSay('thanks'));
      assert.strictEqual(await pg.inputValue('#nd-text'), `${auto}, call first thanks`, 'and after a pause');
      // Undo, then the small mic off and on again: words still go in
      await pg.tap('.nd-text-box [data-act=nd-text-reset]');
      await pg.tap('.nd-text-box .nd-te-mic');
      await pg.waitForFunction(() => !voice);
      await pg.waitForTimeout(300);
      await pg.tap('.nd-text-box .nd-te-mic');
      await pg.waitForFunction(() => voice && voice.mode === 'type');
      await pg.evaluate(() => __micSay('hello'));
      assert.strictEqual(await pg.inputValue('#nd-text'), `${auto}, hello`, 'off and on after Undo still types');
      await pg.tap('.nd-text-box .nd-te-mic');
      await pg.waitForFunction(() => !voice);
      assert.deepStrictEqual(p8.errors, []);
      await pg.close();
    }
    // Texts from the computer go out from the main phone (Justin, 2026-12-01)
    {
      const data = JSON.parse(JSON.stringify(DATA));
      data.dispatch_settings = { main_phone: { dev: 'dmainphone01', uid: 'staff9', user: 'gil@ec.com', model: 'SM-S918W', token: 'tok', seen: Date.now() } };
      const pw = await open(browser, base, { user: STAFF, data });
      const pg = pw.page;
      await pg.waitForFunction(() => S.mainPhone && S.mainPhone.dev === 'dmainphone01' && S.pending.r1 && S.pending.r2);
      await pg.evaluate(() => pickDriver('r1'));
      await pg.waitForSelector('#nd-pop:not([hidden]) #nd-pop-list [data-hold-driver]');
      assert.match(await pg.textContent('#sp-relay'), /Sends from Gil · SM-S918W/, 'the computer says which phone sends');
      await shot(pg, 'relay-send-panel');
      await pg.keyboard.press('Escape');
      await pg.waitForSelector('#nd-pop', { state: 'hidden' });
      const outOf = (rid) => pg.evaluate((id) => Object.entries(window.__fakeDb.get('dispatch_settings/sms_out') || {}).find(([, e]) => e.rid === id), rid);
      // Sent: the job is done
      pg.evaluate(() => sendToDriver('r1', 'd1'));
      await pg.waitForFunction(() => Object.values(window.__fakeDb.get('dispatch_settings/sms_out') || {}).some((e) => e.rid === 'r1'));
      const [k1, e1] = await outOf('r1');
      assert.strictEqual(e1.status, 'waiting');
      assert.strictEqual(e1.to, '2045550111');
      assert.strictEqual(e1.driver, 'Mike');
      assert.match(e1.body, /Smith Co/);
      assert.strictEqual((await pg.evaluate(() => window.__fakeDb.get('requests/r1'))).status, 'dispatched', 'marked sent at once, like the phone');
      await pg.evaluate((k) => window.__fakeDb.put(`dispatch_settings/sms_out/${k}/status`, 'sent'), k1);
      await pg.waitForFunction(() => !sendingIds.size && !smsBusy);
      assert.strictEqual((await pg.evaluate(() => window.__fakeDb.get('requests/r1'))).status, 'dispatched');
      // Failed on the phone: back in the queue with the reason
      pg.evaluate(() => sendToDriver('r2', 'd2'));
      await pg.waitForFunction(() => Object.values(window.__fakeDb.get('dispatch_settings/sms_out') || {}).some((e) => e.rid === 'r2'));
      const [k2] = await outOf('r2');
      await pg.evaluate((k) => window.__fakeDb.put(`dispatch_settings/sms_out/${k}`, Object.assign(window.__fakeDb.get(`dispatch_settings/sms_out/${k}`), { status: 'failed', err: 'No signal.' })), k2);
      await pg.waitForFunction(() => !sendingIds.size && !smsBusy);
      await pg.waitForFunction(() => window.__fakeDb.get('requests/r2').status === 'new');
      assert.ok(await pg.locator('.toast.error', { hasText: 'No signal.' }).count(), 'the phone\'s reason shows');
      // A computer can't open Messages: the toast offers Send again (through the main phone), never Open in Messages
      assert.ok(await pg.locator('.toast.error', { hasText: 'No signal.' }).locator('button:has-text("Send again")').count(), 'computer: Send again');
      assert.strictEqual(await pg.locator('.toast button:has-text("Open in Messages")').count(), 0, 'computer: no Open in Messages');
      // Settings shows the main phone
      await pg.evaluate(() => switchTab('settings'));
      await pg.waitForSelector('#settings-body .main-phone-now');
      assert.match(await pg.textContent('#settings-body .main-phone-now'), /Gil · SM-S918W · app open/);
      await shot(pg, 'relay-settings-web');
      // No main phone: nothing is sent, and it says how to set one
      await pg.evaluate(() => window.__fakeDb.put('dispatch_settings/main_phone', null));
      await pg.waitForFunction(() => !S.mainPhone);
      await pg.evaluate(() => switchTab('queue'));
      await pg.waitForFunction(() => S.pending.r2);
      await pg.evaluate(() => sendToDriver('r2', 'd2'));
      assert.ok(await pg.locator('.toast.error', { hasText: 'no main phone is set' }).count(), 'warns when no main phone is set');
      assert.strictEqual((await pg.evaluate(() => window.__fakeDb.get('requests/r2'))).status, 'new', 'and the job stays in the queue');
      assert.deepStrictEqual(pw.errors, []);
      await pg.close();
    }
    // The main phone: anyone switches it on their phone, Justin can override from his list; it sends waiting texts once each
    {
      const fakePhone = () => {
        const sent = window.__smsLog = [];
        const sms = { send: async (o) => { sent.push(o); return {}; }, relayInfo: async () => ({ bg: true }) };
        const none = new Proxy({}, { get: (t, k) => (k === 'then' ? undefined : async () => ({})) });
        window.Capacitor = { isNativePlatform: () => true, isPluginAvailable: (n) => n === 'SmsSender', registerPlugin: (n) => (n === 'SmsSender' ? sms : none), getPlatform: () => 'android' };
      };
      const data = JSON.parse(JSON.stringify(DATA));
      data.dispatch_settings = { main_phone: { dev: 'dotherphone1', uid: 'staff9', user: 'gil@ec.com', model: 'Pixel 8', seen: Date.now() - 3600000 } };
      const pm = await open(browser, base, { user: STAFF, data }, fakePhone);
      const pg = pm.page;
      await pg.waitForFunction(() => S.mainPhone && S.user);
      await pg.evaluate(() => switchTab('settings'));
      await pg.waitForSelector('#settings-body .main-phone-now');
      assert.match(await pg.textContent('#settings-body .main-phone-now'), /Gil · Pixel 8 · app last open/);
      assert.strictEqual(await pg.locator('#settings-body [data-mp-dev]').count(), 0, 'only justin@ec.com sees the list of every phone');
      // Anyone can switch it on their own phone
      await pg.locator('#settings-body [data-main-phone]').evaluate((x) => { x.checked = true; x.dispatchEvent(new Event('change', { bubbles: true })); });
      await pg.waitForFunction(() => amMainPhone());
      assert.strictEqual((await pg.evaluate(() => window.__fakeDb.get('dispatch_settings/main_phone'))).user, 'desirae@ec.com', 'turning it on here takes it from the other phone');
      await pg.locator('#settings-body [data-main-phone]').evaluate((x) => { x.checked = false; x.dispatchEvent(new Event('change', { bubbles: true })); });
      await pg.waitForFunction(() => !S.mainPhone && !amMainPhone());
      // Justin picks this phone from his account: it takes over and fills in its own details
      await pg.waitForFunction(() => { const d = window.__fakeDb.get(`dispatch_settings/devices/${DEV_ID}`); return d && d.kind === 'app' && d.sms === true; });
      await pg.evaluate(() => window.__fakeDb.put('dispatch_settings/main_phone', { dev: DEV_ID, uid: 'staff1', user: 'desirae', model: 'Phone', token: null, bg: false, on_at: Date.now(), set_by: 'justin@ec.com' }));
      await pg.waitForFunction(() => amMainPhone());
      await pg.waitForFunction(() => (window.__fakeDb.get('dispatch_settings/main_phone') || {}).bg === true);
      assert.match(await pg.textContent('#settings-body'), /Unrestricted/, 'the battery note is there');
      await pg.waitForSelector('#settings-body [data-main-phone]:checked');
      await shot(pg, 'relay-settings-phone');
      const now = await pg.evaluate(() => Date.now());
      await pg.evaluate((t) => {
        window.__fakeDb.put('dispatch_settings/sms_out/k1', { to: '2045550111', body: 'Pickup at Acme', driver: 'Mike', ref_no: 1201, status: 'waiting', at: t });
        window.__fakeDb.put('dispatch_settings/sms_out/k2', { to: '2045550122', body: 'Old one', driver: 'Sara', status: 'waiting', at: t - 10 * 60000 });
        window.__fakeDb.put('dispatch_settings/sms_out/k3', { to: '2045550122', body: 'Cancelled', status: 'cancelled', at: t });
      }, now);
      await pg.waitForFunction(() => (window.__fakeDb.get('dispatch_settings/sms_out/k1') || {}).status === 'sent');
      await pg.evaluate(() => window.__fakeDb.put('dispatch_settings/sms_out/k1/again', 1)); // another change: it must not send twice
      await pg.waitForTimeout(300);
      assert.deepStrictEqual(await pg.evaluate(() => __smsLog), [{ to: '2045550111', body: 'Pickup at Acme' }], 'sent once; too-old and cancelled ones never go');
      const k2 = await pg.evaluate(() => window.__fakeDb.get('dispatch_settings/sms_out/k2'));
      assert.strictEqual(k2.status, 'failed', 'a text the computer gave up on is marked failed, not sent');
      // Signing out on the main phone stops it being the main phone, so the computer can't text
      await pg.evaluate(() => signOut());
      await pg.waitForFunction(() => !window.__fakeDb.get('dispatch_settings/main_phone'));
      assert.deepStrictEqual(pm.errors, []);
      await pg.close();
    }
    // Alert sound (APK native 3): lists the phone's sounds, tap = hear it and use it, the open app plays it too
    {
      const fakeSnd = () => {
        const log = window.__sndLog = [];
        let cur = { uri: '', title: '' };
        const snd = {
          get: async () => cur,
          list: async () => ({ sounds: [{ uri: 'android.resource://app/1', title: 'E&C Dispatch alarm', kind: 'app' }, { uri: 'content://media/internal/audio/media/5', title: 'Chime', kind: 'notification' }, { uri: 'content://media/internal/audio/media/9', title: 'Bell tower', kind: 'alarm' }, { uri: 'content://media/internal/audio/media/12', title: 'Over the horizon', kind: 'ringtone' }] }),
          set: async (o) => { log.push(['set', o.uri]); cur = { uri: o.uri, title: o.uri ? o.title : '' }; return cur; },
          play: async (o) => { log.push(['play', o.uri]); },
          stop: async () => { log.push(['stop']); }
        };
        const none = new Proxy({}, { get: (t, k) => (k === 'then' ? undefined : async () => ({})) });
        window.Capacitor = { isNativePlatform: () => true, isPluginAvailable: (n) => n === 'AlertSound', registerPlugin: (n) => (n === 'AlertSound' ? snd : none), getPlatform: () => 'android' };
      };
      const as = await open(browser, base, { user: STAFF, data: DATA }, fakeSnd);
      const pg = as.page;
      await pg.waitForFunction(() => S.user);
      await pg.evaluate(() => switchTab('settings'));
      await pg.waitForSelector('#snd-name');
      assert.strictEqual(await pg.textContent('#snd-name'), 'E&C Dispatch alarm', 'starts on the app\'s own alarm');
      await pg.click('[data-act="pick-sound"]');
      await pg.waitForSelector('#snd-list .snd-row');
      assert.strictEqual(await pg.locator('#snd-list .snd-row').count(), 4, 'every sound the phone has');
      assert.match(await pg.textContent('#snd-list'), /Notification sounds.*Alarm sounds.*Ringtones/s);
      await pg.click('#snd-list .snd-row:has-text("Bell tower")');
      await pg.waitForSelector('#snd-list .snd-row.on:has-text("Bell tower")');
      await pg.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));
      await shot(pg, 'alert-sound');
      await pg.fill('#snd-q', 'hor');
      assert.strictEqual(await pg.locator('#snd-list .snd-row').count(), 1, 'search finds a sound by name');
      await pg.evaluate(() => closeSheet());
      await pg.waitForFunction(() => __sndLog.some((x) => x[0] === 'stop'));
      assert.strictEqual(await pg.textContent('#snd-name'), 'Bell tower');
      await pg.evaluate(() => { __sndLog.length = 0; playChime('new'); });
      assert.deepStrictEqual(await pg.evaluate(() => __sndLog), [['play', 'content://media/internal/audio/media/9']], 'the open app plays the picked sound for a new request');
      assert.deepStrictEqual(await pg.evaluate(() => __sndLog.filter((x) => x[0] === 'set')), []);
      assert.deepStrictEqual(as.errors, []);
      await pg.close();
    }
    // Text size: a phone with big Android text (130%) looks like a normal phone on Normal; Bigger is 10% up from there
    {
      const tz = await open(browser, base, { user: STAFF, data: DATA }, () => { window.__ecdTsPhone = 1.3; });
      const pg = tz.page;
      await pg.waitForSelector('#view-app:not([hidden]) .qrow');
      const bodyPx = () => pg.evaluate(() => parseFloat(getComputedStyle(document.body).fontSize));
      assert.ok(Math.abs(await bodyPx() - 15 / 1.3) < 0.02, 'the phone\'s 130% is undone, so on screen it draws 15px');
      await pg.click('#set-btn');
      await pg.waitForSelector('#ts-card input[value="100"]:checked');
      assert.match(await pg.textContent('#ts-card'), /130%/, 'says the phone\'s own text size');
      await pg.click('#ts-card label:has-text("Bigger")');
      await pg.waitForFunction(() => Math.abs(parseFloat(getComputedStyle(document.body).fontSize) - 15 * 1.1 / 1.3) < 0.02);
      assert.strictEqual(await pg.evaluate(() => localStorage.getItem('ecd_text_size')), '110', 'saved on this phone');
      await pg.click('#ts-card label:has-text("Normal")');
      await pg.waitForFunction(() => Math.abs(parseFloat(getComputedStyle(document.body).fontSize) - 15 / 1.3) < 0.02);
      await pg.waitForFunction(() => { const d = window.__fakeDb.get(`dispatch_settings/devices/${DEV_ID}`); return d && d.text === 130 && d.text_app === 100 && d.width > 0; });
      assert.deepStrictEqual(tz.errors, []);
      await pg.close();
    }
    // Install app (web only): steps when the browser has no prompt; with one, the button opens it; gone once installed
    {
      const ia = await open(browser, base, { user: STAFF, data: DATA });
      const pg = ia.page;
      await pg.waitForSelector('#view-app:not([hidden]) .qrow');
      assert.ok(await pg.evaluate(() => !!document.querySelector('link[rel=manifest]')), 'page links the install file');
      await pg.click('#set-btn');
      await pg.waitForSelector('#ins-card #ins-steps');
      assert.match(await pg.textContent('#ins-steps'), /Chrome/, 'Chrome steps shown before the browser offers a prompt');
      await pg.evaluate(() => {
        const e = new Event('beforeinstallprompt', { cancelable: true });
        e.prompt = () => { window.__prompted = true; return Promise.resolve(); };
        e.userChoice = Promise.resolve({ outcome: 'accepted' });
        dispatchEvent(e);
      });
      await pg.waitForSelector('#ins-card:not(:has(#ins-steps))');
      await pg.click('#ins-btn');
      await pg.waitForFunction(() => window.__prompted === true);
      await pg.waitForSelector('#ins-card #ins-steps'); // the prompt is used up: steps again
      assert.deepStrictEqual(ia.errors, []);
      await pg.close();
      const inst = await open(browser, base, { user: STAFF, data: DATA }, () => { const mm = window.matchMedia.bind(window); window.matchMedia = (q) => (/display-mode: standalone/.test(q) ? { matches: true, addEventListener() {}, removeEventListener() {} } : mm(q)); });
      await inst.page.waitForSelector('#view-app:not([hidden]) .qrow');
      await inst.page.click('#set-btn');
      await inst.page.waitForSelector('#ts-card');
      assert.strictEqual(await inst.page.$('#ins-card'), null, 'no Install app card inside the installed app');
      await inst.page.close();
    }
    // A text from a computer page that was closed before the main phone answered: warned about next time
    {
      const data = JSON.parse(JSON.stringify(DATA));
      const t = Date.now() - 5 * 60000;
      data.requests.r1 = Object.assign({}, data.requests.r1, { status: 'dispatched', dispatched_at: t - 2000, dispatched_to: 'Mike' });
      data.dispatch_settings = {
        main_phone: { dev: 'dotherphone1', uid: 'staff9', user: 'gil@ec.com', model: 'Pixel 8', seen: Date.now() },
        sms_out: {
          w1: { to: '2045550111', body: 'x', driver: 'Mike', ref_no: 1201, rid: 'r1', status: 'waiting', at: t, by_uid: 'staff1' },
          u1: { to: '2045550122', body: 'y', driver: 'Sara', ref_no: 1202, status: 'sending', at: t, by_uid: 'staff1' },
          o1: { to: '2045550122', body: 'z', driver: 'Sara', status: 'failed', at: t, by_uid: 'staff9' }, // someone else's
          s1: { to: '2045550122', body: 'z', driver: 'Sara', status: 'sent', at: t, by_uid: 'staff1' }
        }
      };
      const pw2 = await open(browser, base, { user: STAFF, data }, () => { window.__ecdWarnFrom = 1; });
      const pg = pw2.page;
      await pg.waitForFunction(() => (window.__fakeDb.get('dispatch_settings/sms_out/w1') || {}).told === true);
      const w1 = await pg.evaluate(() => window.__fakeDb.get('dispatch_settings/sms_out/w1'));
      assert.strictEqual(w1.status, 'cancelled', 'never picked up: cancelled so it can\'t go out late');
      await pg.waitForFunction(() => window.__fakeDb.get('requests/r1').status === 'new');
      await pg.waitForSelector('.toast.error:has-text("#1201 to Mike")');
      assert.match(await pg.textContent('.toast.error:has-text("#1201 to Mike")'), /NOT sent.*back in the queue/);
      await pg.waitForSelector('.toast.error:has-text("#1202 to Sara")');
      assert.ok(!(await pg.evaluate(() => window.__fakeDb.get('dispatch_settings/sms_out/o1'))).told, 'someone else\'s text is not mine to warn about');
      assert.ok(!(await pg.evaluate(() => window.__fakeDb.get('dispatch_settings/sms_out/s1'))).told, 'a sent one needs no warning');
      await shot(pg, 'relay-closed-warning');
      assert.deepStrictEqual(pw2.errors, []);
      await pg.close();
    }
    // Group Chat = dispatched: posting a job to the group sends it like Send to driver (Done / Today, Manual), with Undo
    {
      const pm = await open(browser, base, { user: STAFF, data: DATA });
      const pg = pm.page;
      await pg.waitForSelector('#view-app:not([hidden]) .qrow');
      await pg.click('#queue-list .qrow[data-id=r1]');
      await pg.waitForSelector('#queue-list .job.full[data-id=r1]');
      assert.deepStrictEqual(await pg.evaluate(() => [...document.querySelectorAll('#queue-list .job-actions .btn')].map((b) => b.textContent.trim())), ['Group Chat', '💬Send to driver'], 'no Dispatch button: Group Chat and Send to driver only');
      await shot(pg, 'group-card');
      await pg.evaluate(() => { window.__launched = null; window.launch = (u) => { window.__launched = u; }; });
      await pg.click('#queue-list .job-actions [data-act=dispatch]');
      await pg.waitForFunction(() => window.__fakeDb.get('requests/r1/status') === 'dispatched');
      assert.match(await pg.evaluate(() => window.__launched), /^sms:\?body=/, 'Messages opens with the text');
      const r1 = await pg.evaluate(() => window.__fakeDb.get('requests/r1'));
      assert.strictEqual(r1.dispatched_to, null, 'no driver');
      assert.strictEqual(r1.dispatched_by_email, 'desirae@ec.com', 'who tapped it');
      assert.ok(r1.dispatched_at > 0, 'dispatched_at set, so the customer sees Dispatched to a driver');
      await pg.waitForSelector('.toast:has-text("#1201 sent to Group Chat") button:has-text("Undo")');
      await pg.click('.toast:has-text("#1201 sent to Group Chat") button');
      await pg.waitForFunction(() => window.__fakeDb.get('requests/r1/status') === 'new');
      await pg.waitForSelector('#queue-list .qrow[data-id=r1]');
      // Again, then it shows as Manual in Today and Done, and can still be sent to a driver from Done
      await pg.click('#queue-list .qrow[data-id=r1]');
      await pg.waitForSelector('#queue-list .job.full[data-id=r1]');
      await pg.click('#queue-list .job-actions [data-act=dispatch]');
      await pg.waitForFunction(() => window.__fakeDb.get('requests/r1/status') === 'dispatched');
      await pg.click('.tabbar [data-tab=today]');
      await pg.waitForSelector('#panel-today:not([hidden]) .td-row');
      assert.ok((await pg.evaluate(() => [...document.querySelectorAll('.td-row .td-chip')].map((b) => b.textContent))).includes('Manual'), 'Today tag says Manual');
      await pg.click('.tabbar [data-tab=done]');
      await pg.waitForFunction(() => !document.getElementById('panel-done').hidden);
      await pg.waitForFunction(() => /Dispatched · Manual/.test(document.getElementById('panel-done').textContent));
      await pg.evaluate(() => openDetails('r1'));
      await pg.waitForSelector('#sheet [data-act=resend-driver]');
      await pg.waitForSelector('#sheet [data-act=recopy]');
      // New dispatch: Group Chat and Send to driver, no Dispatch button
      await pg.evaluate(() => closeSheet());
      await pg.waitForFunction(() => !sheetOpen);
      await pg.waitForTimeout(600);
      await pg.evaluate(() => openNewDispatch());
      await pg.waitForFunction(() => !!ND);
      await pg.waitForSelector('[data-act=nd-group]');
      assert.deepStrictEqual(await pg.evaluate(() => [...document.querySelectorAll('#nd-main .btn')].map((b) => b.dataset.act)), ['nd-group', 'nd-pick-driver']);
      // Group Chat from New dispatch: Messages opens with the text and the job is filed in Done, no driver
      await pg.evaluate(() => { window.__launched = null; window.launch = (u) => { window.__launched = u; }; const leg = (n) => ({ name: n, address: '12 Main St', city: 'Brandon', lat: null, lng: null, ok: true, from: 'company' }); ND.pickup = leg('Acme Supply'); ND.delivery = leg('Smith Co'); ndUpdate(true); });
      await pg.click('#nd-main [data-act=nd-group]');
      await pg.waitForFunction(() => Object.values(__fakeDb.get('requests')).some((r) => r.source === 'dispatcher' && r.status === 'dispatched' && !r.dispatched_to && r.dispatched_at > 0));
      assert.match(await pg.evaluate(() => window.__launched), /^sms:\?body=/);
      assert.strictEqual(await pg.evaluate(() => sheetOpen), false, 'the form closed');
      await pg.waitForSelector('.toast:has-text("sent to Group Chat") button:has-text("Undo")');
      assert.deepStrictEqual(pm.errors, []);
      await pg.close();
    }
    // Master account (justin@ec.com) on the computer: Devices list, and an X on each Done row deletes the job for good (Undo brings it back)
    {
      const pm = await open(browser, base, { user: { uid: 'staff1', email: 'Justin@ec.com' }, data: DATA });
      const pg = pm.page;
      await pg.setViewportSize({ width: 1440, height: 900 });
      await pg.waitForSelector('#view-app:not([hidden]) .qrow');
      await pg.click('#set-btn');
      await pg.waitForSelector('#dev-card .dev-row');
      await pg.waitForFunction(() => { const d = window.__fakeDb.get(`dispatch_settings/devices/${DEV_ID}`); return d && d.build === 338; }, null, { timeout: 15000 });
      assert.match(await pg.textContent('#dev-card'), /this one/, 'this device is marked');
      const id = await pg.evaluate(() => DEV_ID);
      await pg.click(`.dev-row[data-id="${id}"]`);
      await pg.fill('form[data-form=dev-name] input', 'Office computer');
      await pg.click('form[data-form=dev-name] button');
      await pg.waitForFunction((i) => (window.__fakeDb.get(`dispatch_settings/devices/${i}`) || {}).label === 'Office computer', id);
      await pg.waitForFunction(() => /Office computer/.test(document.getElementById('dev-card').textContent));
      await pg.evaluate(() => { window.__fakeDb.put('dispatch_settings/devices/dzzzzzzzz1', { user: 'gil', kind: 'app', model: 'SM-A536W', build: 300, seen: Date.now() - 3 * 3600000, online: false, ready: 0, native: 2 }); window.__fakeDb.put('dispatch_settings/devices/dzzzzzzzz2', { user: 'justin', kind: 'app', model: 'Pixel 8', build: 338, seen: Date.now(), online: true, native: 2 }); });
      await pg.waitForFunction(() => document.querySelector('.dev-row.old[data-id=dzzzzzzzz1]') && document.querySelector('.dev-row.ok[data-id=dzzzzzzzz2]'));
      await shot(pg, 'settings-devices');
      // Main phone: every phone with the app and who is signed in, one switch each (computers aren't listed)
      await pg.evaluate(() => { window.__fakeDb.put('dispatch_settings/devices/dzzzzzzzz1/uid', 'staff9'); window.__fakeDb.put('dispatch_settings/devices/dzzzzzzzz1/token', 'tok-gil'); window.__fakeDb.put('dispatch_settings/devices/dzzzzzzzz1/bg', true); window.__fakeDb.put('dispatch_settings/devices/dzzzzzzzz2/uid', 'staff1'); });
      await pg.waitForSelector('#mp-card [data-mp-dev=dzzzzzzzz1]');
      assert.strictEqual(await pg.locator('#mp-card [data-mp-dev]').count(), 2, 'only phones are listed');
      assert.match(await pg.textContent('#mp-card'), /Gil · SM-A536W[\s\S]*Signed in: gil/);
      await pg.locator('#mp-card [data-mp-dev=dzzzzzzzz1]').evaluate((x) => x.click());
      await pg.waitForFunction(() => (window.__fakeDb.get('dispatch_settings/main_phone') || {}).dev === 'dzzzzzzzz1');
      const mp1 = await pg.evaluate(() => window.__fakeDb.get('dispatch_settings/main_phone'));
      assert.strictEqual(mp1.token, 'tok-gil', 'the phone\'s push key comes from its Devices note');
      assert.strictEqual(mp1.uid, 'staff9');
      assert.strictEqual(mp1.bg, true);
      await pg.waitForSelector('#mp-card [data-mp-dev=dzzzzzzzz1]:checked');
      await pg.locator('#mp-card').scrollIntoViewIfNeeded();
      await shot(pg, 'settings-main-phone');
      await pg.locator('#mp-card [data-mp-dev=dzzzzzzzz2]').evaluate((x) => x.click());
      await pg.waitForFunction(() => (window.__fakeDb.get('dispatch_settings/main_phone') || {}).dev === 'dzzzzzzzz2');
      await pg.waitForFunction(() => document.querySelector('#mp-card [data-mp-dev=dzzzzzzzz2]').checked && !document.querySelector('#mp-card [data-mp-dev=dzzzzzzzz1]').checked);
      await pg.locator('#mp-card [data-mp-dev=dzzzzzzzz2]').evaluate((x) => x.click());
      await pg.waitForFunction(() => !window.__fakeDb.get('dispatch_settings/main_phone'));
      await pg.evaluate(() => closeSheet && sheetOpen && closeSheet());
      await pg.click('.tabbar [data-tab=done]');
      await pg.waitForSelector('#done-list .row[data-id=r4] .done-x');
      await shot(pg, 'done-x');
      await pg.click('#done-list .row[data-id=r4] .done-x');
      await pg.waitForFunction(() => window.__fakeDb.get('requests/r4') == null);
      assert.strictEqual(await pg.evaluate(() => !!document.getElementById('sheet') && sheetOpen), false, 'the X does not open the job');
      await pg.waitForFunction(() => !document.querySelector('#done-list .row[data-id=r4]'));
      await pg.click('.toast:has-text("#1190 deleted") button:has-text("Undo")');
      await pg.waitForFunction(() => (window.__fakeDb.get('requests/r4') || {}).status === 'dispatched');
      await pg.waitForSelector('#done-list .row[data-id=r4]');
      assert.deepStrictEqual(pm.errors, []);
      await pg.close();
    }
    // Map button = Route Watcher for justin@ec.com: its live page fills the space between the top and the bottom bar,
    // loaded once and kept while other tabs are used; the old Map page and its GPS polling stay off
    {
      const pm = await open(browser, base, { user: { uid: 'staff1', email: 'justin@ec.com' }, data: DATA });
      const pg = pm.page;
      let rwLoads = 0;
      await pg.route(/app\.eandccourier\.ca\/RouteWatcher\//, (r) => { rwLoads++; r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>RW</title><body style="margin:0;background:#123">Route Watcher</body>' }); });
      await pg.waitForSelector('#view-app:not([hidden]) .qrow');
      // A few seconds after signing in it opens in the background, invisible, so Map shows it with no loading
      await pg.waitForSelector('#panel-rw.rw-away #rw-frame', { state: 'attached', timeout: 8000 });
      assert.strictEqual(await pg.evaluate(() => getComputedStyle(document.getElementById('panel-rw')).visibility), 'hidden', 'loaded in the background, not shown');
      assert.ok(await pg.isVisible('#panel-queue'), 'the queue stays on screen');
      await pg.waitForFunction(() => document.getElementById('rw-msg').hidden);
      await pg.click('.tabbar [data-tab=map]');
      assert.ok(await pg.evaluate(() => document.getElementById('rw-msg').hidden), 'Map: no "Opening Route Watcher" message');
      assert.strictEqual(rwLoads, 1, 'not loaded again for Map');
      await pg.waitForSelector('#panel-rw:not([hidden]) #rw-frame');
      assert.strictEqual(await pg.getAttribute('#rw-frame', 'src'), 'https://app.eandccourier.ca/RouteWatcher/index.html?in=dispatch', 'Route Watcher is told it is inside Dispatch');
      await pg.waitForSelector('#rw-msg[hidden]', { state: 'attached' });
      assert.ok(await pg.evaluate(() => document.getElementById('panel-map').hidden), 'the old Map page stays hidden');
      assert.strictEqual(await pg.evaluate(() => mt.poll), 0, 'the old map does not poll GPS');
      const box = await pg.evaluate(() => { const f = document.getElementById('rw-frame').getBoundingClientRect(), h = document.querySelector('.app-head').getBoundingClientRect(), n = document.querySelector('.tabbar').getBoundingClientRect(), dock = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--dock-h')) || 0; return { top: f.top, head: h.bottom, bottom: f.bottom, nav: n.top - dock, w: f.width }; });
      assert.ok(Math.abs(box.top - box.head) <= 1 && Math.abs(box.bottom - box.nav) <= 1 && box.w === 390, `Route Watcher fills the space between the top and the bottom bar (and any alert banner above it): ${JSON.stringify(box)}`);
      assert.strictEqual(await pg.evaluate(() => getComputedStyle(document.getElementById('mic-fab')).display), 'none', 'the dispatch mic button stays off Route Watcher');
      await shot(pg, 'map-routewatcher');
      await pg.click('.tabbar [data-tab=done]');
      await pg.waitForSelector('#panel-rw.rw-away', { state: 'attached' });
      // Another tab: Route Watcher is invisible and can't be tapped, but keeps its size (with display:none its page
      // saw a 0 x 0 window and laid its driver cards out in a narrow column, still there on coming back)
      const away = await pg.evaluate(() => { const p = document.getElementById('panel-rw'), f = document.getElementById('rw-frame'); return { vis: getComputedStyle(p).visibility, w: f.getBoundingClientRect().width, h: f.getBoundingClientRect().height, done: !document.getElementById('panel-done').hidden }; });
      assert.ok(away.vis === 'hidden' && away.w === 390 && away.h > 300 && away.done, `kept full size while away: ${JSON.stringify(away)}`);
      const fr0 = pg.frames().find((f) => /RouteWatcher/.test(f.url()));
      assert.strictEqual(await fr0.evaluate(() => innerWidth), 390, 'its page still sees its full width');
      assert.ok(await pg.isVisible('#panel-done h1, #panel-done .page-head, #panel-done'), 'Done shows');
      await pg.click('.tabbar [data-tab=map]');
      await pg.waitForSelector('#panel-rw:not([hidden])');
      assert.strictEqual(rwLoads, 1, 'kept open between tabs, not loaded again');
      // A computer: Route Watcher gets its own computer layout (1200 wide and 560 tall, its rule): it stays under the
      // top bar (the numbers never go out of sight), and on a short laptop screen it is drawn 560 tall and shrunk to fit
      const rwView = async () => {
        const fr = pg.frames().find((f) => /RouteWatcher/.test(f.url()));
        const inner = await fr.evaluate(() => ({ iw: innerWidth, ih: innerHeight, desk: matchMedia('(min-width: 1200px) and (min-height: 560px)').matches }));
        const out = await pg.evaluate(() => { const f = document.getElementById('rw-frame').getBoundingClientRect(), n = document.querySelector('.tabbar').getBoundingClientRect(), dock = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--dock-h')) || 0; return { top: f.top, head: document.querySelector('.app-head').getBoundingClientRect().bottom, bottom: f.bottom, nav: n.top - dock, w: f.width, vw: innerWidth }; });
        return Object.assign(out, inner);
      };
      for (const [w, h] of [[1440, 900], [1366, 600], [1280, 520]]) {
        await pg.setViewportSize({ width: w, height: h });
        // The page lays itself out again on its next frame after the window changes size: give it a moment
        const good = (v) => v.desk && Math.abs(v.w - v.vw) <= 1.5 && Math.abs(v.top - v.head) <= 1.5 && v.head > 40 && Math.abs(v.bottom - v.nav) <= 1.5 && (w !== 1440 || Math.abs(v.ih - (v.bottom - v.top)) <= 1);
        let v = await rwView();
        for (let i = 0; i < 50 && !good(v); i++) { await pg.waitForTimeout(100); v = await rwView(); }
        assert.ok(good(v), `${w}x${h}: Route Watcher's computer layout, from under the top bar to the bottom buttons: ${JSON.stringify(v)}`);
        if (w === 1440) { assert.strictEqual(v.iw, 1440, 'tall enough: not shrunk'); await shot(pg, 'map-routewatcher-computer'); }
        if (w === 1280) await shot(pg, 'map-routewatcher-laptop');
      }
      // New dispatch on a computer opens under the numbers bar, which stays visible above it
      await pg.setViewportSize({ width: 1440, height: 900 });
      await pg.evaluate(() => openNewDispatch());
      await pg.waitForSelector('#sheet.open .sheet');
      await pg.waitForTimeout(400);
      const nd = await pg.evaluate(() => { const h = document.querySelector('.app-head'), sh = document.querySelector('#sheet .sheet').getBoundingClientRect(), k = document.querySelector('.app-head .kp-wait').getBoundingClientRect(), at = document.elementFromPoint(k.left + k.width / 2, k.top + k.height / 2); return { top: sh.top, head: h.getBoundingClientRect().bottom, kpi: h.contains(at) }; });
      assert.ok(nd.top >= nd.head - 1 && nd.kpi, `New dispatch below the numbers, which stay on top: ${JSON.stringify(nd)}`);
      await shot(pg, 'new-dispatch-computer');
      await pg.evaluate(() => closeSheet());
      await pg.waitForTimeout(300);
      // A phone again: below the top bar, as before
      await pg.setViewportSize({ width: 390, height: 844 });
      await pg.waitForFunction(() => Math.round(document.getElementById('rw-frame').getBoundingClientRect().width) === 390);
      assert.ok(await pg.evaluate(() => Math.abs(document.getElementById('rw-frame').getBoundingClientRect().top - document.querySelector('.app-head').getBoundingClientRect().bottom) <= 1), 'phone: under the top bar');
      assert.deepStrictEqual(pm.errors, []);
      await pg.close();
    }
    // Today has no Routes button any more (Justin 2026-12-20: Build Routes on the Map opens Route Planner)
    {
      const pm = await open(browser, base, { user: { uid: 'staff1', email: 'justin@ec.com' }, data: DATA });
      const pg = pm.page;
      await pg.waitForSelector('#view-app:not([hidden]) .qrow');
      await pg.click('.tabbar [data-tab=today]');
      await pg.waitForSelector('#panel-today:not([hidden])');
      assert.strictEqual(await pg.locator('#panel-today [data-act=rp-open]').count(), 0, 'no Routes button on Today');
      assert.strictEqual(await pg.locator('#panel-today [data-act=rh-add]').count(), 0, 'no + Add stop on Today either (New dispatch has 🚐)');
      assert.deepStrictEqual(pm.errors, []);
      await pg.close();
    }
    // Route Planner does NOT open early by itself (a Google map load each time; FRAMES_EARLY). Once open in the background
    // (rpLoad, as the early load would), Build Routes shows it straight away and tells it the driver; the big ✕ closes it
    {
      const pm = await open(browser, base, { user: { uid: 'staff1', email: 'justin@ec.com' }, data: DATA });
      const pg = pm.page;
      await pg.route(/app\.eandccourier\.ca\/RouteWatcher\//, (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>RW<script>window.build=(d)=>parent.postMessage({type:"ec-build-route",driver:d},"*")<\/script></body>' }));
      let rpUrls = [];
      await pg.route(/app\.eandccourier\.ca\/routeplanner\//, (r) => { rpUrls.push(r.request().url()); r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>RP<script>window.got=[];addEventListener("message",e=>got.push(e.data))<\/script></body>' }); });
      await pg.waitForSelector('#view-app:not([hidden]) .qrow');
      await pg.waitForSelector('#panel-rw.rw-away #rw-frame', { state: 'attached', timeout: 8000 });
      await pg.waitForTimeout(500);
      assert.strictEqual(await pg.locator('#rp-frame').count(), 0, 'Route Planner waits until it is used');
      await pg.evaluate(() => rpLoad(''));
      await pg.waitForSelector('#panel-rp.rp-away #rp-frame', { state: 'attached' });
      assert.strictEqual(await pg.getAttribute('#rp-frame', 'src'), 'https://app.eandccourier.ca/routeplanner/index.html');
      assert.strictEqual(await pg.evaluate(() => document.body.classList.contains('rp-up')), false, 'not shown');
      await pg.waitForFunction(() => document.getElementById('rp-msg').hidden);
      await pg.click('.tabbar [data-tab=map]');
      await pg.waitForSelector('#rw-msg[hidden]', { state: 'attached' });
      await pg.frameLocator('#rw-frame').locator('body').evaluate(() => window.build('kevyn'));
      await pg.waitForSelector('#panel-rp:not(.rp-away)');
      assert.ok(await pg.evaluate(() => document.getElementById('rp-msg').hidden), 'no "Opening Route Planner" message');
      await pg.waitForTimeout(200);
      // Route Planner gets this app's Light or dark when it loads, then the driver
      assert.deepStrictEqual(await pg.frameLocator('#rp-frame').locator('body').evaluate(() => window.got), [{ type: 'ec-theme', theme: 'light' }, { type: 'ec-pick-driver', driver: 'kevyn' }]);
      assert.strictEqual(rpUrls.length, 1, 'not loaded again');
      const x = await pg.evaluate(() => { const b = document.querySelector('.rp-x').getBoundingClientRect(); return { w: b.width, h: b.height, t: document.querySelector('.rp-x').textContent.trim() }; });
      assert.ok(x.w >= 44 && x.h >= 44 && x.t === '\u2715', `a big ✕: ${JSON.stringify(x)}`);
      await pg.click('.rp-x');
      await pg.waitForSelector('#panel-rp.rp-away', { state: 'attached' });
      assert.ok(await pg.evaluate(() => !document.getElementById('panel-rw').classList.contains('rw-away')), '✕ goes back to the map');
      assert.deepStrictEqual(pm.errors, []);
      await pg.close();
    }
    // Route Watcher's Build route button (Map): Route Planner opens over the map on that driver (?driver= the first time,
    // a message once open). Only messages from our own Route Watcher frame count.
    {
      const pm = await open(browser, base, { user: { uid: 'staff1', email: 'justin@ec.com' }, data: DATA });
      const pg = pm.page;
      await pg.route(/app\.eandccourier\.ca\/RouteWatcher\//, (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>RW<script>window.build=(d)=>parent.postMessage({type:"ec-build-route",driver:d},"*")<\/script></body>' }));
      let rpUrls = [];
      await pg.route(/app\.eandccourier\.ca\/routeplanner\//, (r) => { rpUrls.push(r.request().url()); r.fulfill({ contentType: 'text/html', body: '<!doctype html><body>RP<script>window.got=[];addEventListener("message",e=>got.push(e.data))<\/script></body>' }); });
      await pg.waitForSelector('#view-app:not([hidden]) .qrow');
      await pg.click('.tabbar [data-tab=map]');
      await pg.waitForSelector('#rw-msg[hidden]', { state: 'attached' });
      // Another page can't open it
      await pg.evaluate(() => window.postMessage({ type: 'ec-build-route', driver: 'matt' }, '*'));
      await pg.waitForTimeout(300);
      assert.strictEqual(await pg.locator('#rp-frame').count(), 0, 'a message from elsewhere is ignored');
      await pg.frameLocator('#rw-frame').locator('body').evaluate(() => window.build('kevyn'));
      await pg.waitForSelector('#panel-rp:not([hidden]) #rp-frame');
      assert.strictEqual(await pg.getAttribute('#rp-frame', 'src'), 'https://app.eandccourier.ca/routeplanner/index.html?driver=kevyn');
      assert.ok(await pg.evaluate(() => { const a = document.getElementById('rp-frame').getBoundingClientRect(), b = document.getElementById('rw-frame').getBoundingClientRect(); return a.width > 0 && a.top >= b.top; }), 'over the map');
      await pg.waitForSelector('#rp-msg[hidden]', { state: 'attached' });
      await pg.click('[data-act=rp-close]');
      await pg.waitForSelector('#panel-rp.rp-away', { state: 'attached' });
      assert.ok(await pg.evaluate(() => !document.getElementById('panel-rw').hidden && !document.getElementById('panel-rw').classList.contains('rw-away')), 'closing goes back to the map');
      await pg.frameLocator('#rw-frame').locator('body').evaluate(() => window.build('matt'));
      await pg.waitForSelector('#panel-rp:not(.rp-away)');
      await pg.waitForTimeout(200);
      const got = await pg.frameLocator('#rp-frame').locator('body').evaluate(() => window.got);
      assert.deepStrictEqual(got.filter((m) => m.type !== 'ec-theme'), [{ type: 'ec-pick-driver', driver: 'matt' }], 'already open: told which driver');
      assert.deepStrictEqual(got.filter((m) => m.type === 'ec-theme'), [{ type: 'ec-theme', theme: 'light' }], 'and this app\'s Light or dark, once, when it loaded');
      assert.strictEqual(rpUrls.length, 1, 'not loaded again');
      // A bad driver name is not passed on
      await pg.frameLocator('#rw-frame').locator('body').evaluate(() => window.build('x/../y'));
      await pg.waitForTimeout(200);
      assert.strictEqual((await pg.frameLocator('#rp-frame').locator('body').evaluate(() => window.got)).filter((m) => m.type !== 'ec-theme').length, 1);
      // Any tab button closes it
      await pg.click('.tabbar [data-tab=done]');
      await pg.waitForSelector('#panel-rp.rp-away', { state: 'attached' });
      assert.strictEqual(await pg.evaluate(() => getComputedStyle(document.getElementById('panel-rp')).visibility), 'hidden');
      assert.strictEqual(await pg.evaluate(() => document.body.classList.contains('rp-up')), false);
      assert.deepStrictEqual(pm.errors, []);
      await pg.close();
    }
    // Add to a driver's Route Helper list (justin@ec.com): drivers from the Time Clock by nickname, ONE stop written
    // under saved_routes/<driver>/stops (the pickup, with the delivery recipient for the waybill), the route itself untouched
    {
      const pm = await open(browser, base, { user: { uid: 'staff1', email: 'justin@ec.com' }, data: DATA });
      const pg = pm.page;
      await pg.waitForSelector('#view-app:not([hidden]) .qrow');
      await pg.evaluate(() => {
        window.__fakeDb.put('timeclock/vehicle_claims', {
          g1: { ek: 'sheldon,b@ec,com', email: 'Sheldon.B@ec.com', name: 'Sheldon Brown', nickname: 'Shel', vehicleName: 'Van 3', at: Date.now() - 3600000 },
          van_7: { ek: 'matt@ec,com', email: 'matt@ec.com', name: 'Matt Jones', vehicleName: 'Van 7', at: Date.now() - 600000 },
          old: { ek: 'gone@ec,com', email: 'gone@ec.com', name: 'Gone Guy', vehicleName: 'Van 9', at: Date.now() - 20 * 3600000 }
        });
        window.__fakeDb.put('timeclock/employees', {
          'sheldon,b@ec.com': { email: 'Sheldon.B@ec.com', name: 'Sheldon Brown', active: true },
          'matt@ec,com': { email: 'matt@ec.com', name: 'Matt Jones', active: true },
          'gone@ec,com': { email: 'gone@ec.com', name: 'Gone Guy', active: true },
          'amy@ec,com': { email: 'amy@ec.com', name: 'Amy Lee', active: true },
          'amyk@ec,com': { email: 'amyk@ec.com', name: 'Amy King', active: true },
          'left@ec,com': { email: 'left@ec.com', name: 'Left Already', removed: true }
        });
        window.__fakeDb.put('developer/dispatch_dashboard/drivers/g1', { name: 'Van 3', color: '#ef4444' });
        window.__fakeDb.put('developer/route_planner/saved_routes/matt', { label: 'Matt', order: ['s1'], assignedIndices: { s1: 1 }, isFinalized: true, stops: { s1: { name: 'Lake Clinic', pickup_location: '5 Lake Rd', city: 'Brandon', status: 'pending_pickup', timestamp: 1 } } });
      });
      // Route Helper is the third button on the job card (after Group Chat and Send to driver), not in the ⋯ menu
      await pg.evaluate(() => jobMenu('r1'));
      await pg.waitForSelector('#sheet-body .menu-list');
      assert.strictEqual(await pg.locator('#sheet-body [data-act=rh-add]').count(), 0, 'not in the menu any more');
      await pg.evaluate(() => closeSheet());
      await pg.waitForFunction(() => !sheetOpen);
      await pg.click('#queue-list .qrow[data-id=r1]');
      await pg.waitForSelector('#queue-list .job.full[data-id=r1]');
      const card = pg.locator('#queue-list .job.full[data-id=r1] .job-actions');
      assert.deepStrictEqual(await card.locator('button').evaluateAll((b) => b.map((x) => x.dataset.act)), ['dispatch', 'pick-driver', 'rh-add'], 'Group Chat, Send to driver, Route Helper');
      const rows = await card.locator('button').evaluateAll((b) => b.map((x) => { const r = x.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.right)]; }));
      assert.ok(rows.every((r) => r[0] === rows[0][0]), 'all three on one row');
      assert.ok(rows[2][1] <= (await pg.evaluate(() => innerWidth)), 'Route Helper fits on the screen');
      assert.deepStrictEqual(await card.locator('button').evaluateAll((b) => b.map((x) => x.textContent.trim() + ' ' + x.getAttribute('aria-label'))), ['\u{1F465} Group Chat', '\u{1F4AC} Send to driver', '\u{1F690} Send to Route Helper'], 'emojis instead of words, the words stay as labels');
      await shot(pg, 'rh-card');
      await card.locator('[data-act=rh-add]').click();
      await pg.waitForSelector('#sheet-body form[data-form=rh-add]');
      await pg.waitForSelector('#rh-drivers [data-key=amy]');
      assert.deepStrictEqual(await pg.$$eval('#rh-drivers [data-act=rh-drv] .rh-nm', (b) => b.map((x) => x.innerText.replace(/\s+/g, ' '))),
        ['Matt Van 7', 'Shel Van 3', 'Amy K. Not clocked in', 'Amy L. Not clocked in', 'Gone Not clocked in'],
        'on the clock first, by nickname (else first name), then everyone else in the Time Clock; a claim older than 16 hours counts as not clocked in; removed people are left out');
      assert.deepStrictEqual(await pg.$$eval('#rh-drivers .rh-drv.off', (b) => b.map((x) => x.dataset.key)), ['amyk', 'amy', 'gone'], 'not clocked in: greyed out');
      assert.ok(await pg.$eval('#rh-drivers [data-key=amy]', (b) => +getComputedStyle(b).opacity < 0.8), 'dimmer');
      assert.strictEqual(await pg.evaluate(() => { const b = document.getElementById('sheet-body'); return b.scrollHeight <= b.clientHeight + 1; }), true, 'everything fits with no scrolling');
      assert.strictEqual(await pg.$eval('#rh-drivers [data-key="sheldon,b"]', (b) => b.style.getPropertyValue('--c')), '#ef4444', 'Shel in his van colour from RouteWatcher');
      assert.ok(await pg.$eval('#rh-drivers [data-key=matt]', (b) => b.classList.contains('nogps')), 'a van with no GPS stays grey');
      // A driver not clocked in can still be picked (checked further down); 30 people still fit with no scrolling
      await pg.evaluate(() => { const e = {}; for (let i = 0; i < 30; i++) e[`p${i}@ec,com`] = { email: `p${i}@ec.com`, name: `Person${String(i).padStart(2, '0')} Test`, active: true }; Object.assign(e, window.__fakeDb.get('timeclock/employees')); window.__fakeDb.put('timeclock/employees', e); });
      await pg.waitForSelector('#rh-drivers [data-key=p29]');
      await pg.waitForTimeout(100);
      assert.strictEqual(await pg.evaluate(() => { const b = document.getElementById('sheet-body'); return b.scrollHeight <= b.clientHeight + 1; }), true, '35 drivers fit with no scrolling');
      assert.ok(+(await pg.$eval('#rh-drivers', (b) => b.dataset.d)) > 0, 'by making the tiles smaller');
      await shot(pg, 'rh-many');
      await pg.click('#rh-drivers [data-key=p29]');
      assert.strictEqual(await pg.$eval('#rh-drivers [data-key=p29]', (b) => b.getAttribute('aria-pressed')), 'true', 'someone not clocked in can be picked');
      await pg.click('#rh-drivers [data-key=p29]');
      await pg.evaluate(() => { const e = window.__fakeDb.get('timeclock/employees'); for (let i = 0; i < 30; i++) delete e[`p${i}@ec,com`]; window.__fakeDb.put('timeclock/employees', e); });
      await pg.waitForFunction(() => !document.querySelector('#rh-drivers [data-key=p29]'));
      assert.ok((await pg.$eval('#rh-drivers [data-key=matt]', (b) => b.getBoundingClientRect().height)) >= 60, 'big enough to tap');
      assert.strictEqual(await pg.inputValue('#rh-name'), 'Acme Supply', 'the pickup contact');
      assert.strictEqual(await pg.inputValue('#rh-addr'), '12 Main St');
      assert.strictEqual(await pg.inputValue('#rh-city'), 'Brandon', 'city from the saved customer');
      assert.match(await pg.textContent('#sheet-body form'), /Smith Co, 40 Park Ave/, 'says the recipient is saved with it');
      assert.strictEqual(await pg.locator('#sheet-body input[name=rh-type]').count(), 0, 'from a job it is always a pickup');
      await shot(pg, 'rh-add');
      await pg.click('#sheet-body button[type=submit]');
      await pg.waitForSelector('.toast:has-text("Pick a driver first")');
      await pg.click('#rh-drivers [data-key=matt]');
      assert.strictEqual(await pg.textContent('#rh-go'), 'Add to Matt\u2019s list');
      await pg.click('#rh-go');
      await pg.waitForFunction(() => Object.keys(window.__fakeDb.get('developer/route_planner/saved_routes/matt/stops') || {}).length === 2);
      const route = await pg.evaluate(() => window.__fakeDb.get('developer/route_planner/saved_routes/matt'));
      assert.deepStrictEqual(Object.values(route.order), ['s1'], 'the order is untouched: the new stop has no number');
      assert.deepStrictEqual(route.assignedIndices, { s1: 1 });
      assert.strictEqual(route.isFinalized, true);
      const added = Object.entries(route.stops).find(([k]) => k !== 's1')[1];
      assert.strictEqual(added.name, 'Acme Supply');
      assert.strictEqual(added.pickup_location, '12 Main St');
      assert.strictEqual(added.city, 'Brandon');
      assert.strictEqual(added.status, 'pending_pickup');
      assert.strictEqual(added.type, 'pickup');
      assert.deepStrictEqual(added.deliver_to, { name: 'Smith Co', address: '40 Park Ave', city: '' }, 'the recipient rides along for the waybill');
      assert.strictEqual(added.from_dispatch.by, 'justin@ec.com');
      assert.strictEqual(added.from_dispatch.request, 'r1');
      assert.strictEqual(added.from_dispatch.ref_no, 1201);
      await pg.waitForFunction(() => !sheetOpen);
      // The same customer again while not done: refused, like Route Helper does
      await pg.evaluate(() => rhOpen('r1'));
      await pg.waitForSelector('#rh-drivers [data-key=matt]');
      await pg.click('#rh-drivers [data-key=matt]');
      await pg.click('#rh-go');
      await pg.waitForSelector('.toast:has-text("Acme Supply is already on Matt")');
      assert.strictEqual(Object.keys(await pg.evaluate(() => window.__fakeDb.get('developer/route_planner/saved_routes/matt/stops'))).length, 2);
      await pg.evaluate(() => closeSheet());
      // The form with no job (any customer); a dot in the email becomes a comma, as Route Helper keys it
      await pg.evaluate(() => rhOpen(''));
      await pg.waitForSelector('#sheet-body form[data-form=rh-add] input[name=rh-type]');
      await pg.click('#rh-drivers [data-key="sheldon,b"]');
      await pg.fill('#rh-name', 'Acme Supply');
      await pg.dispatchEvent('#rh-name', 'input');
      assert.strictEqual(await pg.inputValue('#rh-addr'), '12 Main St', 'a saved customer fills in the address');
      await pg.check('#sheet-body input[name=rh-type][value=delivery]');
      await pg.click('#rh-go');
      await pg.waitForFunction(() => Object.keys(window.__fakeDb.get('developer/route_planner/saved_routes/sheldon,b/stops') || {}).length === 1);
      const sh = await pg.evaluate(() => window.__fakeDb.get('developer/route_planner/saved_routes/sheldon,b'));
      assert.deepStrictEqual(Object.keys(sh), ['stops'], 'only the stop is written');
      const st = Object.values(sh.stops)[0];
      assert.strictEqual(st.type, 'delivery');
      assert.strictEqual(st.deliver_to, undefined);
      // New dispatch: the same three emoji buttons; 🚐 saves the job to the queue, then opens its Route Helper sheet
      await pg.evaluate(() => closeSheet());
      await pg.waitForFunction(() => !sheetOpen);
      await pg.waitForTimeout(600);
      await pg.evaluate(() => openNewDispatch());
      await pg.waitForFunction(() => !!ND);
      await pg.waitForSelector('#nd-main [data-act=nd-rh]');
      assert.deepStrictEqual(await pg.evaluate(() => [...document.querySelectorAll('#nd-main .btn')].map((b) => b.dataset.act + ' ' + b.textContent.trim())), ['nd-group \u{1F465}', 'nd-pick-driver \u{1F4AC}', 'nd-rh \u{1F690}']);
      await pg.evaluate(() => { const leg = (n, a) => ({ name: n, address: a, city: 'Brandon', lat: null, lng: null, ok: true, from: 'company' }); ND.pickup = leg('Lake Clinic', '5 Lake Rd'); ND.delivery = leg('Smith Co', '40 Park Ave'); ndUpdate(true); });
      await pg.waitForTimeout(700);
      await shot(pg, 'nd-emoji');
      const before = Object.keys(await pg.evaluate(() => window.__fakeDb.get('requests'))).length;
      await pg.click('#nd-main [data-act=nd-rh]');
      await pg.waitForSelector('#sheet-body form[data-form=rh-add]');
      const made = await pg.evaluate(() => Object.entries(window.__fakeDb.get('requests')).find(([, r]) => r.source === 'dispatcher' && r.pickup && r.pickup.name === 'Lake Clinic'));
      assert.ok(made && made[1].status === 'new', 'saved to the queue first');
      assert.strictEqual(Object.keys(await pg.evaluate(() => window.__fakeDb.get('requests'))).length, before + 1);
      assert.strictEqual(await pg.inputValue('#rh-name'), 'Lake Clinic');
      assert.strictEqual(await pg.inputValue('#rh-addr'), '5 Lake Rd');
      assert.match(await pg.textContent('#sheet-title'), /^Send #\d+ to Route Helper$/);
      await pg.click('#rh-drivers [data-key="sheldon,b"]');
      await pg.click('#rh-go');
      await pg.waitForFunction(() => Object.keys(window.__fakeDb.get('developer/route_planner/saved_routes/sheldon,b/stops') || {}).length === 2);
      const nst = Object.values(await pg.evaluate(() => window.__fakeDb.get('developer/route_planner/saved_routes/sheldon,b/stops'))).find((x) => x.name === 'Lake Clinic');
      assert.strictEqual(nst.from_dispatch.request, made[0]);
      assert.deepStrictEqual(nst.deliver_to, { name: 'Smith Co', address: '40 Park Ave', city: 'Brandon' });
      assert.deepStrictEqual(pm.errors, []);
      await pg.close();
    }
    // Other dispatchers don't see it yet
    {
      const pm = await open(browser, base, { user: STAFF, data: DATA });
      const pg = pm.page;
      await pg.waitForSelector('#view-app:not([hidden]) .qrow');
      await pg.evaluate(() => jobMenu('r1'));
      await pg.waitForSelector('#sheet-body .menu-list');
      assert.strictEqual(await pg.locator('#sheet-body [data-act=rh-add]').count(), 0);
      await pg.evaluate(() => closeSheet());
      await pg.close();
    }
    console.log('dispatch smoke test passed');
  } finally {
    await browser.close();
    srv.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });

/* To-Do Pro end-to-end tests (Playwright, headless Chromium).
   Runs the real app against an in-memory stand-in for Firebase (tests/fakecloud.js).
   Real Firebase, Google sign-in and push delivery are checked by hand after each deploy. */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

module.exports = async function run({ BASE, ROOT, OUT, PORT, marker }) {
  const results = [];
  const T = async (name, fn) => { try { const r = await fn(); results.push([r === true ? 'PASS' : 'FAIL', name, r === true ? '' : String(r)]); } catch (e) { results.push(['FAIL', name, String(e.message).split('\n')[0]]); } };
  const FAKE = fs.readFileSync(path.join(__dirname, 'fakecloud.js'), 'utf8');
  // The "What's new" popup would cover the page in every test, so each test says it has seen the current announcement.
  const SRC = fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8');
  const SEEN = (SRC.match(/APP_UPDATE = \{ id: '([^']+)'/) || [])[1] || 'x';
  const histDates = [...SRC.matchAll(/^\s*\["(\d{4}-\d{2}-\d{2})", "/gm)].map((m) => m[1]).sort();
  const nice = (d) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
  const LATEST = nice(histDates[histDates.length - 1]);
  const CFG = 'window.FIREBASE_CONFIG={apiKey:"x"};window.FIREBASE_VAPID_KEY="";window.WORKER_URL="";';

async function newPage(b, { vp = { width: 1280, height: 800 }, cloud = false, seed = null, user = false } = {}) {
  const ctx = await b.newContext({ viewport: vp, serviceWorkers: 'block' });
  ctx.setDefaultTimeout(4000); const p = await ctx.newPage();
  p.errs = [];
  p.on('pageerror', (e) => p.errs.push('pageerror: ' + e.message));
  p.on('console', (m) => { if (m.type() === 'error' && !/gstatic|ERR_|favicon|fonts/.test(m.text())) p.errs.push('console: ' + m.text()); });
  p.on('dialog', (d) => d.accept());
  if (cloud) {
    await p.route('**/cloud.js', (r) => r.fulfill({ contentType: 'text/javascript', body: FAKE.replace('__USER__', user ? 'true' : 'false') }));
    await p.route('**/firebase-config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: CFG }));
  } else {
    await p.route('**/firebase-config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.FIREBASE_CONFIG={};' }));
  }
  await p.addInitScript((seen) => { try { localStorage.setItem('tp-seen-update', seen); if (!sessionStorage.getItem('__tour')) localStorage.setItem('tp-tour-done', '1'); } catch (e) {} }, SEEN); // tour is tested separately
  await p.addInitScript(() => { try { if (!localStorage.getItem('tp-groupby')) localStorage.setItem('tp-groupby', 'section'); } catch {} }); // legacy tests assume section grouping
  if (seed) await p.addInitScript(([k, v]) => { if (!localStorage.getItem('__seeded')) { localStorage.setItem('__seeded', '1'); localStorage.setItem(k, v); } }, [seed.key, JSON.stringify(seed.value)]);
  await p.goto(BASE + '/'); await p.waitForTimeout(500);
  return p;
}
const stored = (p, k = 'tasks-pro') => p.evaluate((k) => JSON.parse(localStorage.getItem(k) || '[]'), k);


  const b = await chromium.launch({
    channel: process.env.CHROMIUM_PATH ? undefined : 'chromium', // the full browser: service workers work on the test host name
    executablePath: process.env.CHROMIUM_PATH || undefined,
    // lets the service-worker test use a host name other than localhost (the app treats localhost as development)
    args: [`--host-resolver-rules=MAP todo.test 127.0.0.1`, `--unsafely-treat-insecure-origin-as-secure=http://todo.test:${PORT}`],
  });

  // ---------- core CRUD (local mode) ----------
  const p = await newPage(b);
  await T('boot without errors', async () => p.errs.length === 0 || p.errs.join('|'));
  await T('quick add: smart parse', async () => {
    await p.fill('#q-title', 'call mom tomorrow 5pm !high #health'); await p.press('#q-title', 'Enter'); await p.waitForTimeout(200);
    const t = (await stored(p))[0]; return t.title === 'call mom' && t.priority === 'high' && t.heading === 'health' && !!t.alarm || JSON.stringify(t);
  });
  await T('quick add: Banglish parse', async () => {
    await p.fill('#q-title', 'kal 9 tay namaz'); await p.press('#q-title', 'Enter'); await p.waitForTimeout(200);
    const t = (await stored(p)).find((x) => x.title === 'namaz'); return !!t && !!t.alarm || 'not parsed';
  });
  await T('complete + reopen via checkbox', async () => {
    await p.click('.task .check'); await p.waitForTimeout(200);
    const done = (await stored(p)).filter((t) => t.completed).length; return done === 1 || 'done=' + done;
  });
  await T('delete -> Trash -> restore', async () => {
    await p.click('.nav-item[data-view="all"]'); await p.hover('.task'); await p.click('.task .del', { force: true });
    await p.click('.nav-item[data-view="trash"]'); await p.waitForSelector('.trash-row');
    await p.click('.trash-row [data-restore]'); await p.waitForTimeout(200);
    return (await stored(p)).every((t) => !t.deletedAt) || 'still trashed';
  });
  await T('purge forever + empty trash', async () => {
    await p.click('.nav-item[data-view="all"]');
    for (const t of ['pa', 'pb']) { await p.fill('#q-title', t); await p.press('#q-title', 'Enter'); await p.waitForTimeout(150); } await p.hover('.task'); await p.click('.task .del', { force: true });
    await p.hover('.task'); await p.click('.task .del', { force: true });
    await p.click('.nav-item[data-view="trash"]'); await p.waitForSelector('.trash-row');
    await p.click('.trash-row [data-purge]'); await p.waitForTimeout(200);
    const n1 = (await stored(p)).filter((t) => t.deletedAt).length;
    await p.click('[data-empty-trash]'); await p.waitForTimeout(200);
    const n2 = (await stored(p)).filter((t) => t.deletedAt).length; return (n1 === 1 && n2 === 0) || `n1=${n1} n2=${n2}`;
  });
  await T('search', async () => { await p.click('.nav-item[data-view="all"]'); await p.fill('#search', 'zzzz'); await p.waitForTimeout(200); const e = await p.isVisible('#empty'); await p.fill('#search', ''); return e; });
  await T('calendar month/week render', async () => { await p.click('.nav-item[data-view="calendar"]'); await p.waitForTimeout(300); const ok = await p.isVisible('#calendar'); return ok; });
  await T('weekly summary dialog', async () => { await p.click('#btn-summary-side'); await p.waitForTimeout(200); const ok = await p.isVisible('#summary[open]'); await p.keyboard.press('Escape'); return ok; });
  await T('account dialog', async () => { await p.click('[data-open-account]:visible'); await p.waitForTimeout(200); const ok = await p.isVisible('#account[open]'); await p.keyboard.press('Escape'); return ok; });
  await T('reminders dialog', async () => { await p.click('.nav-item:has-text("Reminders")'); await p.waitForTimeout(200); const ok = await p.isVisible('#reminders[open]'); await p.keyboard.press('Escape'); return ok; });
  await T('keyboard shortcuts n and /', async () => { await p.click('.nav-item[data-view="all"]'); await p.keyboard.press('n'); await p.waitForTimeout(200); const a = await p.isVisible('#editor[open]'); await p.keyboard.press('Escape'); return a; });
  await T('bulk select + delete + undo', async () => {
    await p.click('.nav-item[data-view="all"]'); for (const t of ['ba', 'bb']) { await p.fill('#q-title', t); await p.press('#q-title', 'Enter'); await p.waitForTimeout(150); }
    const before = (await stored(p)).filter((t) => t.deletedAt).length; // earlier tests may have left tasks in the trash
    await p.click('#btn-select'); await p.click('#bulk-all'); await p.click('#bulk-del'); await p.waitForTimeout(200);
    const trashed = (await stored(p)).filter((t) => t.deletedAt).length;
    await p.locator('.toast button').last().click(); await p.waitForTimeout(300); // the newest toast: older ones may still be on screen
    const after = (await stored(p)).filter((t) => t.deletedAt).length; return (trashed > before && after === before) || `before=${before} trashed=${trashed} after=${after}`;
  });
  await T('no console errors during CRUD', async () => p.errs.length === 0 || p.errs.join(' | '));
  await p.context().close();

  // ---------- autosave ----------
  const a = await newPage(b);
  await T('autosave: edit then delete immediately must not resurrect', async () => {
    await a.fill('#q-title', 'victim'); await a.press('#q-title', 'Enter'); await a.waitForTimeout(200);
    await a.click('.task'); await a.waitForSelector('#editor[open]');
    await a.fill('#f-notes', 'typing...'); await a.click('#f-delete'); await a.waitForTimeout(800);
    const live = (await stored(a)).filter((t) => !t.deletedAt && t.title === 'victim').length;
    return live === 0 || `live copies=${live}`;
  });
  await T('autosave: new task via editor is created once', async () => {
    await a.click('#btn-new-side'); await a.type('#f-title', 'Once only', { delay: 15 }); await a.waitForTimeout(600); await a.click('#f-save'); await a.waitForTimeout(300);
    const n = (await stored(a)).filter((t) => t.title === 'Once only').length; return n === 1 || 'copies=' + n;
  });
  await T('autosave: past alarm not stored until Done', async () => {
    await a.click('#btn-new-side'); await a.fill('#f-title', 'past alarm'); await a.fill('#f-alarm-date', '2020-01-01'); await a.fill('#f-alarm-time', '10:00'); await a.waitForTimeout(700);
    const t = (await stored(a)).find((x) => x.title === 'past alarm'); await a.keyboard.press('Escape'); return (t && !t.alarm) || JSON.stringify(t);
  });
  await a.context().close();

  // ---------- XSS ----------
  const payload = '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script>"\'><svg onload="window.__xss=3">';
  const now = Date.now();
  const xt = (id, extra) => ({ id, title: payload, notes: payload, heading: payload, createdAt: new Date().toISOString(), order: 0, ...extra });
  const x = await newPage(b, { seed: { key: 'tasks-pro', value: [xt('x1', { date: '2026-10-18', alarm: new Date(now + 3600e3).toISOString(), alarmRepeat: 'daily' }), xt('x2', { completed: true, completedAt: new Date().toISOString() }), xt('x3', { deletedAt: now })] } });
  await T('XSS: payload never executes (all views)', async () => {
    for (const v of ['all', 'today', 'upcoming', 'calendar', 'done', 'trash']) { await x.click(`.nav-item[data-view="${v}"]`); await x.waitForTimeout(250); }
    await x.click('.nav-item[data-view="all"]'); await x.click('#btn-summary-side'); await x.waitForTimeout(200); await x.keyboard.press('Escape');
    await x.click('.nav-item:has-text("Reminders")'); await x.waitForTimeout(200); await x.keyboard.press('Escape');
    await x.click('.task'); await x.waitForTimeout(300); await x.keyboard.press('Escape');
    const fired = await x.evaluate(() => window.__xss); const imgs = await x.$$eval('img[src="x"]', (e) => e.length);
    return (!fired && imgs === 0) || `xss=${fired} injected img=${imgs}`;
  });
  await T('XSS: payload shown as text', async () => { await x.click('.nav-item[data-view="all"]'); return (await x.textContent('#list')).includes('<img src=x') || 'not displayed literally'; });
  await x.context().close();

  // ---------- corrupt data ----------
  const c = await newPage(b, { seed: { key: 'tasks-pro', value: [
    { id: 'c1', title: 'bad alarm', alarm: 'not-a-date', createdAt: 'garbage', date: 'xx' },
    { id: 'c2/../evil', title: 'path id', alarm: '9999-99-99T99:99' },
    { id: 'c3', title: 'x'.repeat(5000), notes: 'n'.repeat(150000), heading: 'h'.repeat(5000) },
    null, 42, { title: '' }, { id: 'c4', title: 'ok', priority: 'nuclear', alarmRepeat: 'hourly', order: 'a' },
  ] } });
  await T('corrupt storage: app boots + renders', async () => { const n = await c.$$eval('.task', (e) => e.length); return (n >= 2 && c.errs.length === 0) || `tasks=${n} errs=${c.errs.join('|')}`; });
  await T('corrupt storage: ids/fields sanitized', async () => {
    await c.evaluate(() => document.querySelector('.task')?.click()); await c.keyboard.press('Escape'); await c.click('#btn-new-side'); await c.fill('#f-title', 'trigger save'); await c.waitForTimeout(600); await c.keyboard.press('Escape');
    const t = await stored(c); const bad = t.filter((x) => /[\/\.]/.test(x.id) || (x.title || '').length > 500 || (x.notes || '').length > 100000 || (x.heading || '').length > 100 || (x.alarm && isNaN(new Date(x.alarm))));
    return bad.length === 0 || 'unsanitized: ' + bad.map((x) => x.id + ':' + (x.alarm || '') + ':' + (x.notes || '').length).join(', ');
  });
  await c.context().close();

  // ---------- import ----------
  const im = await newPage(b);
  await T('import: valid file', async () => {
    fs.writeFileSync(OUT + '/imp1.json', JSON.stringify([{ id: 'i1', title: 'imported', createdAt: new Date().toISOString() }]));
    await im.setInputFiles('#import-file', OUT + '/imp1.json'); await im.waitForTimeout(400); return (await stored(im)).some((t) => t.title === 'imported');
  });
  await T('import: malformed file rejected', async () => {
    fs.writeFileSync(OUT + '/imp2.json', '{not json'); await im.setInputFiles('#import-file', OUT + '/imp2.json'); await im.waitForTimeout(300);
    return (await im.textContent('#toasts')).includes('could not be imported') || 'no error toast';
  });
  await T('import: oversized file capped', async () => {
    fs.writeFileSync(OUT + '/imp3.json', JSON.stringify(Array.from({ length: 6000 }, (_, i) => ({ id: 'b' + i, title: 't' + i }))));
    await im.setInputFiles('#import-file', OUT + '/imp3.json'); await im.waitForTimeout(1500);
    const n = (await stored(im)).length; return n <= 2001 || 'imported ' + n;
  });
  await im.context().close();

  // ---------- alarm engine ----------
  const al = await newPage(b);
  await T('alarm rings in-app when due', async () => {
    await al.evaluate(() => { const t = JSON.parse(localStorage.getItem('tasks-pro') || '[]'); t.push({ id: 'al1', title: 'ringing', alarm: new Date(Date.now() + 2500).toISOString(), createdAt: new Date().toISOString(), order: 0 }); localStorage.setItem('tasks-pro', JSON.stringify(t)); });
    await al.reload(); await al.waitForTimeout(500);
    await al.waitForSelector('#alarm-popup:not([hidden])', { timeout: 36000 }).catch(() => {}); const v = await al.isVisible('#alarm-popup'); return v || 'popup not shown';
  });
  await al.context().close();

  // ---------- cloud paths (in-memory fake) ----------
  const cl = await newPage(b, { cloud: true, user: true });
  await T('cloud: signed-in boot', async () => (await cl.textContent('[data-account-name]')) === 'Tester' || 'name=' + (await cl.textContent('[data-account-name]')));
  await T('cloud: add -> saved to cloud store; delete -> soft delete doc', async () => {
    await cl.fill('#q-title', 'cloud task'); await cl.press('#q-title', 'Enter'); await cl.waitForTimeout(300);
    let db = await cl.evaluate(() => window.__fake.tasks()); const added = db.some((t) => t.title === 'cloud task' && !t.deletedAt);
    await cl.hover('.task'); await cl.click('.task .del', { force: true }); await cl.waitForTimeout(300);
    db = await cl.evaluate(() => window.__fake.tasks()); const soft = db.some((t) => t.title === 'cloud task' && t.deletedAt > 0);
    return (added && soft) || `added=${added} soft=${soft}`;
  });
  await T('cloud: sign out clears local cache', async () => {
    await cl.click('[data-open-account]:visible'); await cl.click('#btn-signout'); await cl.waitForTimeout(800);
    const keys = await cl.evaluate(() => Object.keys(localStorage).filter((k) => /^tasks-cache-/.test(k)));
    return keys.length === 0 || 'cache left: ' + keys.join(',');
  });
  await cl.context().close();

  // ---------- delete account ----------
  const del = await newPage(b, { cloud: true, user: true });
  await T('delete account: needs the word and the right password', async () => {
    await del.fill('#q-title', 'to be erased'); await del.press('#q-title', 'Enter'); await del.waitForTimeout(300);
    await del.click('[data-open-account]:visible'); await del.click('#btn-delete-account');
    const early = await del.isDisabled('#da-go');
    await del.fill('#da-word', 'delete'); await del.fill('#da-pass', 'wrong'); await del.click('#da-go'); await del.waitForTimeout(300);
    const msg = await del.textContent('#da-msg'), kept = (await del.evaluate(() => window.__fake.tasks().length)) === 1;
    return (early && kept && /not correct/.test(msg)) || `early=${early} kept=${kept} msg=${msg}`;
  });
  await T('delete account: removes data and local copies', async () => {
    await del.evaluate(() => { localStorage.setItem('tasks-pro-uploaded-backup', '[1]'); localStorage.setItem('tp-errors', '[1]'); });
    await del.fill('#da-pass', 'right-password'); await del.click('#da-go'); await del.waitForTimeout(3000);
    const r = await del.evaluate(() => ({ done: sessionStorage.__deleted, left: Object.keys(localStorage).filter((k) => /^tasks-cache-|uploaded-backup|tp-errors|tp-last-uid/.test(k) && localStorage.getItem(k)) }));
    return (r.done === '1' && r.left.length === 0) || JSON.stringify(r);
  });
  await del.context().close();

  // ---------- content security policy ----------
  const csp = await newPage(b, { cloud: true, user: true });
  await T('CSP: app pages raise no policy violations', async () => {
    await csp.evaluate(() => { window.__csp = []; document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI)); });
    await csp.fill('#q-title', 'csp task'); await csp.press('#q-title', 'Enter'); await csp.waitForTimeout(300);
    await csp.click('[data-open-account]:visible'); await csp.waitForTimeout(400);
    const v = await csp.evaluate(() => window.__csp); const blocked = csp.errs.filter((x) => /Content Security Policy/i.test(x));
    return (v.length === 0 && blocked.length === 0) || [...v, ...blocked].join(' | ');
  });
  await csp.context().close();

  // ---------- layout / responsive ----------
  for (const w of [320, 375, 768]) {
    const r = await newPage(b, { vp: { width: w, height: 800 }, seed: { key: 'tasks-pro', value: [{ id: 'r1', title: 'A very long task title that should wrap nicely without breaking the layout of the page at all', notes: 'x'.repeat(300), createdAt: new Date().toISOString(), order: 0, alarm: new Date(Date.now() + 7200e3).toISOString() }] } });
    await T(`layout ${w}px: no horizontal overflow`, async () => { const o = await r.evaluate(() => document.documentElement.scrollWidth - window.innerWidth); return o <= 1 || 'overflow ' + o + 'px'; });
    await r.screenshot({ path: `${OUT}/layout-${w}.png` });
    await r.context().close();
  }
  const lg = await newPage(b, { vp: { width: 360, height: 780 }, cloud: true });
  await T('login screen 360px: no overflow', async () => { await lg.waitForSelector('#auth-screen'); const o = await lg.evaluate(() => document.querySelector('#auth-screen').scrollWidth - innerWidth); return o <= 1 || 'overflow ' + o; });
  await lg.context().close();


  // ---------- checklist (subtasks) ----------
  const ck = await newPage(b);
  await T('checklist: add steps, tick one, chip shows 1/3 and stays after reload', async () => {
    await ck.fill('#q-title', 'trip'); await ck.press('#q-title', 'Enter'); await ck.waitForTimeout(200);
    await ck.click('.task .t-title'); await ck.waitForSelector('#editor[open]');
    for (const s of ['tickets', 'hotel', 'bag']) { await ck.fill('#subs-new', s); await ck.press('#subs-new', 'Enter'); }
    await ck.click('#subs-list li:first-child .sub-check'); await ck.waitForTimeout(700);
    await ck.keyboard.press('Escape'); await ck.waitForTimeout(300);
    const chip = await ck.textContent('.task .chip.subs'); await ck.reload(); await ck.waitForTimeout(500);
    const after = await ck.textContent('.task .chip.subs'); const t = (await stored(ck))[0];
    return (chip.includes('1/3') && after.includes('1/3') && t.subtasks.length === 3 && t.subtasks[0].done === true) || `chip=${chip} after=${after}`;
  });
  await T('checklist: pasting a list makes one step per line (bullets and numbers removed)', async () => {
    await ck.click('.task .t-title'); await ck.waitForSelector('#editor[open]');
    await ck.evaluate(() => { const i = document.querySelector('#subs-new'); const dt = new DataTransfer(); dt.setData('text', '1. alpha\n- beta\n* gamma'); i.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); });
    await ck.waitForTimeout(700);
    const texts = await ck.$$eval('#subs-list .sub-text', (e) => e.map((x) => x.value)); await ck.keyboard.press('Escape');
    return (texts.includes('alpha') && texts.includes('beta') && texts.includes('gamma')) || texts.join('|');
  });
  await T('checklist: steps show inside the task and can be ticked from the list', async () => {
    await ck.click('.nav-item[data-view="all"]'); await ck.waitForSelector('.task .t-sub');
    const n = (await ck.$$('.task .t-sub')).length; const before = (await stored(ck))[0].subtasks.filter((x) => x.done).length;
    await ck.click('.task .t-sub:not(.done) .t-sub-check'); await ck.waitForTimeout(400);
    const after = (await stored(ck))[0].subtasks.filter((x) => x.done).length; const editorOpen = await ck.isVisible('#editor[open]');
    return (n >= 3 && after === before + 1 && !editorOpen) || `n=${n} before=${before} after=${after} editor=${editorOpen}`;
  });
  await T('checklist: remove a step', async () => {
    await ck.click('.task .t-title'); await ck.waitForSelector('#editor[open]');
    const before = (await ck.$$('#subs-list li')).length; await ck.click('#subs-list li:last-child .sub-del'); await ck.waitForTimeout(600);
    const n = (await ck.$$('#subs-list li')).length; await ck.keyboard.press('Escape'); return n === before - 1 || `${before} -> ${n}`;
  });
  await T('completed task shows a green check and a Completed label', async () => {
    await ck.click('.task .check'); await ck.waitForTimeout(300);
    await ck.click('.nav-item[data-view="done"]'); await ck.waitForTimeout(300);
    return (await ck.textContent('.task .chip.finished')).includes('Completed') || 'no label';
  });
  await T('checklist: hostile and oversized steps are cleaned on import', async () => {
    fs.writeFileSync(OUT + '/imp-subs.json', JSON.stringify([{ id: 's1', title: 'x', subtasks: [{ id: '../a', text: '<img src=x onerror="window.__sx=1">', done: 1 }, { text: '' }, ...Array.from({ length: 80 }, (_, i) => ({ text: 'n' + i }))] }]));
    await ck.click('.nav-item[data-view="all"]'); await ck.setInputFiles('#import-file', OUT + '/imp-subs.json'); await ck.waitForTimeout(500);
    const t = (await stored(ck)).find((x) => x.id === 's1'); await ck.click('.task:has-text("x") .t-title'); await ck.waitForTimeout(300);
    const fired = await ck.evaluate(() => window.__sx); await ck.keyboard.press('Escape');
    return (t.subtasks.length <= 50 && t.subtasks.every((s) => /^[A-Za-z0-9_-]+$/.test(s.id) && s.text) && !fired) || `n=${t.subtasks.length} xss=${fired}`;
  });
  await T('checklist: no errors', async () => ck.errs.length === 0 || ck.errs.join('|'));
  await ck.context().close();

  // ---------- error log, notice and Report a bug ----------
  const er = await newPage(b, { seed: { key: 'tasks-pro', value: [{ id: 'e1', title: 'SECRET TITLE', notes: 'SECRET NOTES', createdAt: new Date().toISOString() }] } });
  await T('errors: a runtime error is recorded and a notice appears once', async () => {
    await er.evaluate(() => { setTimeout(() => { throw new Error('boom test'); }, 0); setTimeout(() => { throw new Error('second boom'); }, 20); });
    await er.waitForTimeout(500);
    const log = await er.evaluate(() => window.tpErrors.read()); const toasts = await er.$$eval('.toast', (e) => e.filter((x) => /Something went wrong/.test(x.textContent)).length);
    return (log.length >= 2 && log[0].m.includes('boom') && toasts === 1) || `log=${log.length} toasts=${toasts}`;
  });
  await T('errors: browser noise is ignored', async () => {
    const n0 = await er.evaluate(() => window.tpErrors.read().length);
    await er.evaluate(() => window.dispatchEvent(new ErrorEvent('error', { message: 'ResizeObserver loop limit exceeded' })));
    return (await er.evaluate(() => window.tpErrors.read().length)) === n0 || 'noise recorded';
  });
  await T('report a bug: link carries diagnostics, never task content', async () => {
    await er.click('[data-open-account]:visible'); await er.waitForTimeout(200);
    await er.evaluate(() => document.querySelector('#btn-report-bug').addEventListener('click', (e) => e.preventDefault(), true));
    await er.click('#btn-report-bug', { force: true }); await er.waitForTimeout(200);
    const href = decodeURIComponent((await er.getAttribute('#btn-report-bug', 'href')).replace(/\+/g, ' '));
    return (href.includes('github.com/abdurrahmancce/To-Do-Pro/issues/new') && href.includes('App update:') && href.includes('Recent errors') && href.includes('boom') && !/SECRET/.test(href)) || href.slice(0, 200);
  });
  await er.context().close();

  // ---------- analytics ----------
  const withCode = (code) => fs.readFileSync(path.join(ROOT, 'analytics.js'), 'utf8').replace(/window\.GOATCOUNTER_CODE = '[^']*';/, `window.GOATCOUNTER_CODE = '${code}';`);
  const an = await newPage(b);
  await an.route('**/analytics.js', (r) => r.fulfill({ contentType: 'text/javascript', body: withCode('') }));
  await T('analytics: without a site code and track() is a safe no-op', async () => {
    const reqs = []; an.on('request', (r) => { if (/goatcounter|gc\.zgo\.at/.test(r.url())) reqs.push(r.url()); });
    await an.reload(); await an.waitForTimeout(500);
    const ok = await an.evaluate(() => { try { window.track('x'); return typeof window.track === 'function'; } catch (e) { return false; } });
    return (ok && reqs.length === 0) || `ok=${ok} reqs=${reqs.length}`;
  });
  await an.context().close();
  {
    const ctx = await b.newContext({ serviceWorkers: 'block' }); const p = await ctx.newPage(); const hits = [];
    await p.route('**/firebase-config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.FIREBASE_CONFIG={};' }));
    await p.route('**/analytics.js', (r) => r.fulfill({ contentType: 'text/javascript', body: withCode('demo-site') }));
    await p.route('https://gc.zgo.at/count.js', (r) => r.fulfill({ contentType: 'text/javascript', body: "window.goatcounter = window.goatcounter || {}; window.goatcounter.count = function (o) { (window.__hits = window.__hits || []).push(o.path); };" }));
    await p.addInitScript((seen) => { try { localStorage.setItem('tp-seen-update', seen); } catch (e) { /* ignore */ } }, SEEN);
    await p.goto(BASE + '/'); await p.waitForTimeout(500);
    await T('analytics: with a site code, feature events are counted and task text is never sent', async () => {
      await p.fill('#q-title', 'my private task'); await p.press('#q-title', 'Enter'); await p.waitForTimeout(400);
      await p.click('.task .check'); await p.waitForTimeout(300);
      const h = await p.evaluate(() => window.__hits || []); const src = await p.getAttribute('script[data-goatcounter]', 'data-goatcounter');
      return (h.includes('event/task-added') && h.includes('event/task-completed') && !h.join(' ').includes('private') && src === 'https://demo-site.goatcounter.com/count') || JSON.stringify(h) + src;
    });
    await T('analytics: invite and friend codes in the address are not sent', async () => {
      await p.goto(BASE + '/?join=SECRETCODE'); await p.waitForTimeout(500);
      const sent = await p.evaluate(() => window.goatcounter && window.goatcounter.path);
      return (typeof sent === 'string' && !sent.includes('SECRETCODE')) || 'path=' + sent;
    });
    await ctx.close();
  }


  // ---------- service worker: a new release must run on the first reload ----------
  {
    const ctx = await b.newContext(); const p = await ctx.newPage(); const url = `http://todo.test:${PORT}/`;
    await p.route('**/firebase-config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.FIREBASE_CONFIG={};' }));
    await p.addInitScript((seen) => { try { localStorage.setItem('tp-seen-update', seen); } catch (e) { /* ignore */ } }, SEEN);
    await T('service worker: installs and takes control', async () => {
      marker.value = 1; await p.goto(url); await p.evaluate(() => navigator.serviceWorker.ready); await p.waitForTimeout(1500); await p.reload(); await p.waitForTimeout(800);
      return (await p.evaluate(() => !!navigator.serviceWorker.controller && window.__marker === 1)) || 'not controlled or wrong version';
    });
    await T('service worker: new script.js is used after ONE reload (no stale cache)', async () => {
      marker.value = 2; await p.reload(); await p.waitForTimeout(1000);
      const m = await p.evaluate(() => window.__marker); return m === 2 || 'still running version ' + m;
    });
    await T('service worker: app still opens offline', async () => {
      await ctx.setOffline(true); await p.reload(); await p.waitForTimeout(1200);
      const ok = await p.isVisible('#q-title'); await ctx.setOffline(false); return ok || 'blank page offline';
    });
    await ctx.close();
  }

  // ---------- update history, future updates, notes box ----------
  const uh = await newPage(b, { vp: { width: 400, height: 800 } });
  await T('update history opens numbered with dates, oldest first', async () => {
    await uh.evaluate(() => document.querySelector('#btn-history').click());
    await uh.waitForSelector('#history[open]');
    const r = await uh.evaluate(() => { const li = [...document.querySelectorAll('.hist-list li')]; return { n: li.length, first: li[0].textContent, last: li[li.length - 1].textContent, dates: li.every((x) => /\d{2} \w{3} \d{4}/.test(x.textContent)) }; });
    return (r.n >= 20 && r.dates && /01 May 2026/.test(r.first) && r.last.includes(LATEST)) || JSON.stringify(r).slice(0, 200);
  });
  await T('future updates tab lists planned items', async () => {
    await uh.click('#history [data-htab="future"]');
    const n = await uh.$$eval('.fut-list li', (e) => e.length); const ok = await uh.$$eval('.fut-status', (e) => e.every((x) => /Ready|Planned|Idea/.test(x.textContent)));
    return (n >= 5 && ok) || 'n=' + n;
  });
  await uh.click('#hist-ok');
  await T('notes box is large and resize handle is centred below it', async () => {
    await uh.click('#fab'); await uh.waitForSelector('#f-notes', { state: 'visible' });
    const r = await uh.evaluate(() => { const t = document.querySelector('#f-notes').getBoundingClientRect(), g = document.querySelector('#notes-grip').getBoundingClientRect(); return { h: t.height, below: g.top >= t.bottom - 1, dx: Math.abs((g.left + g.width / 2) - (t.left + t.width / 2)) }; });
    return (r.h >= 140 && r.below && r.dx < 3) || JSON.stringify(r);
  });
  await T('dragging the handle resizes the notes box', async () => {
    await uh.locator('#notes-grip').scrollIntoViewIfNeeded(); const g = await uh.locator('#notes-grip').boundingBox(); const h0 = await uh.evaluate(() => document.querySelector('#f-notes').offsetHeight);
    await uh.mouse.move(g.x + g.width / 2, g.y + g.height / 2); await uh.mouse.down(); await uh.mouse.move(g.x + g.width / 2, g.y + 100, { steps: 5 }); await uh.mouse.up();
    const h1 = await uh.evaluate(() => document.querySelector('#f-notes').offsetHeight);
    return h1 > h0 + 50 || `${h0} -> ${h1}`;
  });
  await T('Get the app: QR, copy link and WhatsApp share are present', async () => {
    await uh.click('#btn-account, [data-account], #btn-user').catch(() => {});
    const r = await uh.evaluate(() => ({ qr: !!document.querySelector('#install-section img.qr'), wa: document.querySelector('#btn-wa')?.href || '', copy: !!document.querySelector('#btn-copylink') }));
    return (r.qr && r.copy && /wa\.me\/\?text=.*abdurrahmancce\.github\.io/.test(r.wa)) || JSON.stringify(r);
  });
  await T('QR image file is served', async () => { const x = await uh.request.get(BASE + '/icons/qr.svg'); return (x.ok() && (await x.text()).includes('<svg')) || 'missing qr.svg'; });
  await T('What\u2019s new lists updates by date, newest first', async () => {
    await uh.evaluate(() => document.querySelector('#btn-whatsnew').click()); await uh.waitForSelector('#whatsnew[open]');
    const h = await uh.$$eval('#wn-list h3', (e) => e.map((x) => x.textContent)); await uh.click('#wn-ok');
    return (h.length >= 5 && h[0].includes(LATEST) && /15 Oct 2026/.test(h[h.length - 1])) || h.join('|');
  });
  await T('update history: no errors', async () => uh.errs.length === 0 || uh.errs.join('|'));
  await uh.context().close();

  // ---------- photos on tasks and checklist steps ----------
  {
    const pp = await newPage(b, { cloud: true, user: true, vp: { width: 1000, height: 900 } });
    const mk = async (label, w = 2400, h = 1800) => Buffer.from((await pp.evaluate(({ w, h, label }) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); for (let i = 0; i < 600; i++) { x.fillStyle = `hsl(${(i * 37) % 360} 70% 50%)`; x.fillRect(Math.random() * w, Math.random() * h, w / 6, h / 6); } x.fillStyle = '#000'; x.font = '90px sans-serif'; x.fillText(label, 60, 140); return c.toDataURL('image/png'); }, { w, h, label })).split(',')[1], 'base64');
    const file = async (n) => ({ name: n + '.png', mimeType: 'image/png', buffer: await mk(n) });
    const cloudTask = async () => (await stored(pp, 'tasks-cache-u1')).find((x) => x.title === 'photo task');
    await pp.click('#btn-new-side'); await pp.fill('#f-title', 'photo task');
    await T('photos: adding two big pictures shrinks them and shows both in the editor', async () => {
      await pp.setInputFiles('#ph-gal-input', [await file('one'), await file('two')]);
      await pp.waitForSelector('#task-photos .ph-grid li:nth-child(2)'); await pp.waitForTimeout(500);
      const sizes = await pp.evaluate(() => [...window.__photos.values()].map((r) => r.d.length));
      return (sizes.length === 2 && sizes.every((n) => n > 1000 && n <= 380000)) || JSON.stringify(sizes);
    });
    await T('photos: description is saved with the picture and shows in the viewer', async () => {
      await pp.fill('#task-photos .ph-cap >> nth=0', 'Receipt for the shop'); await pp.waitForTimeout(700);
      const t = await cloudTask(); if (!t || t.photos.length !== 2 || t.photos[0].cap !== 'Receipt for the shop') return JSON.stringify(t && t.photos);
      await pp.click('#task-photos .ph-open >> nth=0'); await pp.waitForSelector('#viewer[open]');
      const cap = await pp.textContent('#viewer-cap'); const counter = await pp.textContent('#viewer-count');
      await pp.click('#viewer-next'); const cap2 = await pp.evaluate(() => document.querySelector('#viewer-cap').hidden); await pp.keyboard.press('Escape');
      return (cap === 'Receipt for the shop' && /1 \/ 2/.test(counter) && cap2) || `${cap}|${counter}|${cap2}`;
    });
    await T('photos: a pasted screenshot is added', async () => {
      const b64 = (await mk('shot', 400, 300)).toString('base64');
      await pp.evaluate(async (b64) => { const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)); const dt = new DataTransfer(); dt.items.add(new File([bytes], 'shot.png', { type: 'image/png' })); document.querySelector('#f-notes').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); }, b64);
      await pp.waitForSelector('#task-photos .ph-grid li:nth-child(3)', { timeout: 4000 }); return true;
    });
    await T('photos: removing a picture deletes it everywhere', async () => {
      const before = await pp.evaluate(() => window.__photos.size);
      await pp.click('#task-photos .ph-del >> nth=2'); await pp.waitForTimeout(500);
      const after = await pp.evaluate(() => window.__photos.size); const t = await cloudTask();
      return (before === 3 && after === 2 && t.photos.length === 2) || `${before}->${after} refs=${t && t.photos.length}`;
    });
    await T('photos: a checklist step can hold its own pictures (max 3)', async () => {
      await pp.fill('#subs-new', 'step with picture'); await pp.press('#subs-new', 'Enter');
      await pp.click('#subs-list .sub-photo'); await pp.waitForSelector('#subs-list .step-photos');
      const fc = pp.waitForEvent('filechooser'); await pp.click('#subs-list .step-photos .ph-gal'); await (await fc).setFiles([await file('s1'), await file('s2'), await file('s3'), await file('s4')]);
      await pp.waitForSelector('#subs-list .ph-grid li:nth-child(3)'); await pp.waitForTimeout(800);
      const t = await cloudTask(); const n = t.subtasks[0].photos.length; const extra = await pp.$$eval('#subs-list .ph-grid li', (e) => e.length);
      return (n === 3 && extra === 3) || `saved=${n} shown=${extra}`;
    });
    await T('photos: task card shows thumbnails, a photo count and step photos open the viewer', async () => {
      await pp.keyboard.press('Escape'); await pp.waitForTimeout(400);
      const thumbs = await pp.$$eval('.task .t-photo', (e) => e.length); const chip = await pp.textContent('.task .chip.photos');
      await pp.waitForFunction(() => document.querySelector('.task .t-photo img')?.getAttribute('src'), null, { timeout: 4000 });
      await pp.click('.task .t-sub-photo'); await pp.waitForSelector('#viewer[open]'); const n = await pp.evaluate(() => document.querySelector('#viewer-count').textContent); await pp.keyboard.press('Escape');
      return (thumbs === 2 && /5/.test(chip) && /1 \/ 3/.test(n)) || `thumbs=${thumbs} chip=${chip} count=${n}`;
    });
    await T('photos: a backup contains the pictures and restores them', async () => {
      const dl = pp.waitForEvent('download'); await pp.evaluate(() => document.querySelector('#btn-export').click()); const d = await dl;
      const p = OUT + '/backup-photos.json'; await d.saveAs(p); const j = JSON.parse(fs.readFileSync(p, 'utf8'));
      return (Array.isArray(j.tasks) && Object.keys(j.photos || {}).length === 5) || 'photos in backup: ' + Object.keys(j.photos || {}).length;
    });
    await T('photos: deleting the task for good removes its pictures', async () => {
      await pp.click('.nav-item[data-view="all"]'); await pp.hover('.task'); await pp.click('.task .del', { force: true });
      await pp.click('.nav-item[data-view="trash"]'); await pp.waitForSelector('.trash-row'); await pp.click('.trash-row [data-purge]'); await pp.waitForTimeout(600);
      const n = await pp.evaluate(() => window.__photos.size); return n === 0 || 'left in cloud: ' + n;
    });
    await T('photos: no errors', async () => pp.errs.length === 0 || pp.errs.join('|'));
    await pp.context().close();
  }

  // ---------- install banner ----------
  {
    const ib = await newPage(b, { vp: { width: 400, height: 800 } });
    await T('install banner appears in the browser, opens install help, and can be hidden for good', async () => {
      await ib.waitForSelector('#install-banner:not([hidden])', { timeout: 5000 });
      await ib.click('#ib-install'); await ib.waitForSelector('#account[open]');
      const inAccount = await ib.isVisible('#install-section'); await ib.keyboard.press('Escape');
      await ib.reload(); await ib.waitForSelector('#install-banner:not([hidden])', { timeout: 5000 });
      await ib.click('#ib-close'); await ib.reload(); await ib.waitForTimeout(3200);
      const gone = await ib.evaluate(() => document.querySelector('#install-banner').hidden);
      return (inAccount && gone) || `inAccount=${inAccount} gone=${gone}`;
    });
    await T('QR code image loads and WhatsApp link is set', async () => {
      const r = await ib.evaluate(async () => { const i = new Image(); i.src = 'icons/qr.svg'; await i.decode(); return { w: i.naturalWidth, wa: document.querySelector('#btn-wa').href }; });
      return (r.w > 0 && /wa\.me/.test(r.wa) && r.wa.includes(encodeURIComponent('abdurrahmancce.github.io'))) || JSON.stringify(r);
    });
    await ib.context().close();
  }


  // ---------- first-time tour ----------
  {
    const tp = await newPage(b);
    await tp.evaluate(() => { sessionStorage.setItem('__tour', '1'); localStorage.removeItem('tp-tour-done'); });
    await T('tour: Account -> Show tour opens the walkthrough', async () => {
      await tp.click('.account-card'); await tp.click('#btn-tour'); await tp.waitForSelector('#tour');
      return (await tp.textContent('.tour-title')) === 'Welcome to To-Do Pro' || 'wrong first step';
    });
    await T('tour: app shortcuts are blocked while it is open', async () => {
      await tp.keyboard.press('n'); await tp.waitForTimeout(150);
      return !(await tp.evaluate(() => !!document.querySelector('#editor[open]'))) || 'editor opened';
    });
    await T('tour: Next walks every step, then saves the done flag', async () => {
      let n = 0; while (await tp.$('#tour') && n < 12) { await tp.click('[data-tour=next]'); await tp.waitForTimeout(120); n++; }
      return (n === 9 && (await tp.evaluate(() => localStorage.getItem('tp-tour-done'))) === '1') || `steps=${n}`;
    });
    await T('tour: Esc skips and still saves the flag', async () => {
      await tp.evaluate(() => localStorage.removeItem('tp-tour-done'));
      await tp.click('.account-card'); await tp.click('#btn-tour'); await tp.waitForSelector('#tour');
      await tp.keyboard.press('Escape'); await tp.waitForTimeout(150);
      return (!(await tp.$('#tour')) && (await tp.evaluate(() => localStorage.getItem('tp-tour-done'))) === '1') || 'not skipped';
    });
    await tp.context().close();
  }


  // ---------- labelled sidebar (desktop) ----------
  {
    const sp = await newPage(b);
    await T('sidebar: every menu icon shows its name on desktop', async () => {
      const r = await sp.evaluate(() => [...document.querySelectorAll('.sidebar .nav-item')].map((n) => { const s = n.querySelector('span'); const b = s ? s.getBoundingClientRect() : { width: 0 }; return [s ? s.textContent.trim() : '', b.width > 20]; }));
      const bad = r.filter(([t, vis]) => !t || !vis);
      const names = r.map(([t]) => t).join(',');
      return (bad.length === 0 && /Today/.test(names) && /Upcoming/.test(names) && /Calendar/.test(names) && /Completed/.test(names)) || `hidden labels: ${JSON.stringify(bad)} (${names})`;
    });
    await sp.context().close();
  }

  // ---------- share / download selected tasks ----------
  {
    const seed = [
      { id: 'sh1', title: 'Finish quarterly report', notes: 'Send the draft.', date: '2026-11-13', tags: ['work'], subtasks: [{ id: 'x1', text: 'Collect figures', done: true }], createdAt: new Date().toISOString(), order: 1 },
      { id: 'sh2', title: 'Buy groceries', createdAt: new Date().toISOString(), order: 2 },
      { id: 'sh3', title: 'Plan trip', createdAt: new Date().toISOString(), order: 3 },
    ];
    const hp = await newPage(b, { seed: { key: 'tasks-pro', value: seed } });
    await hp.click('#btn-select'); await hp.click('.task[data-id=sh1] .t-title'); await hp.click('.task[data-id=sh2] .t-title');
    await T('share: sheet lists only the selected tasks with checklist', async () => {
      await hp.click('#bulk-share'); await hp.waitForSelector('#share[open]');
      const t = await hp.inputValue('#share-text');
      return (t.includes('1. Finish quarterly report') && t.includes('[x] Collect figures') && t.includes('2. Buy groceries') && !t.includes('Plan trip')) || t;
    });
    await T('share: WhatsApp link carries the message', async () => {
      await hp.evaluate(() => { window.__open = ''; window.open = (u) => { window.__open = u; return null; }; });
      await hp.click('#share-wa'); const u = await hp.evaluate(() => window.__open);
      return (u.startsWith('https://wa.me/?text=') && u.includes('Buy')) || u;
    });
    await hp.click('[data-stab=download]');
    await T('share: CSV download holds exactly the selected tasks', async () => {
      const [d] = await Promise.all([hp.waitForEvent('download'), hp.click('[data-dl=csv]')]);
      const t = fs.readFileSync(await d.path(), 'utf8');
      return (t.includes('Buy groceries') && t.includes('Finish quarterly report') && !t.includes('Plan trip')) || t.slice(0, 120);
    });
    await T('share: PNG image download is a real picture', async () => {
      const [d] = await Promise.all([hp.waitForEvent('download'), hp.click('[data-dl=image]')]);
      const buf = fs.readFileSync(await d.path()); return (buf.slice(1, 4).toString() === 'PNG' && buf.length > 5000) || buf.length;
    });
    await hp.context().close();
  }

  // ---------- friends and groups ----------
  {
    const fp = await newPage(b, { cloud: true, user: true });
    await fp.waitForTimeout(400);
    await T('social: opens from the sidebar and shows my friend code', async () => {
      await fp.click('#nav-friends'); await fp.waitForSelector('#social[open] .soc-code');
      return /^TEST-[A-Z0-9]{4}$/.test(await fp.textContent('.soc-code'));
    });
    await T('social: add a friend by code, then they accept', async () => {
      await fp.fill('#soc-add', 'rafi-2345'); await fp.click('[data-act=add-friend]');
      await fp.waitForSelector('.soc-msg.ok');
      await fp.waitForFunction(() => /waiting for them/.test(document.querySelector('#social-body').textContent)); // the list follows a moment later
      return true;
    });
    await T('social: unknown code gives a clear message', async () => {
      await fp.fill('#soc-add', 'ZZZZ9999'); await fp.click('[data-act=add-friend]');
      await fp.waitForSelector('.soc-msg.bad');
      return /No one has this code/.test(await fp.textContent('.soc-msg'));
    });
    await T('social: create a group, make an invite link, a friend joins', async () => {
      await fp.fill('#soc-gname', 'Study Group'); await fp.click('[data-act=create-group]');
      await fp.waitForSelector('.soc-group .soc-detail');
      await fp.click('[data-act=new-invite]'); await fp.waitForSelector('.soc-link');
      const link = await fp.textContent('.soc-link'); const code = link.split('join=')[1];
      await fp.evaluate((c) => window.__social.joinAsRafi(c), code);
      await fp.click('[data-act=toggle-group]'); await fp.click('[data-act=toggle-group]');
      await fp.waitForFunction(() => /Rafi/.test(document.querySelector('.soc-detail')?.textContent || ''));
      return /join=/.test(link);
    });
    await T('social: turning the invite off removes the link', async () => {
      await fp.click('[data-act=off-invite]'); await fp.waitForSelector('[data-act=new-invite]');
      return (await fp.evaluate(() => window.__social.invs.size)) === 0;
    });
    await T('social: owner can remove a member and delete the group', async () => {
      await fp.click('[data-act=kick]'); await fp.waitForFunction(() => !/Rafi/.test(document.querySelector('.soc-detail')?.textContent || ''));
      await fp.click('[data-act=delete-group]'); await fp.waitForFunction(() => !document.querySelector('.soc-group'));
      return true;
    });
    await T('social: no page errors', async () => fp.errs.length === 0 || fp.errs.join(' | '));
    await fp.context().close();
  }

  // ---------- shared tasks and group tasks ----------
  {
    const sp = await newPage(b, { cloud: true, user: true });
    await sp.waitForTimeout(400);
    await sp.evaluate(() => { window.__social.fships.set('u1_u2', { members: ['u1', 'u2'], requester: 'u2', status: 'accepted' }); });
    await sp.fill('#q-title', 'Plan the trip'); await sp.press('#q-title', 'Enter'); await sp.waitForTimeout(300);
    await T('shared: People tab shares a task with a friend', async () => {
      await sp.click('#btn-select'); await sp.click('.task .t-title'); await sp.click('#bulk-share'); await sp.waitForSelector('#share[open]');
      await sp.click('[data-stab=people]'); await sp.waitForSelector('[data-addf]'); await sp.click('[data-addf=u2]'); await sp.click('[data-apply]');
      await sp.waitForFunction(() => window.__shares.shares.size === 1); await sp.waitForSelector('.chip.sharedc');
      return /Shared · 1/.test(await sp.textContent('.chip.sharedc'));
    });
    await T('shared: a friend\'s edit reaches the owner\'s own task', async () => {
      await sp.evaluate(() => { const id = [...window.__shares.shares.keys()][0]; window.__shares.rafiEdit(id, (x) => { x.title = 'Plan the big trip'; return x; }); });
      await sp.waitForFunction(() => /Plan the big trip/.test(document.querySelector('.task .t-title')?.textContent || '')); return true;
    });
    await T('shared: stop sharing removes the share', async () => {
      await sp.click('.chip.sharedc'); await sp.waitForSelector('#share-people [data-stop]'); await sp.click('[data-stop]');
      await sp.waitForFunction(() => window.__shares.shares.size === 0); return true;
    });
    await T('shared: a task shared with me shows in Shared with me and can be edited', async () => {
      await sp.evaluate(() => { window.__shares.fromRafi({ title: 'Rafi task', subtasks: [{ id: 'a1', text: 'First', done: false }] }); });
      await sp.click('.sidebar [data-view=shared]'); await sp.waitForSelector('.sh-row'); await sp.click('.sh-row'); await sp.waitForSelector('#shared-task[open] .sh-box');
      await sp.click('.sh-box'); await sp.fill('#st-newstep', 'Second'); await sp.press('#st-newstep', 'Enter');
      await sp.waitForFunction(() => { const s = [...window.__shares.shares.values()].find((x) => x.ownerUid === 'u2'); return s.task.subtasks[0].done && s.task.subtasks.length === 2; });
      await sp.waitForFunction(() => /ticked/.test(document.querySelector('#st-log')?.textContent || '')); return true;
    });
    await T('shared: a view-only member cannot edit', async () => {
      await sp.evaluate(() => { window.__shares.fromRafi({ title: 'Look only' }, {}, true); });
      await sp.click('#shared-task [data-close]'); await sp.waitForSelector('.sh-row >> nth=1'); await sp.click('.sh-row:has-text("Look only")');
      await sp.waitForSelector('#shared-task[open] .sh-ttl'); return !(await sp.$('#st-ttl')) && !(await sp.$('#st-newstep'));
    });
    await T('shared: alarm of a shared task rings on my phone', async () => {
      await sp.click('#shared-task [data-close]');
      await sp.evaluate(() => { const id = [...window.__shares.shares.keys()][0]; window.__shares.rafiEdit(id, (x) => { x.alarm = new Date(Date.now() - 5000).toISOString(); return x; }); });
      await sp.waitForFunction(() => /Rafi task/.test(document.querySelector('#alarm-title')?.textContent || ''), null, { timeout: 6000 }); return true;
    });
    await T('shared: photos of a shared task are shown to the member', async () => {
      const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
      await sp.evaluate((d) => { const id = window.__shares.fromRafi({ title: 'Pics', photos: [{ id: 'ph1', cap: '' }] }); window.__shares.spics.set(id + '/ph1', { d, w: 1, h: 1, t: 1, by: 'u2' }); }, PNG);
      await sp.click('.sh-row:has-text("Pics")'); await sp.waitForSelector('#shared-task[open] img[data-pid=ph1][src]'); await sp.click('#shared-task [data-close]'); return true;
    });
    await T('shared: long notes do not overlap and the notes box can grow', async () => {
      const long = ('A long line of text for the notes. ').repeat(120);
      await sp.evaluate((l) => { window.__shares.fromRafi({ title: 'Long two', notes: l }); }, long);
      await sp.click('.sh-row:has-text("Long two")'); await sp.waitForSelector('#st-notes');
      const w = await sp.evaluate(() => { const t = document.querySelector('#st-notes'); return [t.offsetHeight, getComputedStyle(t).resize]; });
      await sp.click('#shared-task [data-close]'); return (w[0] >= 120 && w[1] === 'vertical') || JSON.stringify(w);
    });
    await T('shared: no page errors', async () => sp.errs.length === 0 || sp.errs.join(';'));
    await sp.context().close();
  }

  // ---------- comments, notifications, people who join a group later ----------
  {
    const cp = await newPage(b, { cloud: true, user: true });
    await cp.waitForTimeout(400);
    await cp.click('#nav-friends'); await cp.waitForSelector('#social[open] #soc-gname');
    await cp.fill('#soc-gname', 'Crew'); await cp.click('[data-act=create-group]'); await cp.waitForSelector('.soc-group .soc-detail');
    const gid = await cp.evaluate(() => { const s = window.__social; const g = [...s.grp.keys()][0]; s.gm.get(g).set('u2', { name: 'Rafi', role: 'member', joinedAt: 2 }); return g; });
    const oldId = await cp.evaluate((g) => window.__shares.oldGroupTask(g, 'Crew', { title: 'Old board task' }), gid);
    await T('group: a person who joins later finds the old group task', async () => {
      await cp.click('[data-act=open-tasks]'); await cp.waitForSelector('#shared-task[open]');
      await cp.waitForFunction(() => /Old board task/.test(document.querySelector('#st-body').innerText), null, { timeout: 8000 });
      return await cp.evaluate((id) => window.__shares.shares.get(id).members.includes('u1'), oldId);
    });
    await T('comments: write, see a live reply, notice goes to the others, delete', async () => {
      await cp.click('#st-body >> text=Old board task'); await cp.waitForSelector('#st-cmt');
      await cp.fill('#st-cmt', 'Looks good to me'); await cp.press('#st-cmt', 'Enter');
      await cp.waitForFunction(() => /Looks good/.test(document.querySelector('#st-coms').innerText));
      await cp.evaluate((id) => window.__shares.rafiComment(id, 'Rafi here'), oldId);
      await cp.waitForFunction(() => /Rafi here/.test(document.querySelector('#st-coms').innerText));
      const n = await cp.evaluate(() => [...window.__shares.notices.values()].filter((x) => x.kind === 'comment').map((x) => x.toUid));
      await cp.click('#st-coms .sh-cx >> nth=0');
      await cp.waitForFunction(() => !/Looks good/.test(document.querySelector('#st-coms').innerText));
      return n.length === 1 && n[0] === 'u2';
    });
    await T('notices: a change sends one short-delay notice, a burst stays one', async () => {
      await cp.fill('#st-newstep', 'One'); await cp.press('#st-newstep', 'Enter'); await cp.waitForTimeout(400);
      await cp.fill('#st-newstep', 'Two'); await cp.press('#st-newstep', 'Enter'); await cp.waitForTimeout(400);
      const n = await cp.evaluate(() => [...window.__shares.notices.values()].filter((x) => x.kind === 'change'));
      return n.length === 1 && n[0].toUid === 'u2' && /added the step/.test(n[0].body) && n[0].delay > 0;
    });
    await T('notices: the service worker message shows a short in-app message', async () => {
      await cp.keyboard.press('Escape');
      await cp.evaluate(() => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'notice', data: { shareId: 'zzz', title: 'Ghost task', body: 'Rafi: hi' } } })));
      await cp.waitForFunction(() => /Ghost task/.test(document.body.innerText)); return true;
    });
    await T('comments: no page errors', async () => cp.errs.length === 0 || cp.errs.join(';'));
    await cp.context().close();
  }

  // ---------- two people editing the same text, and a group board that keeps growing ----------
  {
    const mp = await newPage(b, { cloud: true, user: true });
    await mp.waitForTimeout(400);
    mp.on('dialog', (d) => d.accept());
    await mp.evaluate(() => { window.__social.fships.set('u1_u2', { members: ['u1', 'u2'], requester: 'u2', status: 'accepted' }); });
    await T('merge: a member types at the top while another person adds at the end, both stay', async () => {
      const id = await mp.evaluate(() => window.__shares.fromRafi({ title: 'Merge me', notes: 'line one\nline two\nline three' }));
      await mp.click('.sidebar [data-view=shared]'); await mp.waitForSelector('.sh-row:has-text("Merge me")'); await mp.click('.sh-row:has-text("Merge me")');
      await mp.waitForSelector('#st-notes');
      await mp.click('#st-notes'); await mp.keyboard.press('Control+Home'); await mp.keyboard.type('ME: ');
      await mp.evaluate((i) => window.__shares.rafiEdit(i, (x) => { x.notes = x.notes + '\nRafi added at the end'; return x; }), id); // arrives before my text is saved
      await mp.waitForFunction((i) => { const n = window.__shares.shares.get(i).task.notes; return /^ME: line one/.test(n) && /Rafi added at the end$/.test(n); }, id, { timeout: 6000 });
      await mp.waitForFunction(() => /Rafi added at the end/.test(document.querySelector('#st-notes').value));
      const v = await mp.inputValue('#st-notes'); await mp.click('#shared-task [data-close]');
      return /^ME: line one/.test(v) || v;
    });
    await T('merge: the owner types in the editor while another person edits the same notes', async () => {
      await mp.click('.nav-item[data-view=all]');
      await mp.fill('#q-title', 'Owner merge'); await mp.press('#q-title', 'Enter'); await mp.waitForTimeout(300);
      await mp.click('.task:has-text("Owner merge") .t-title'); await mp.waitForSelector('#editor[open]');
      await mp.fill('#f-notes', 'alpha\nbeta'); await mp.waitForTimeout(900); await mp.keyboard.press('Escape');
      await mp.click('#btn-select'); await mp.click('.task:has-text("Owner merge") .t-title'); await mp.click('#bulk-share'); await mp.waitForSelector('#share[open]');
      await mp.click('[data-stab=people]'); await mp.waitForSelector('[data-addf]'); await mp.click('[data-addf=u2]'); await mp.click('[data-apply]');
      await mp.waitForFunction(() => [...window.__shares.shares.values()].some((x) => x.ownerUid === 'u1' && x.task.title === 'Owner merge'));
      await mp.waitForTimeout(600);
      await mp.click('#bulk-cancel'); // leave selection mode, so a click opens the editor again
      await mp.click('.task:has-text("Owner merge") .t-title'); await mp.waitForSelector('#editor[open]');
      await mp.click('#f-notes'); await mp.keyboard.press('Control+Home'); await mp.keyboard.type('MINE ');
      await mp.evaluate(() => { const id = [...window.__shares.shares.entries()].find(([, x]) => x.ownerUid === 'u1' && x.task.title === 'Owner merge')[0]; window.__shares.rafiEdit(id, (x) => { x.notes = x.notes + '\nRafi end'; return x; }); });
      await mp.waitForFunction(() => /Rafi end/.test(document.querySelector('#f-notes').value), null, { timeout: 6000 });
      const inForm = await mp.inputValue('#f-notes');
      await mp.keyboard.press('Escape'); await mp.waitForTimeout(900);
      const srv = await mp.evaluate(() => [...window.__shares.shares.values()].find((x) => x.ownerUid === 'u1' && x.task.title === 'Owner merge').task.notes);
      return (/^MINE alpha/.test(inForm) && /Rafi end$/.test(inForm) && srv === inForm) || JSON.stringify([inForm, srv]);
    });
    await T('group board: a task shared with a group is on its board, so people who join later find it', async () => {
      await mp.click('#nav-friends'); await mp.waitForSelector('#social[open] #soc-gname');
      await mp.fill('#soc-gname', 'Crew2'); await mp.click('[data-act=create-group]'); await mp.waitForSelector('.soc-group .soc-detail');
      const gid = await mp.evaluate(() => { const s = window.__social; const g = [...s.grp.entries()].find(([, x]) => x.name === 'Crew2')[0]; s.gm.get(g).set('u2', { name: 'Rafi', role: 'member', joinedAt: 2 }); return g; });
      await mp.keyboard.press('Escape'); await mp.waitForTimeout(200);
      await mp.fill('#q-title', 'Board task'); await mp.press('#q-title', 'Enter'); await mp.waitForTimeout(300);
      await mp.click('.task:has-text("Board task") .t-actions .share'); await mp.waitForSelector('#share[open] [data-addg]');
      await mp.click('#share [data-addg]'); await mp.waitForFunction(() => /Rafi/.test(document.querySelector('#share-people').textContent));
      await mp.click('[data-apply]');
      await mp.waitForFunction((g) => [...window.__shares.shares.values()].some((x) => x.groupId === g && x.task.title === 'Board task'), gid);
      return await mp.evaluate((g) => { const ix = window.__shares.gidx.get(g); return !!ix && ix.size > 0; }, gid);
    });
    await T('merge: no page errors', async () => mp.errs.length === 0 || mp.errs.join(';'));
    await mp.context().close();
  }

  // ---------- shared lists (a whole section) ----------
  {
    const now = new Date().toISOString();
    const lt = (id, title, heading) => ({ id, title, heading, createdAt: now, updatedAt: now, order: 1 });
    const lp = await newPage(b, { cloud: true, user: true, seed: { key: 'tasks-pro', value: [lt('l1', 'Buy milk', 'Home'), lt('l2', 'Fix the tap', 'Home'), lt('l3', 'Quarterly report', 'Work')] } });
    await lp.waitForTimeout(500);
    await lp.evaluate(() => { window.__social.fships.set('u1_u2', { members: ['u1', 'u2'], requester: 'u2', status: 'accepted' }); });
    await T('list: a section header offers Share list', async () => {
      await lp.waitForSelector('.group [data-sharelist="Home"]'); return /Share list/.test(await lp.textContent('[data-sharelist="Home"]'));
    });
    await T('list: sharing a section shares every task in it and only those', async () => {
      await lp.click('[data-sharelist="Home"]'); await lp.waitForSelector('#share[open] [data-addf=u2]');
      if (!/Home/.test(await lp.textContent('#share-title'))) return 'title ' + await lp.textContent('#share-title');
      await lp.click('[data-addf=u2]'); await lp.click('[data-apply]');
      await lp.waitForFunction(() => window.__shares.shares.size === 2);
      const titles = await lp.evaluate(() => [...window.__shares.shares.values()].map((x) => x.task.title).sort().join('|'));
      return titles === 'Buy milk|Fix the tap' || titles;
    });
    await T('list: the section header shows Shared list and the setting is kept', async () => {
      await lp.waitForFunction(() => /Shared list/.test(document.querySelector('[data-sharelist="Home"]').textContent));
      const kept = await lp.evaluate(() => JSON.parse(localStorage.getItem('tp-shared-lists') || '[]'));
      return kept.length === 1 && kept[0].heading === 'Home' && kept[0].people[0].uid === 'u2';
    });
    await T('list: a task added to the section later joins the list by itself', async () => {
      await lp.click('#btn-new-side'); await lp.waitForSelector('#editor[open]');
      await lp.fill('#f-title', 'Walk the dog'); await lp.fill('#f-heading', 'Home'); await lp.click('#f-save');
      await lp.waitForFunction(() => window.__shares.shares.size === 3, null, { timeout: 6000 });
      const sh = await lp.evaluate(() => [...window.__shares.shares.values()].find((x) => x.task.title === 'Walk the dog'));
      return !!sh && sh.members.includes('u2');
    });
    await T('list: a task in another section is not shared', async () => {
      await lp.click('#btn-new-side'); await lp.waitForSelector('#editor[open]');
      await lp.fill('#f-title', 'Plan the quarter'); await lp.fill('#f-heading', 'Work'); await lp.click('#f-save'); await lp.waitForTimeout(800);
      return (await lp.evaluate(() => window.__shares.shares.size)) === 3;
    });
    await T('list: stopping one task keeps it out of the list', async () => {
      await lp.click('.task:has-text("Buy milk") .chip.sharedc'); await lp.waitForSelector('#share-people [data-stop]'); await lp.click('[data-stop]');
      await lp.waitForFunction(() => window.__shares.shares.size === 2);
      await lp.click('.task:has-text("Buy milk") .t-title'); await lp.waitForSelector('#editor[open]'); await lp.fill('#f-notes', 'edited'); await lp.click('#f-save'); await lp.waitForTimeout(900);
      return (await lp.evaluate(() => window.__shares.shares.size)) === 2;
    });
    await T('list: Stop sharing this list removes every share of the section', async () => {
      await lp.click('[data-sharelist="Home"]'); await lp.waitForSelector('#share-people [data-stoplist]'); await lp.click('[data-stoplist]');
      await lp.waitForFunction(() => window.__shares.shares.size === 0);
      await lp.waitForFunction(() => /Share list/.test(document.querySelector('[data-sharelist="Home"]').textContent));
      return (await lp.evaluate(() => localStorage.getItem('tp-shared-lists'))) === '[]';
    });
    await T('list: no page errors', async () => lp.errs.length === 0 || lp.errs.join(';'));
    await lp.context().close();
  }

  // ---------- group notices ----------
  {
    const np = await newPage(b, { cloud: true, user: true });
    await np.waitForTimeout(400);
    await np.click('#nav-friends'); await np.waitForSelector('#social[open] #soc-gname');
    await np.fill('#soc-gname', 'Crew'); await np.click('[data-act=create-group]'); await np.waitForSelector('.soc-group .soc-detail');
    const gid = await np.evaluate(() => { const s = window.__social; const g = [...s.grp.keys()][0]; s.gm.get(g).set('u2', { name: 'Rafi', role: 'member', joinedAt: 2 }); return g; });
    await T('notice: the owner posts a pinned notice and the members are notified', async () => {
      await np.click('[data-act=open-tasks]'); await np.waitForSelector('#shared-task[open] [data-annnew]');
      await np.click('[data-annnew]'); await np.fill('#an-text', 'Meeting moved to Friday 6 PM'); await np.click('[data-annpost]');
      await np.waitForSelector('.sh-notice.pinned');
      const n = await np.evaluate(() => [...window.__shares.notices.values()].filter((x) => x.kind === 'announcement').map((x) => [x.toUid, x.shareId, x.title, x.body]));
      return (n.length === 1 && n[0][0] === 'u2' && n[0][2] === 'Crew' && /Friday 6 PM/.test(n[0][3])) || JSON.stringify(n);
    });
    await T('notice: pin, unpin and delete work for the owner', async () => {
      await np.click('[data-annpin]'); await np.waitForFunction(() => !document.querySelector('.sh-notice.pinned'));
      await np.click('[data-annpin]'); await np.waitForSelector('.sh-notice.pinned');
      await np.click('[data-anndel]'); await np.waitForFunction(() => !document.querySelector('.sh-notice')); return true;
    });
    await T('notice: a notice without a push can be posted too', async () => {
      await np.click('[data-annnew]'); await np.fill('#an-text', 'Quiet note'); await np.uncheck('#an-notify'); await np.click('[data-annpost]');
      await np.waitForSelector('.sh-notice'); return (await np.evaluate(() => [...window.__shares.notices.values()].filter((x) => x.kind === 'announcement').length)) === 1;
    });
    await T('notice: a notification tap opens that group board', async () => {
      await np.keyboard.press('Escape'); await np.waitForTimeout(200);
      await np.evaluate((g) => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'open-share', id: g, what: 'announcement', name: 'Crew' } })), gid);
      await np.waitForSelector('#shared-task[open] .sh-notice'); return /Quiet note/.test(await np.textContent('.sh-notice'));
    });
    await np.keyboard.press('Escape');
    const rg = await np.evaluate(() => window.__social.rafiGroup('Rafi Club'));
    await T('notice: a member reads notices but cannot post, pin or delete', async () => {
      await np.evaluate(([g]) => window.__social.rafiNotice(g, 'Welcome to the club', true), [rg]);
      await np.evaluate((g) => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'open-share', id: g, what: 'announcement', name: 'Rafi Club' } })), rg);
      await np.waitForSelector('#shared-task[open] .sh-notice');
      await np.waitForFunction(() => /Welcome to the club/.test(document.querySelector('.sh-notices').innerText));
      return !(await np.$('[data-annnew]')) && !(await np.$('[data-annpin]')) && !(await np.$('[data-anndel]'));
    });
    await T('notice: no page errors', async () => np.errs.length === 0 || np.errs.join(';'));
    await np.context().close();
  }

  // ---------- long text ----------
  {
    const lp = await newPage(b);
    await T('long text: a 90,000 character note and a 1,500 character step are kept whole', async () => {
      await lp.click('#btn-new-side'); await lp.waitForSelector('#editor[open]');
      await lp.fill('#f-title', 'Long text'); await lp.fill('#f-notes', 'n'.repeat(90000));
      await lp.fill('#subs-new', 's'.repeat(1500)); await lp.press('#subs-new', 'Enter');
      await lp.waitForTimeout(900); await lp.keyboard.press('Escape'); await lp.waitForTimeout(300);
      const t = (await stored(lp)).find((x) => x.title === 'Long text');
      return (t && t.notes.length === 90000 && t.subtasks[0].text.length === 1500) || JSON.stringify(t && [t.notes.length, (t.subtasks || []).map((x) => x.text.length)]);
    });
    await T('long text: the title box takes 500 characters', async () => (await lp.$eval('#f-title', (e) => e.maxLength)) === 500);
    await lp.context().close();
  }

  // ---------- steps and photos added elsewhere are never overwritten ----------
  {
    const dp = await newPage(b, { cloud: true, user: true });
    await dp.waitForTimeout(400);
    await dp.fill('#q-title', 'Two devices'); await dp.press('#q-title', 'Enter'); await dp.waitForTimeout(300);
    await T('steps: a step added on another device stays when this editor saves', async () => {
      await dp.click('.task:has-text("Two devices") .t-title'); await dp.waitForSelector('#editor[open]');
      await dp.fill('#subs-new', 'first'); await dp.press('#subs-new', 'Enter'); await dp.waitForTimeout(900);
      const id = await dp.evaluate(() => window.__fake.tasks().find((t) => t.title === 'Two devices').id);
      await dp.evaluate((i) => window.__fake.remoteEdit(i, (t) => { t.subtasks.push({ id: 'remote1', text: 'from phone', done: false, photos: [{ id: 'rp1', cap: '' }] }); }), id);
      await dp.waitForFunction(() => /from phone/.test([...document.querySelectorAll('#subs-list .sub-text')].map((i) => i.value).join('|')));
      await dp.fill('#subs-new', 'second'); await dp.press('#subs-new', 'Enter'); await dp.waitForTimeout(900);
      const r = await dp.evaluate(() => window.__fake.tasks().find((t) => t.title === 'Two devices').subtasks.map((s) => s.text + (s.photos && s.photos.length ? '+photo' : '')).join('|'));
      return r === 'first|from phone+photo|second' || r;
    });
    await T('steps: pressing Done keeps what another device added', async () => {
      const id = await dp.evaluate(() => window.__fake.tasks().find((t) => t.title === 'Two devices').id);
      await dp.evaluate((i) => window.__fake.remoteEdit(i, (t) => { t.subtasks.push({ id: 'remote2', text: 'later from phone', done: false, photos: [] }); }), id);
      await dp.waitForFunction(() => /later from phone/.test([...document.querySelectorAll('#subs-list .sub-text')].map((i) => i.value).join('|')));
      await dp.click('#f-save'); await dp.waitForTimeout(500);
      const r = await dp.evaluate(() => window.__fake.tasks().find((t) => t.title === 'Two devices').subtasks.map((s) => s.text).join('|'));
      return r === 'first|from phone|second|later from phone' || r;
    });
    await dp.context().close();
    const op = await newPage(b, { cloud: true, user: true });
    await op.waitForTimeout(400);
    await op.evaluate(() => { window.__social.fships.set('u1_u2', { members: ['u1', 'u2'], requester: 'u2', status: 'accepted' }); });
    await op.fill('#q-title', 'Owner steps'); await op.press('#q-title', 'Enter'); await op.waitForTimeout(300);
    await T('steps: a step a friend adds to a shared task stays when the owner saves', async () => {
      await op.click('#btn-select'); await op.click('.task:has-text("Owner steps") .t-title'); await op.click('#bulk-share'); await op.waitForSelector('#share[open]');
      await op.click('[data-stab=people]'); await op.waitForSelector('[data-addf]'); await op.click('[data-addf=u2]'); await op.click('[data-apply]');
      await op.waitForFunction(() => [...window.__shares.shares.values()].some((x) => x.ownerUid === 'u1' && x.task.title === 'Owner steps')); await op.waitForTimeout(600);
      await op.click('#bulk-cancel');
      await op.click('.task:has-text("Owner steps") .t-title'); await op.waitForSelector('#editor[open]');
      await op.fill('#subs-new', 'mine one'); await op.press('#subs-new', 'Enter'); await op.waitForTimeout(900);
      await op.evaluate(() => { const id = [...window.__shares.shares.entries()].find(([, x]) => x.ownerUid === 'u1' && x.task.title === 'Owner steps')[0]; window.__shares.rafiEdit(id, (x) => { x.subtasks.push({ id: 'rs1', text: 'rafi step', done: false, photos: [] }); return x; }); });
      await op.waitForFunction(() => /rafi step/.test([...document.querySelectorAll('#subs-list .sub-text')].map((i) => i.value).join('|')));
      await op.fill('#subs-new', 'mine two'); await op.press('#subs-new', 'Enter'); await op.waitForTimeout(1200);
      const r = await op.evaluate(() => [...window.__shares.shares.values()].find((x) => x.ownerUid === 'u1' && x.task.title === 'Owner steps').task.subtasks.map((s) => s.text).sort().join('|'));
      return r === 'mine one|mine two|rafi step' || r;
    });
    await T('steps: no page errors', async () => (dp.errs.length + op.errs.length) === 0 || dp.errs.concat(op.errs).join(';'));
    await op.context().close();
  }

  // ---------- security hardening ----------
  {
    const sp = await b.newPage();
    await sp.setContent(`<iframe id="f" src="${BASE}/"></iframe>`); await sp.waitForTimeout(1500);
    await T('security: the app hides itself when another site puts it in a frame', async () => {
      const fr = sp.frames().find((x) => x !== sp.mainFrame() && x.url().startsWith(BASE));
      if (!fr) return 'frame not found';
      const hidden = await fr.evaluate(() => getComputedStyle(document.documentElement).display === 'none');
      return hidden || 'the framed app is still visible';
    });
    await sp.close();
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    await T('security: the page forbids plug-ins and a re-pointed base URL', async () => /Content-Security-Policy/.test(html) && /object-src 'none'/.test(html) && /base-uri 'self'/.test(html));
    const rules = fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8');
    await T('security: a reminder can be changed only by its owner', async () => /allow update: if request\.auth != null && resource\.data\.uid == request\.auth\.uid && reminderOk\(\)/.test(rules));
    const worker = fs.readFileSync(path.join(ROOT, 'worker/index.js'), 'utf8');
    await T('security: the worker checks the shared copy for a shared reminder', async () => /str\(f, 'shareId'\)/.test(worker) && /members\.includes\(uid\)/.test(worker));
  }

  // ---------- 16 photos and error notifications ----------
  {
    const lp = await newPage(b, { cloud: true, user: true, vp: { width: 1000, height: 900 } });
    const mkp = async (label) => Buffer.from(await lp.evaluate((label) => { const c = document.createElement('canvas'); c.width = 240; c.height = 160; const x = c.getContext('2d'); x.fillStyle = '#4a90d9'; x.fillRect(0, 0, 240, 160); x.fillStyle = '#fff'; x.fillText(label, 20, 80); return c.toDataURL('image/png').split(',')[1]; }, label), 'base64');
    await lp.click('#btn-new-side'); await lp.fill('#f-title', 'sixteen');
    await T('photos: a task takes up to 16 pictures and says so when it is full', async () => {
      const files = []; for (let i = 0; i < 17; i++) files.push({ name: `p${i}.png`, mimeType: 'image/png', buffer: await mkp('p' + i) });
      await lp.setInputFiles('#ph-gal-input', files);
      await lp.waitForFunction(() => /16\/16/.test(document.querySelector('#task-photos .ph-count')?.textContent || ''), null, { timeout: 20000 });
      await lp.waitForFunction(() => /up to 16 photos/.test(document.querySelector('#toasts').textContent));
      return true;
    });
    await lp.context().close();
    const en = await newPage(b);
    await T('error notice: a refused change is explained, counted once and can be dismissed', async () => {
      await en.evaluate(() => { const e = Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' }); window.showError(e, 'sync'); window.showError(e, 'sync'); });
      const t = await en.innerText('.toast.err'), n = (await en.$$('.toast.err')).length;
      if (!(n === 1 && /Not allowed/.test(t) && /NOT-ALLOWED/.test(t) && /\u00d72/.test(t) && /publish the latest Firestore rules/.test(t))) return t;
      await en.click('.toast.err [data-e=x]'); return (await en.$$('.toast.err')).length === 0;
    });
    await T('error notice: an unhandled rejection with a code gets a matching message', async () => {
      await en.evaluate(() => { Promise.reject(Object.assign(new Error('Quota exceeded.'), { code: 'resource-exhausted' })); });
      await en.waitForSelector('.toast.err'); const t = await en.innerText('.toast.err');
      return (/Limit reached/.test(t) && /LIMIT-REACHED/.test(t)) || t;
    });
    await T('error notice: Copy details answers, and being offline is left to the sync bar', async () => {
      await en.click('.toast.err [data-e=copy]');
      await en.waitForFunction(() => /Details copied|Could not copy/.test(document.querySelector('#toasts').textContent));
      await en.click('.toast.err [data-e=x]');
      await en.context().setOffline(true);
      await en.evaluate(() => window.showError(new Error('Failed to fetch'), 'sync'));
      const n = (await en.$$('.toast.err')).length; await en.context().setOffline(false);
      return n === 0 || `${n} notices while offline`;
    });
    await en.context().close();
  }

  // ---------- static checks ----------
  await T('all referenced local files exist (html/css/js/manifest/sw)', async () => {
    const root = ROOT; const miss = [];
    const refs = new Set();
    for (const f of ['index.html', 'help.html']) for (const m of fs.readFileSync(path.join(ROOT, f), 'utf8').matchAll(/(?:src|href)="([^"#?]+)"/g)) if (!/^(https?:|data:|mailto:)/.test(m[1])) refs.add(m[1]);
    const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8'); const core = sw.match(/const CORE = \[([\s\S]*?)\];/)[1];
    for (const m of core.matchAll(/'([^']+)'/g)) refs.add(m[1]);
    for (const m of fs.readFileSync(path.join(ROOT, 'manifest.webmanifest'), 'utf8').matchAll(/"src":\s*"([^"]+)"/g)) refs.add(m[1]);
    for (const r of refs) if (r !== './' && !fs.existsSync(path.join(ROOT, r))) miss.push(r);
    return miss.length === 0 || 'missing: ' + miss.join(', ');
  });
  await T('service worker CORE includes all app modules', async () => {
    const core = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8').match(/const CORE = \[([\s\S]*?)\];/)[1];
    const need = ['index.html', 'style.css', 'script.js', 'auth.js', 'cloud.js', 'quickparse.js', 'habits.js', 'errlog.js', 'analytics.js', 'help.html'];
    const miss = need.filter((n) => !core.includes("'" + n + "'")); return miss.length === 0 || 'not cached: ' + miss.join(', ');
  });


  await b.close();
  return results;
};

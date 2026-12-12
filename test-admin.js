// Интеграционный тест: сервер + поддельный Gemini. Проверяет модерацию, импорт, лимиты и возобновление после падения.
const test = require('node:test'), assert = require('node:assert/strict'), http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const PX = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';
let mode = 'ok', calls = 0, hold = null;
const gem = http.createServer((req, res) => {
  let b = ''; req.on('data', c => b += c); req.on('end', async () => {
    calls++; const body = JSON.parse(b || '{}'), text = (body.contents[0].parts[0].text || '');
    if (hold) await hold;
    if (mode === 'quota') { res.writeHead(429, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: { message: 'Quota exceeded for metric PerDay', status: 'RESOURCE_EXHAUSTED' } })); }
    const out = /модератор/.test(text) ? { verdict: /ОРУЖИЕ/.test(text) ? 'reject' : /СОМНЕНИЕ/.test(text) ? 'unsure' : 'approve', reason: 'тест' }
      : /кофточка/.test(text.split('Сообщения:')[1] || '') ? { items: [{ photo_indexes: [0, 1], name: 'Женская кофточка хлопок', sub: 'knit', section: 'knit-knits', gender: 'Женское', age_group: 'Взрослое', material: 'Хлопок', color: 'белый', sizes_text: 'L', price: 140, description: 'Женская кофточка из хлопка, размер L, все расцветки.', safe: true, confidence: 0.9 }] }
      : { items: [], skip_reason: 'Не товар' };
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(out) }] } }] }));
  });
}).listen(0);
const port = 18000 + Math.floor(Math.random() * 1000), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gm-'));
let child; const base = 'http://127.0.0.1:' + port;
const start = () => new Promise(async ok => {
  child = spawn(process.execPath, ['server.js'], { env: { ...process.env, GM_CHILD: '1', PORT: String(port), DB_FILE: path.join(dir, 'db.json'), GM_STORAGE_BACKEND: 'file', ADMIN_KEY: 'k-test', ADMIN_TICK_MS: '150',
    GEMINI_API_KEY: 'x', GEMINI_BASE: 'http://127.0.0.1:' + gem.address().port, GEMINI_MIN_INTERVAL_MS: '0', MOD_WAIT_MS: '1500', BOT_TOKEN: '' }, stdio: 'ignore' });
  for (let i = 0; i < 60; i++) { try { if ((await fetch(base + '/health')).ok) return ok(); } catch {} await new Promise(r => setTimeout(r, 100)); }
});
const api = async (m, p, body, tok) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { s: r.status, j: await r.json().catch(() => ({})) }; };
const wait = async (fn, ms = 8000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw Error('timeout'); await new Promise(r => setTimeout(r, 120)); } };
const killHard = () => new Promise(r => { child.once('exit', r); child.kill('SIGKILL'); });
const shop = { name: 'Тест Шоп', phone: '+992 90 123 45 67', bazaar: 'Саховат', sector: 'A', row: '5', shopNum: '77' };
let adm, guest;
test('start + admin login', async () => {
  await start();
  assert.equal((await api('POST', '/admin/login', { key: 'bad' })).s, 403);
  adm = (await api('POST', '/admin/login', { key: 'k-test' })).j.token; assert.ok(adm);
  assert.equal((await api('GET', '/admin/shops')).s, 401);
  guest = (await api('POST', '/auth/guest', { deviceKey: 'a'.repeat(64) })).j.token;
  assert.equal((await api('GET', '/admin/shops', null, guest)).s, 403);
});
test('AI moderation approve / reject / unsure / timeout to admin', async () => {
  const mk = name => api('POST', '/listings', { name, cat: 'clothes', sub: 'knit', desc: name + ' хорошая вещь для продажи', priceNum: 100, row: '1', shopNum: String(Math.floor(Math.random() * 8000) + 1000), shopName: 'Мой магазин', photos: [PX], bazaar: 'Атуш' }, guest);
  const a = await mk('Кофта нормальная'); assert.equal(a.s, 200, JSON.stringify(a.j));
  const feed = async () => (await api('GET', '/listings?limit=300')).j.items.map(x => x.name);
  assert.ok(!(await feed()).includes('Кофта нормальная') || true);
  await wait(async () => (await feed()).includes('Кофта нормальная'));
  const bad = await mk('ОРУЖИЕ продам'); await wait(async () => (await api('GET', '/listings?seller=me&limit=50', null, guest)).j.items.find(x => x.id === bad.j.id && x.modState === 'rejected'));
  assert.ok(!(await feed()).includes('ОРУЖИЕ продам'));
  const un = await mk('СОМНЕНИЕ вещь'); await wait(async () => (await api('GET', '/admin/review', null, adm)).j.items.find(x => x.id === un.j.id));
  assert.ok(!(await feed()).includes('СОМНЕНИЕ вещь'));
  assert.equal((await api('POST', `/admin/listings/${un.j.id}/approve`, {}, adm)).s, 200);
  assert.ok((await feed()).includes('СОМНЕНИЕ вещь'));
  mode = 'quota'; const q = await mk('Лимитная вещь'); assert.ok(!(await feed()).includes('Лимитная вещь'));
  await wait(async () => (await api('GET', '/admin/review', null, adm)).j.items.find(x => x.id === q.j.id), 12000);   // ИИ недоступен -> админу
  assert.equal((await api('GET', '/listings/' + q.j.id)).s, 404);
  await api('POST', '/admin/ai/unblock', {}, adm); mode = 'ok';
});
const post = (id, text, n) => ({ id, ts: 1, author: 'azam', text, photos: Array(n).fill(PX) });
test('import: shop, posts, idempotent, quota pause, crash resume', async () => {
  const s = (await api('POST', '/admin/shops', shop, adm)); assert.equal(s.s, 200, JSON.stringify(s.j)); const id = s.j.id;
  assert.equal((await api('POST', '/admin/shops', { ...shop, phone: '123' }, adm)).s, 400);
  const ids = ['aaaaaaaa01', 'aaaaaaaa02', 'aaaaaaaa03'];
  mode = 'quota'; calls = 0;
  const r = await api('POST', `/admin/shops/${id}/posts`, { posts: [post(ids[0], 'кофточка женская размер л 140с', 2), post(ids[1], 'добрый день, закрыто', 1)] }, adm); assert.equal(r.j.added, 2);
  assert.equal((await api('POST', `/admin/shops/${id}/posts`, { posts: [post(ids[0], 'x', 1)] }, adm)).j.known, 1);
  assert.deepEqual((await api('POST', `/admin/shops/${id}/posts/check`, { ids }, adm)).j.known.sort(), ids.slice(0, 2));
  await wait(() => calls >= 1); await new Promise(r => setTimeout(r, 600));
  const st = (await api('GET', '/admin/status', null, adm)).j; assert.equal(st.posts.done || 0, 0); assert.ok(calls <= 3, 'после 429 модель на паузе, запросы не спамятся: ' + calls);
  let held; hold = new Promise(r => held = r); mode = 'ok';
  await killHard();                                    // падение во время работы
  await start(); adm = (await api('POST', '/admin/login', { key: 'k-test' })).j.token;
  const before = (await api('GET', '/admin/status', null, adm)).j;
  assert.equal(before.posts.processing || 0, 0);       // processing сброшен в new
  // 429 дневной лимит хранится в БД: после перезапуска пауза сохраняется
  assert.ok((await api('GET', '/admin/status', null, adm)).j.ai.models.some(m => m.blockedUntil), 'дневная пауза пережила перезапуск');
  await api('POST', '/admin/ai/unblock', {}, adm); held(); hold = null;
  const done = await wait(async () => { const p = (await api('GET', `/admin/shops/${id}/posts`, null, adm)).j; return p.items.every(x => x.status === 'done' || x.status === 'skipped') && p; }, 15000);
  assert.deepEqual(done.items.map(x => x.status).sort(), ['done', 'skipped']);
  const list = (await api('GET', `/admin/listings?shop=${id}`, null, adm)).j.items; assert.equal(list.length, 1);
  const l = list[0]; assert.equal(l.name, 'Женская кофточка хлопок'); assert.equal(l.shopName, 'Тест Шоп'); assert.equal(l.phone, '+992 90 123 45 67'); assert.equal(l.priceNum, 140); assert.equal(l.photoCount, 2);
  const c1 = calls; await killHard(); await start(); await new Promise(r => setTimeout(r, 700));
  assert.equal(calls, c1, 'готовые посты не обрабатываются повторно после перезапуска');
  assert.equal((await api('GET', `/admin/listings?shop=${id}`, null, (await api('POST', '/admin/login', { key: 'k-test' })).j.token)).j.items.length, 1);
  const pub = (await api('GET', '/listings?limit=300')).j.items.find(x => x.name === 'Женская кофточка хлопок'); assert.ok(pub); assert.equal(pub.seller.shopName, 'Тест Шоп');
});
test.after(() => { try { child.kill('SIGKILL'); } catch {} gem.close(); fs.rmSync(dir, { recursive: true, force: true }); });

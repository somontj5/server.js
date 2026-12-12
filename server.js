// SUGD.TJ — тестовый сервер. Без зависимостей, Node 20+.
// Вход: через Telegram-бота (подтверждение номера телефона). Уведомления — тоже в Telegram.
// Сторож: при падении сервер перезапускается сам (не ждём следующего запуска workflow)
if (!process.env.GM_CHILD) {
  const { spawn } = require('child_process'); let child, stop = false;
  const run = () => { child = spawn(process.execPath, [__filename], { stdio:'inherit', env: Object.assign({}, process.env, { GM_CHILD:'1' }) });
    child.on('exit', c => { if (stop || c === 78) return process.exit(c || 0); console.error('Сервер упал (код ' + c + '), перезапуск через 2 с'); setTimeout(run, 2000); }); };
  ['SIGINT','SIGTERM'].forEach(s => process.on(s, () => { stop = true; if (child) child.kill(s); setTimeout(() => process.exit(1), 85000).unref(); }));
  run(); return;
}
(async function main(){
const http = require('http'), fs = require('fs'), crypto = require('crypto');
const PORT = +process.env.PORT || 8080;
const TOKEN = process.env.BOT_TOKEN || '';
const PUB = process.env.PUBLIC_URL || '';
const DB_FILE = process.env.DB_FILE || 'data/db.json';
const Catalog = require('./android-src/assets/www/categories.js');
const Sizes = require('./android-src/assets/www/sizes.js');
const Validation = require('./android-src/assets/www/validation.js');
const CATS = ['transport','realty','electronics','clothes','home','animals','food','other'];

let db = { users:{}, sessions:{}, codes:{}, listings:{}, threads:{}, reviews:[], searches:{} };
let legacy=null;
try { legacy=JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));Object.assign(db,legacy);console.log('Локальный снимок загружен'); } catch(e) { if(e.code!=='ENOENT')throw Error('Database file is invalid; refusing empty startup'); }
const {SupabaseStore}=require('./supabase-store');
const cloud=new SupabaseStore(process.env.GM_STORAGE_BACKEND==='file'?{}:process.env);
if((process.env.GM_REQUIRE_SUPABASE==='true'||process.env.GM_STORAGE_BACKEND==='supabase')&&!cloud.cfg)throw Error('Supabase configuration required');
if(cloud.cfg)db=await cloud.open(legacy);
else if(JSON.stringify(db).includes('gm-media:'))throw Error('Cloud recovery snapshot requires Supabase; use the pre-migration backup for file mode');
let dirty = false, generation=0,cloudGeneration=-1;
const touch = () => { dirty = true;generation++; };
async function durable(){if(!cloud.cfg)return;const v=generation;if(v===cloudGeneration&&cloud.healthy)return;await cloud.save(db);cloudGeneration=v;}
function flush() { if (!dirty) return; fs.mkdirSync(require('path').dirname(DB_FILE), { recursive:true }); const tmp = DB_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(db), { mode:0o600 }); fs.renameSync(tmp, DB_FILE); dirty = false; }
setInterval(()=>{flush();durable().catch(()=>console.error('Supabase save pending; responses will not acknowledge unsaved writes'));},3000);
let stopping=false;
['SIGINT','SIGTERM'].forEach(s => process.on(s, async () => {if(stopping)return;stopping=true;dirty=true;flush();try{await durable();if(cloud.cfg)await cloud.close();process.exit(0)}catch{console.error('Cloud save failed; local recovery snapshot retained');process.exit(1)}}));

const rid = (n=6) => crypto.randomBytes(n).toString('hex');
const now = () => Date.now();
const str = (v, max=200) => (v == null ? '' : String(v)).trim().slice(0, max);
const Pricing = require('./android-src/assets/www/pricing.js');
const effectivePrice = l => Pricing.effective(l);
const priceNum = p => { const m = String(p||'').replace(/\s/g,'').match(/\d+([.,]\d+)?/); return m ? parseFloat(m[0].replace(',','.')) : null; };
// Таджикистан: +992 и ровно 9 цифр; ряд и магазин — только цифры
const onlyDigits = v => String(v == null ? '' : v).replace(/\D/g, '');
function tjPhone(v) { let d = onlyDigits(v); if (!d) return ''; if (d.length === 12 && d.startsWith('992')) d = d.slice(3); if (d.length !== 9) need(400, 'Номер телефона: +992 и 9 цифр'); return '+992 ' + d.slice(0,2) + ' ' + d.slice(2,5) + ' ' + d.slice(5,7) + ' ' + d.slice(7); }
const isTop = l => l.boostedUntil && l.boostedUntil > now();
// Публично видно: не в архиве и прошло модерацию (старые объявления без modState считаются проверенными).
const isPub = l => !!l && !l.archived && (!l.modState || l.modState === 'ok');

/* ================= Telegram ================= */
let BOT = '';
async function tg(method, body) {
  if (!TOKEN) return { ok:false };
  try {
    const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify(body||{}) });
    return await r.json();
  } catch (e) { return { ok:false, description:String(e) }; }
}
const say = (chat_id, text, extra) => chat_id && tg('sendMessage', Object.assign({ chat_id, text }, extra||{}));
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function botLoop() {
  if (!TOKEN) { console.log('⚠️ BOT_TOKEN не задан — вход через Telegram отключён'); return; }
  const me = await tg('getMe'); BOT = me.result && me.result.username;
  await tg('deleteWebhook', { drop_pending_updates:false });
  console.log('Бот: @' + BOT);
  let offset = 0;
  for (;;) {
    const r = await tg('getUpdates', { offset, timeout:50, allowed_updates:['message'] });
    if (!r.ok) { await sleep(3000); continue; }
    for (const u of r.result) { offset = u.update_id + 1; try { await onMessage(u.message); } catch (e) { console.error(e); } }
  }
}
async function onMessage(m) {
  if (!m) return;
  const chat = m.chat.id, text = m.text || '';
  if (m.contact) {
    if (m.contact.user_id !== m.from.id) return say(chat, '❌ Отправьте свой номер, а не чужой контакт.');
    const user = Object.values(db.users).find(x => x.tgId === m.from.id);
    if (!user) return say(chat, 'Сначала нажмите «Войти через Telegram» в приложении.', { reply_markup:{ remove_keyboard:true } });
    user.chatId = chat; user.phone = '+' + String(m.contact.phone_number).replace(/\D/g,''); touch();
    return say(chat, 'Номер ' + user.phone + ' сохранён в профиле.', { reply_markup:{ remove_keyboard:true } });
  }
  if (text.startsWith('/start')) {
    const code = text.split(' ')[1];
    if (code && db.codes[code] && db.codes[code].status === 'wait') {
      // Вход в одно касание: нажал «Старт» — и уже вошёл (номер не обязателен)
      let user = Object.values(db.users).find(x => x.tgId === m.from.id);
      if (!user) { user = { id: rid(5), tgId: m.from.id, createdAt: now(), shopName:'', row:'', shopNum:'', phone:'' }; db.users[user.id] = user; }
      user.chatId = chat; user.username = m.from.username || '';
      user.name = user.name || [m.from.first_name, m.from.last_name].filter(Boolean).join(' ');
      Object.assign(db.codes[code], { chat, status:'ok', userId:user.id }); touch();
      await say(chat, 'Вы вошли в SUGD.TJ как ' + (user.name || 'пользователь') + '.\nВернитесь в приложение — вход уже выполнен.');
      if (!user.phone) return say(chat, 'Хотите, чтобы покупатели могли позвонить? Поделитесь номером (необязательно) 👇', {
        reply_markup:{ keyboard:[[{ text:'📱 Поделиться номером', request_contact:true }]], resize_keyboard:true, one_time_keyboard:true } });
      return;
    }
    if (code && code.startsWith('l_')) return sendCard(chat, code.slice(2));
    return say(chat, 'Это бот входа в SUGD.TJ.\nНажмите «Войти через Telegram» в приложении.' + (PUB ? '\n\nАдрес сервера: ' + PUB : ''));
  }
  if (text === '/url') return say(chat, PUB || 'Адрес сервера не задан');
  if (text === '/stop') { const u = Object.values(db.users).find(x => x.tgId === m.from.id); if (u) { u.mute = true; touch(); } return say(chat, '🔕 Уведомления выключены. /notify — включить.'); }
  if (text === '/notify') { const u = Object.values(db.users).find(x => x.tgId === m.from.id); if (u) { u.mute = false; touch(); } return say(chat, 'Уведомления включены.'); }
}
// Карточка объявления в Telegram (ссылка «поделиться» ведёт сюда — она постоянная, в отличие от адреса туннеля)
async function sendCard(chat, id) {
  const l = db.listings[id];
  if (!isPub(l)) return say(chat, '😔 Объявление снято с публикации или удалено.');
  const s = db.users[l.sellerId] || {}, ph = l.contact && l.contact !== 'chat' ? (l.phone || s.phone || '') : '';
  const cap = `${l.name}\nЦена: ${Pricing.text(l)}\n${l.bazaar ? 'Базар ' + l.bazaar + ', ' : ''}${l.sector ? 'сектор ' + l.sector + ', ' : ''}Ряд ${l.row}, магазин №${l.shopNum} (${l.shopName})` + (ph ? `\nТелефон: ${ph}` : '') + (l.desc ? `\n\n${l.desc.slice(0, 600)}` : '') + '\n\nНаписать продавцу можно в приложении SUGD.TJ.';
  const p = l.photos[0];
  try {
    if (p && p.startsWith('http')) { const r = await tg('sendPhoto', { chat_id: chat, photo: p, caption: cap.slice(0, 1024) }); if (r.ok) return; }
    else if (p && TOKEN) {
      const m = p.match(/^data:(image\/\w+);base64,(.+)$/);
      if (m) { const f = new FormData(); f.append('chat_id', String(chat)); f.append('caption', cap.slice(0, 1024)); f.append('photo', new Blob([Buffer.from(m[2], 'base64')], { type: m[1] }), 'photo.jpg');
        const r = await (await fetch(`https://api.telegram.org/bot${TOKEN}/sendPhoto`, { method: 'POST', body: f })).json(); if (r.ok) return; }
    }
  } catch (e) { console.error(e); }
  return say(chat, cap);
}
const shareUrl = id => PUB ? `${PUB}/l/${encodeURIComponent(id)}` : '';
function notify(userId, text) { const u = db.users[userId]; if (u && !u.mute) say(u.chatId, text); }

/* ================= Скрытые теги и рекомендации ================= */
// Теги объявления скрыты от клиента: слова из названия/описания (грубый стемминг),
// категория, ценовой диапазон, магазин/ряд. Интересы пользователя — веса тегов
// с затуханием (половина за 7 дней), копятся по действиям: просмотр, избранное, чат, поиск.
const STOP = new Set('для или при без под над все это как что так его она они уже еще очень новый новая новое продам продаю цена торг срочно'.split(' '));
const stem = w => w.length > 6 ? w.slice(0, w.length - 2) : w;   // «стеклянный» ≈ «стеклянная»
function words(t) { return (String(t||'').toLowerCase().replace(/ё/g,'е').replace(/ӯ|ў/g,'у').replace(/қ/g,'к').replace(/ҳ/g,'х').replace(/ҷ/g,'ж').replace(/ӣ/g,'и').replace(/ғ/g,'г').match(/[a-zа-я0-9]{3,}/g) || []).filter(w => !STOP.has(w) && !/^\d+$/.test(w)).map(stem); }
// Одежда: подкатегория приложения (outer, knit, tops…) + группы синонимов, чтобы «худи» ≈ «толстовка», «кросы» ≈ «кроссовки»
const SUBS = ['outer','dress','tops','knit','pants','suits','sport','under','home','shoes','bags','acc','kids','other','national','headwear'];
const SYN = {
  outer:'куртк пуховик парк ветровк бомбер косух пальто плащ тренч шуб дублен жилет анорак кожанк',
  knit:'худи толстовк свитшот кофт свитер джемпер кардиган водолазк лонгслив пуловер олимпийк зипк',
  tops:'футболк майк поло рубашк блузк блуз топ туник кроп',
  pants:'джинс брюк штан шорт леггинс лосин чинос карго джоггер бридж',
  dress:'плать сарафан юбк',
  suits:'костюм пиджак жакет двойк тройк блейзер',
  sport:'спорт тренировоч рашгард велосипедк фитнес adidas nike puma',
  under:'бель трус бюстгальтер лифчик боксер носк колготк купальник плавк',
  home:'пижам халат домашн тапочк тапк',
  shoes:'кроссовк кед сникерс ботинк сапог туфл лофер босоножк сандал шлепан угг мокасин балетк крос обув берц челси',
  bags:'сумк рюкзак портфел клатч барсетк шоппер кошел бананк',
  acc:'шапк кепк бейсболк шарф перчатк варежк ремен очк панам платок бандан галстук час снуд берет'
};
const W2S = []; for (const k in SYN) for (const r of SYN[k].split(' ')) W2S.push([r, k]);
const subOf = w => { for (const [r, k] of W2S) if (w.startsWith(r) || (w.length >= 5 && r.startsWith(w))) return k; return null; };
const ATTR = { gender:1, age:1, ageGroup:1, color:1, season:1, size:1, mat:1, style:1, cond:1, made:1 }; // made — страна производства
const BAZAARS = ['Саховат', 'Атуш', 'Сомон'], MADE = ['Китай', 'Узбекистан', 'Турция', 'Другая'];
const bazOf = v => BAZAARS.includes(String(v || '').trim()) ? String(v).trim() : '';
function priceTag(p) { const n = priceNum(p); if (n == null) return null; return 'p:' + (n < 500 ? 0 : n < 2000 ? 1 : n < 10000 ? 2 : n < 50000 ? 3 : 4); }
/* ===== Автотеги: слой 1 (форма) + слой 2 (словарь tags.json, правится без кода) + слой 3 (ИИ) ===== */
const TAGS = require('./tags.js');
try { TAGS.loadDict(__dirname + '/tags.json'); } catch (e) { console.error('tags.json', e.message); }
const lo = s => String(s == null ? '' : s).toLowerCase().replace(/ё/g, 'е');
const tagText = l => [l.name, l.desc, l.material, l.a && l.a.mat, l.mtags].filter(Boolean).join(' ');
// Неизвестные слова не угадываем по соседним объявлениям. Счётчик — число объявлений.
function tagIt(l, inc) {
  const un = TAGS.layer2(tagText(l)).unknown;
  l.tt = TAGS.visible(l); l.tu = un; l.nu = l.tt.slice();
  if (inc !== false) {
    l.unknownCounted = l.unknownCounted || [];
    db.unknown = db.unknown || {};
    for (const w of un) if (!l.unknownCounted.includes(w)) {
      const r = db.unknown[w] || (db.unknown[w] = { c: 0 });
      r.c++; r.t = now(); l.unknownCounted.push(w);
    }
  }
  l.tags = makeTags(l);
  return l;
}
function makeTags(l) {
  const t = new Set(['c:' + l.cat]);
  for (const x of TAGS.indexTags(l)) t.add(x);        // теги-словарь: синонимы находят друг друга
  for (const x of (l.nu || [])) t.add('k:' + x);
  // Structural characteristics must not be displaced by a verbose description.
  if (l.sub) t.add('g:' + l.sub);
  if (l.section) t.add('d:' + l.section);
  for (const w of words(l.name)) { const g = subOf(w); if (g) t.add('g:' + g); }       // «Худи оверсайз» → g:knit, даже если подкатегория не указана
  const a = l.a || {}; for (const k in a) if (ATTR[k] && a[k] && a[k] !== 'Без размера') t.add('a:' + k + ':' + String(a[k]).toLowerCase());
  for (const e of Sizes.read(l).entries) for (const v of e.values) t.add('z:' + e.system + ':' + v);
  (l.ai || []).forEach(x => { t.add('x:' + x); words(x).forEach(w => t.add('w:' + w)); });
  if (l.aiSub) t.add('g:' + l.aiSub); if (l.aiGender) t.add('a:gender:' + l.aiGender); if (l.aiSeason) t.add('a:season:' + l.aiSeason);
  for (const w of words(l.desc).slice(0, 180)) { const g = subOf(w); if (g && !l.sub) t.add('g:' + g); }                                            // теги от Gemini (если включён)
  const pt = priceTag(effectivePrice(l)); if (pt) t.add(pt);
  if (l.sellerId) t.add('s:' + l.sellerId);
  if (l.row) t.add('r:' + String(l.row).toLowerCase());
  if (l.bazaar) t.add('w:' + l.bazaar.toLowerCase());
  words(l.name).forEach(w => t.add('w:' + w));
  words(l.material).forEach(w => t.add('w:' + w));
  words(l.desc).slice(0, 180).forEach(w => t.add('w:' + w));
  return [...t].slice(0, 320);
}
const HALF = 7 * 864e5, W = { view:1, fav:4, unfav:-3, chat:6, search:2, saved:3, hide:-8 };
function decayed(e, t) { return e[0] * Math.pow(0.5, (t - e[1]) / HALF); }
function learn(u, tags, kind) {
  if (!u || !tags || !tags.length) return;
  const w = W[kind] || 1, t = now(), I = u.interests = u.interests || {};
  for (const tag of tags) {
    const k = { w:1, g:1.3, x:1.1, c:0.4, s:0.8, a:0.7 }[tag[0]] || 0.5; if (tag.startsWith('a:size') || tag.startsWith('a:gender')) { /* пол и размер — стабильные предпочтения */ }
    const v = (I[tag] ? decayed(I[tag], t) : 0) + w * k;
    I[tag] = [+Math.max(-20, Math.min(50, v)).toFixed(3), t];
  }
  const keys = Object.keys(I);                       // держим профиль компактным
  if (keys.length > 300) keys.sort((a,b) => Math.abs(decayed(I[a],t)) - Math.abs(decayed(I[b],t))).slice(0, keys.length - 300).forEach(k => delete I[k]);
  touch();
}
function learnListing(u, l, kind) {
  if (!u || !l || l.sellerId === u.id) return;
  if (kind === 'view') {
    u.viewSignals = u.viewSignals || {}; const t = now();
    if (u.viewSignals[l.id] && t - u.viewSignals[l.id] < 30 * 60e3) return false;
    u.viewSignals[l.id] = t;
    const ids = Object.keys(u.viewSignals).sort((a,b) => u.viewSignals[b] - u.viewSignals[a]);
    for (const id of ids.slice(200)) delete u.viewSignals[id];
  }
  learn(u, l.tags || (l.tags = makeTags(l)), kind);
  if (kind === 'view') { u.seen = (u.seen || []).filter(x => x !== l.id); u.seen.push(l.id); if (u.seen.length > 200) u.seen.shift(); }
  if (kind === 'hide') { u.hidden = u.hidden || []; if (!u.hidden.includes(l.id)) u.hidden.push(l.id); if (u.hidden.length > 500) u.hidden.shift(); }
  return true;
}
const learnQuery = (u, s, kind) => {
  if (!u) return;
  if (kind === 'search') {
    const key = JSON.stringify([TAGS.norm(s.q),s.sub||s.cat,s.section]), t = now();
    u.querySignals = u.querySignals || {};
    if (u.querySignals[key] && t-u.querySignals[key]<5*60e3) return;
    u.querySignals[key]=t;
    Object.keys(u.querySignals).sort((a,b)=>u.querySignals[b]-u.querySignals[a]).slice(60).forEach(k=>delete u.querySignals[k]);
  }
  const ws = words(s.q); learn(u, [...TAGS.queryTags(s.q), ...ws.map(w => 'w:' + w), ...ws.map(subOf).filter(Boolean).map(g => 'g:' + g), ...(SUBS.includes(s.sub || s.cat) ? ['g:' + (s.sub || s.cat)] : []), ...(s.section ? ['d:' + s.section] : [])], kind);
};
function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h >>> 0) / 4294967296; }
function recommend(arr, u) {
  const t = now(), I = (u && u.interests) || {}, day = Math.floor(t / 864e5);
  const hidden = new Set((u && u.hidden) || []), seen = new Map(((u && u.seen) || []).map((id, i, a) => [id, a.length - i]));
  const cold = !Object.keys(I).length;
  const scored = arr.filter(l => !hidden.has(l.id)).map(l => {
    const tags = l.tags || (l.tags = makeTags(l));
    // A long description must not win just by containing more words.
    let aff = 0; if (!cold) { const hits = tags.filter(g => I[g]).map(g => decayed(I[g], t)).sort((a,b) => Math.abs(b)-Math.abs(a)).slice(0,12); aff = hits.reduce((sum,w) => sum+w,0) / Math.sqrt(Math.max(1,hits.length)); }
    const ageD = Math.max(0,(t - l.createdAt) / 864e5);
    let sc = 6 * Math.tanh(aff / 8)                   // персональный интерес
      + 3 * Math.exp(-ageD / 5)                        // свежесть
      + (isTop(l) ? 2.5 : 0)                           // платный ТОП
      + Math.min(1, (l.views || 0) / 200)              // популярность
      + 1.2 * hash((u ? u.id : 'anon') + l.id + day);  // перемешивание: у каждого своя лента, меняется раз в сутки
    if (seen.has(l.id)) sc -= seen.get(l.id) <= 20 ? 2.5 : 1.5;   // уже смотрел — ниже (недавно — сильнее)
    if (u && l.sellerId === u.id) sc -= 4;
    return { l, sc, aff };
  }).sort((a,b) => b.sc - a.sc);
  // Diversify cold starts too; do not let one seller flood discovery.
  // разнообразие: каждая 5-я позиция — «открытие» вне интересов, не больше 3 подряд из одной категории
  const main = scored.filter(x => x.aff > 0.5), explore = scored.filter(x => x.aff <= 0.5), out = [];
  while (main.length || explore.length) {
    let src = (out.length % 5 === 4 && explore.length) || !main.length ? explore : main;
    let i = 0;
    if (out.length) { const recent = out.slice(-3), prev = out[out.length-1]; const fits = x => x.l.sellerId !== prev.sellerId && !(recent.length === 3 && recent.every(l => (l.sub||l.cat) === (x.l.sub||x.l.cat))); let j = src.findIndex(fits); if (j < 0) { const other = src === main ? explore : main; j = other.findIndex(fits); if (j >= 0) src = other; } if (j >= 0) i = j; }
    out.push(src.splice(i, 1)[0].l);
  }
  return out;
}
// Gemini вызывается только в GitHub Actions; работающая БД не заменяется копией из кэша.
const AI_WORKER_TOKEN = process.env.AI_WORKER_TOKEN || (TOKEN
  ? crypto.createHmac('sha256', TOKEN).update('glassmarket-ai-worker-v1').digest('hex') : '');
const aiVersion = l => crypto.createHash('sha256').update(JSON.stringify([
  'tags-v3', tagText(l), TAGS.layer1(l), TAGS.DICT()
])).digest('hex');
let aiStatus = db.aiStatus || { state: 'not_run', processed: 0 };
for (const l of Object.values(db.listings)) {
  if (l.cat === 'clothes' || (Catalog.group(l.cat) && !CATS.includes(l.cat))) { Object.assign(l, Catalog.normalize(l)); l.cat = 'clothes'; }
  tagIt(l, false); touch();
}
// Reuse the already-authorized server workflow: no new workflow permissions required.
// The worker starts only after publication, only on the Actions runner, at most 5 jobs/15 min.
if (process.env.GITHUB_ACTIONS === 'true') {
  let workerBusy = false;
  const runWorker = () => {
    if (workerBusy) return;
    if (!process.env.GEMINI_API_KEY) {
      aiStatus = db.aiStatus = { ...aiStatus, state: 'missing_key', lastRun: now() };
      touch(); console.error('::warning::GEMINI_API_KEY missing: configure a Gemini project WITHOUT billing');
      return;
    }
    workerBusy = true;
    const worker = require('child_process').spawn(process.execPath, [__dirname + '/ai-worker.js'], {
      stdio: 'inherit', env: { ...process.env, AI_SERVER_URL: `http://127.0.0.1:${PORT}`, AI_WORKER_TOKEN, AI_LIMIT: '5' }
    });
    const done = () => { workerBusy = false; };
    worker.on('exit', done); worker.on('error', error => { done(); console.error('AI worker:', error.message); });
  };
  setTimeout(runWorker, 10000);
  setInterval(runWorker, 15 * 60e3);
}


/* ================= Представления ================= */
const pubUser = u => u && ({ id:u.id, name:u.name, shopName:u.shopName, bazaar:u.bazaar||'', sector:u.sector||'', row:u.row, shopNum:u.shopNum, about:u.about||'', rating: rating(u.id), ig: u.ig || '', igInfo: u.ig ? igPub(u.ig) : null, avatar: u.avatar ? '/u/' + u.id + '/avatar?v=' + (u.avTs || 0) : '' });
// ===== Instagram: плашка аккаунта продавца (публичные данные профиля, кэш 12 ч) =====
const IGC = {}; // username -> { t, d:{ name, pic, followers, following, posts, bio, verified, priv } | null }
function igNorm(v) { let s = String(v == null ? '' : v).trim(); const m = s.match(/instagram\.com\/([A-Za-z0-9._]+)/i); if (m) s = m[1]; s = s.replace(/^@+/, '').toLowerCase();
  if (!s) return ''; if (!/^[a-z0-9._]{1,30}$/.test(s)) need(400, 'Instagram: латиница, цифры, точка и _ (до 30 символов)'); return s; }
function igPub(un) { const c = IGC[un]; if (!c || now() - c.t > 12 * 3600e3) igLoad(un); const d = c && c.d; if (!d) return null;
  const o = Object.assign({}, d, { pic: d.picBuf ? '/ig/' + un + '/pic' : '' }); delete o.picBuf; delete o.picType; return o; }
// Запросы к Instagram через https (встроенный fetch добавляет sec-fetch-* — Instagram отвечает 400)
function igFetch(url, o = {}, n = 0) { return new Promise((res, rej) => { const rq = require('https').get(url, { headers: o.headers || {}, timeout: 8000 }, r => {
  if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location && n < 3 && !/accounts\/login/.test(r.headers.location)) { r.resume(); return igFetch(new URL(r.headers.location, url).href, o, n + 1).then(res, rej); }
  const ch = []; r.on('data', c => ch.push(c)); r.on('end', () => { const b = Buffer.concat(ch); res({ status: r.statusCode, ok: r.statusCode >= 200 && r.statusCode < 300, headers: { get: k => r.headers[k.toLowerCase()] || null },
    text: async () => b.toString('utf8'), json: async () => JSON.parse(b.toString('utf8')), arrayBuffer: async () => b }); }); r.on('error', rej); });
  rq.on('timeout', () => rq.destroy(new Error('timeout'))); rq.on('error', rej); }); }
async function igLoad(un) {
  if (IGC[un] && IGC[un].busy) return; IGC[un] = Object.assign(IGC[un] || { t: 0, d: null }, { busy: 1 });
  const UA = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36';
  let d = null, ex = null; // ex: true — аккаунт есть, false — точно нет, null — не удалось проверить
  try { // 1) JSON-эндпоинт веб-версии
    let r = await igFetch('https://i.instagram.com/api/v1/users/web_profile_info/?username=' + un, { headers: { 'x-ig-app-id': '567067343352427', 'user-agent': 'Instagram 219.0.0.12.117 Android (31/12; 420dpi; 1080x2400; samsung; SM-G991B; o1s; exynos2100; en_US; 346138365)' }, signal: AbortSignal.timeout(8000) });
    if (!r.ok && r.status !== 404) r = await igFetch('https://i.instagram.com/api/v1/users/web_profile_info/?username=' + un, { headers: { 'x-ig-app-id': '936619743392459', 'user-agent': UA }, signal: AbortSignal.timeout(8000) });
    if (r.status === 404) ex = false;
    if (r.ok) { const u = ((await r.json()).data || {}).user; if (u) d = { name: u.full_name || '', picUrl: u.profile_pic_url_hd || u.profile_pic_url, followers: u.edge_followed_by && u.edge_followed_by.count,
      following: u.edge_follow && u.edge_follow.count, posts: u.edge_owner_to_timeline_media && u.edge_owner_to_timeline_media.count, bio: (u.biography || '').slice(0, 160), verified: !!u.is_verified, priv: !!u.is_private }; }
  } catch {}
  if (!d) try { // 2) запасной путь: og-теги страницы профиля
    const rr = await igFetch('https://www.instagram.com/' + un + '/', { headers: { 'user-agent': 'facebookexternalhit/1.1' }, signal: AbortSignal.timeout(8000) });
    if (rr.status === 404) ex = false; const h = await rr.text();
    if (rr.ok && ex !== false && !h.includes('(@' + un + ')') && !h.includes('instagram.com/' + un + '/"') && /<title>\s*Instagram\s*<\/title>|Page Not Found|isn.t available/i.test(h)) ex = false;
    const og = k => { const m = h.match(new RegExp('property="og:' + k + '" content="([^"]*)"')); return m ? m[1].replace(/&amp;/g, '&').replace(/&#064;/g, '@').replace(/&quot;/g, '"') : ''; };
    const desc = og('description'), img = og('image'); const num = re => { const m = desc.match(re); if (!m) return undefined; let x = parseFloat(m[1].replace(/,/g, '')); if (/K/i.test(m[2])) x *= 1e3; if (/M/i.test(m[2])) x *= 1e6; return Math.round(x); };
    if (img || desc) d = { name: (og('title').split(/\s*\(@/)[0] || '').trim(), picUrl: img, followers: num(/([\d.,]+)([KM]?)\s+Followers/i), following: num(/([\d.,]+)([KM]?)\s+Following/i), posts: num(/([\d.,]+)([KM]?)\s+Posts/i), bio: '', verified: false, priv: false };
  } catch {}
  if (d && d.picUrl) try { // аватар храним у себя (ссылки CDN Instagram протухают)
    const r = await igFetch(d.picUrl, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(8000) });
    if (r.ok) { const b = Buffer.from(await r.arrayBuffer()); if (b.length < 600e3) { d.picBuf = b; d.picType = r.headers.get('content-type') || 'image/jpeg'; } }
  } catch {}
  if (!d && ex === null) try { // 3) проверка существования через embed-страницу
    const h = await (await igFetch('https://www.instagram.com/' + un + '/embed/', { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(8000) })).text();
    if (h.includes('EmbedIsBroken')) ex = false; else if (h.includes('"username":"' + un + '"') || h.includes('/' + un + '/?utm_source=ig_embed')) ex = true;
  } catch {}
  if (d) { delete d.picUrl; ex = true; }
  if (d && ex === false) d = null;
  const prev = IGC[un] || {}; // при ошибке оставляем прошлые данные
  IGC[un] = { t: ex === null && !d ? (prev.t || 0) : now(), d: ex === false ? null : (d || prev.d || null), ex: ex === null ? (prev.ex === undefined ? null : prev.ex) : ex };
}
const meUser = u => Object.assign(pubUser(u), { phone:u.phone, guest:!!u.guest });
function rating(uid) { const a = db.reviews.filter(r => r.sellerId === uid); return { n:a.length, avg: a.length ? +(a.reduce((s,r)=>s+r.stars,0)/a.length).toFixed(2) : 0 }; }
const dayKey = () => new Date().toISOString().slice(0,10);
function bump(l, k) { if (!l) return; l.st = l.st || {}; const d = dayKey(); const o = l.st[d] = l.st[d] || {}; o[k] = (o[k]||0) + 1;
  const ks = Object.keys(l.st); if (ks.length > 60) { ks.sort(); delete l.st[ks[0]]; } }
function favRecount() { const c = {}; for (const u of Object.values(db.users)) for (const id of (u.favs||[])) c[id] = (c[id]||0) + 1; for (const l of Object.values(db.listings)) l.favCount = c[l.id] || 0; }
favRecount();
function contactWays(l) {
  const ways = Array.isArray(l.ways) ? l.ways : ({ both:['phone','wa'], phone:['phone'], wa:['wa'] }[l.contact] || []);
  return [...new Set(ways.filter(w => w === 'phone' || w === 'wa'))];
}
function listingOut(l, full) {
  const s = db.users[l.sellerId] || {};
  // Tagging is internal: never return training/debug fields, even to the owner.
  const o = Object.assign({}, l, { top: isTop(l), seller: pubUser(s), shareUrl: shareUrl(l.id) });
  for (const k of ['tags','atags','tt','tu','nu','mtags','hideTags','ai','ai2','aiAt','aiSub','aiGender','aiSeason','aiVersion','aiModel','unknownCounted','st','modHash','modTry','modAt','modBy','modDoneAt','importKey','importPost','importAi']) delete o[k];
  o.priceNum = Pricing.original(l); o.discountPrice = Pricing.sale(l); o.effectivePrice = effectivePrice(l); o.price = Pricing.text(l);
  o.favCount = l.favCount || 0; o.views = l.views || 0;
  if(cloud.cfg)o.photos=l.photos.map((_,i)=>cloud.publicPhoto(l,i,PUB||''));
  if (!full) { o.photo = cloud.cfg ? cloud.publicPhoto(l,0,PUB||'') || null : l.photos[0] || null; o.photoCount = l.photos.length; delete o.photos; delete o.desc; }
  o.ways = contactWays(l);
  o.contact = o.ways.includes('phone') && o.ways.includes('wa') ? 'both' : (o.ways[0] || 'chat');
  o.phone = o.ways.length ? (l.phone || s.phone || '') : '';
  return o;
}
const lev1 = (a, b) => { if (Math.abs(a.length - b.length) > 1) return false; let i = 0, j = 0, e = 0; while (i < a.length && j < b.length) { if (a[i] === b[j]) { i++; j++; continue; } if (++e > 1) return false; if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; } } return e + (a.length - i) + (b.length - j) <= 1; };
// релевантность слова запроса к тегам объявления: точное 3, префикс 2, синоним 1.5, опечатка 1
function wordRel(tg, arr, w) {
  if (tg.has('w:' + w)) return 3;
  const p = w.slice(0, Math.max(3, Math.min(5, w.length - 1)));
  if (arr.some(x => x.startsWith('w:' + p))) return 2;
  const g = subOf(w); if (g && tg.has('g:' + g)) return 1.5;
  if (tg.has('x:' + w)) return 1.5;
  if (w.length >= 4 && arr.some(x => x[0] === 'w' && lev1(x.slice(2), w))) return 1;
  return 0;
}
function relevance(l, qs, raw) {
  const tg = new Set(l.tags || (l.tags = makeTags(l))), arr = [...tg]; let sc = 0, miss = 0;
  const gs = raw ? TAGS.queryTags(raw) : [], ghit = gs.some(k => tg.has(k));   // «2 омад» находит «двойка»
  for (const w of qs) { const r = wordRel(tg, arr, w); if (r) sc += r; else if (ghit) sc += 1.5; else miss++; }
  const nm = String(l.name || '').toLowerCase().replace(/ё/g, 'е');
  if (qs.length && words(nm).slice(0, qs.length).join(' ') === qs.join(' ')) sc += 2;   // название начинается с запроса
  return miss === 0 ? sc : (qs.length >= 3 && miss === 1 && sc >= 4 ? sc / 2 : 0);    // длинный запрос: допускаем 1 несовпадение
}
const EN = "qwertyuiop[]asdfghjkl;'zxcvbnm,.", RU = 'йцукенгшщзхъфывапролджэячсмитьбю';
const swapLayout = q => /[a-z]/i.test(q) && !/[а-я]/i.test(q) ? String(q).toLowerCase().split('').map(c => { const i = EN.indexOf(c); return i >= 0 ? RU[i] : c; }).join('') : null;
function matches(l, s) {
  if (!isPub(l)) return false;
  if (s.cat && s.cat !== 'all' && l.cat !== s.cat) return false;
  if (s.sub && l.sub !== s.sub) return false;
  if (s.section && l.section !== s.section) return false;
  if (s.ageGroup && Sizes.context(l).kids !== (s.ageGroup === 'Детское')) return false;
  if (s.gender && (l.a || {}).gender !== s.gender && (l.a || {}).gender !== 'Унисекс') return false;
  if (s.sizes && !Sizes.rank(l, s.sizes)) return false;
  if (s.q) { const qs = words(s.q), keys = TAGS.queryTags(s.q); if (qs.length && !relevance(l, qs, s.q)) return false; if (!qs.length && keys.length && !keys.some(k => (l.tags || makeTags(l)).includes(k))) return false; }
  const p = effectivePrice(l), a = parseFloat(s.min), b = parseFloat(s.max);
  if (!isNaN(a) || !isNaN(b)) { if (p == null) return false; if (!isNaN(a) && p < a) return false; if (!isNaN(b) && p > b) return false; }
  return true;
}
function cleanListing(b, l) {
  l = l || {};
  for (const [key,kind] of [['name','title'],['desc','desc'],['shopName','shop']]) {
    const value = b[key] !== undefined ? b[key] : l[key];
    const error = Validation.error(kind, value); if (error) need(400, error);
  }
  if (b.cat !== undefined) l.cat = CATS.includes(b.cat) ? b.cat : 'other';
  try { Object.assign(l, Pricing.clean(b,l)); } catch(e) { need(400,e.message); }
  ['name','shopName'].forEach(k => { if (b[k] !== undefined) l[k] = str(b[k], 80); });
  if (b.bazaar !== undefined) l.bazaar = bazOf(b.bazaar);
  if (b.sector !== undefined) { const v=Validation.clean(b.sector).toUpperCase(); if ((v || ['Саховат','Сомон'].includes(l.bazaar)) && Validation.sectorError(v)) need(400,Validation.sectorError(v)); l.sector=['Саховат','Сомон'].includes(l.bazaar)?v:''; }
  if (!['Саховат','Сомон'].includes(l.bazaar)) l.sector='';
  if (b.row !== undefined) l.row = onlyDigits(b.row).slice(0, 4);
  if (b.shopNum !== undefined) l.shopNum = onlyDigits(b.shopNum).replace(/^0+/, '').slice(0, 4); // контейнер 1..9999
  if (b.phone !== undefined) l.phone = tjPhone(b.phone); // Invalid numbers must not silently disappear.
  if (b.desc !== undefined) l.desc = Validation.clean(b.desc);
  if (b.sub !== undefined) {
    if (!SUBS.includes(b.sub) && b.sub !== '') need(400, 'Неизвестная категория');
    if (l.sub !== b.sub) l.section = '';
    l.sub = b.sub;
  }
  if (b.section !== undefined) {
    if (b.section && !Catalog.valid(l.sub, b.section)) need(400, 'Подкатегория не относится к выбранной категории');
    l.section = b.section || '';
  }
  if (b.a && typeof b.a === 'object') { l.a = {}; for (const k in b.a) if (ATTR[k]) l.a[k] = k === 'mat' ? Catalog.materialList(b.a[k]).join(', ').slice(0, 1000) : str(b.a[k], 30); if (l.a.made && !MADE.includes(l.a.made)) delete l.a.made; }
  if (l.a && l.a.ageGroup && !['Взрослое','Детское'].includes(l.a.ageGroup)) need(400, 'Выберите возрастную группу');
  if (l.a && l.a.gender && !['Женское','Мужское','Унисекс','Детское'].includes(l.a.gender)) need(400, 'Выберите для кого товар');
  if (b.material !== undefined) l.material = Catalog.materialList(str(b.material, 1000)).join(', '); // материал товара (понятное название: «Хлопок», «Натуральная кожа» и т.п.)
  if (Array.isArray(b.ways)) l.ways = [...new Set(b.ways.filter(x => ['phone','wa'].includes(x)))];
  if (b.contact !== undefined) l.contact = ['chat','both','phone','wa'].includes(b.contact) ? b.contact : 'chat';
  if (Array.isArray(b.photos)) {
    const original=(l.photos||[]).slice();
    l.photos=b.photos.filter(p=>typeof p==='string'&&(p.startsWith('data:image/')||p.startsWith('http'))).slice(0,16).map(p=>{
      if(cloud.cfg&&PUB){const index=original.findIndex((v,i)=>p===cloud.publicPhoto({id:l.id,photos:original},i,PUB));if(index>=0)return original[index];
        if(p.startsWith(PUB+'/l/'+encodeURIComponent(l.id)+'/photos/'))need(400,'Фото больше недоступно. Добавьте его заново');}
      return p;
    });
  }
  if (b.tags !== undefined) l.mtags = str(b.tags, 300);   // необязательные теги продавца
  if (b.hideTags !== undefined) l.hideTags = Array.isArray(b.hideTags) ? b.hideTags.map(x => str(x, 40)).filter(Boolean).slice(0, 20) : [];
  if (l.cat === 'clothes') Object.assign(l, Catalog.normalize(l));
  if (b.sizes !== undefined) {
    try { l.sizes = Sizes.clean(b.sizes, l); } catch (e) { need(400, e.message); }
    if (Sizes.options(l).required && !Sizes.has(l.sizes)) need(400, 'Выберите размер или стандарт');
    l.a = Object.assign({}, l.a, {size: Sizes.label(l.sizes)});
  } else if (l.sizes && (b.sub !== undefined || b.section !== undefined || b.a !== undefined)) {
    try { l.sizes = Sizes.clean(l.sizes, l); } catch { need(400, 'Обновите размеры для выбранной категории'); }
  }
  return l;
}
function threadOut(t, uid) {
  const l = db.listings[t.listingId], last = t.messages[t.messages.length-1];
  const other = db.users[uid === t.buyerId ? t.sellerId : t.buyerId];
  return { id:t.id, listingId:t.listingId, listing: l ? { id:l.id, name:l.name, price:Pricing.text(l), priceNum:Pricing.original(l), discountPrice:Pricing.sale(l), photo:l.photos[0]||null, archived:!!l.archived } : null,
    role: uid === t.buyerId ? 'buyer' : 'seller', other: pubUser(other), last: last ? Object.assign(shortMsg(last), { mine: last.from === uid }) : null, pin: t.pin || null,
    unread: uid === t.buyerId ? t.uB : t.uS, updatedAt: last ? last.t : t.createdAt };
}

/* ================= HTTP ================= */
const routes = [];
const route = (m, p, auth, h) => routes.push({ m, re: new RegExp('^' + p.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), auth, h });
class E extends Error { constructor(c, m) { super(m); this.code = c; } }
const need = (c, m) => { throw new E(c, m); };

/* ================= Админка: модерация ИИ, магазины, импорт чатов ================= */
const admin = require('./admin-core')({ db, touch, flush, cloud, route, need, rid, now, str, cleanListing, tagIt, tjPhone, bazOf, listingOut, notify,
  Catalog, Sizes, Validation, onlyDigits, env: process.env, stopping: () => stopping });


route('GET', '/', 0, () => ({ ok:true, app:'SUGD.TJ', bot: BOT ? '@' + BOT : null, time: now() }));
route('GET', '/health', 0, () => {if(cloud.cfg&&!cloud.healthy)need(503,'Хранилище временно недоступно');return {ok:true,storage:cloud.cfg?'supabase':'file'};});
route('GET', '/categories', 0, () => ({ items: Catalog.items }));

// Separate namespace: legacy Telegram sessions/users remain unchanged.
const waAuth = require('./whatsapp-auth')({ db, persist: () => { touch(); flush(); }, commit:durable, userOut: meUser });
route('POST', '/auth/whatsapp/start', 0, (q,b,u,req) => waAuth.start(req));
route('POST', '/auth/whatsapp/check', 0, (q,b,u,req) => waAuth.check(req,b));

// Guest accounts use ordinary sessions and all ordinary user APIs, never admin roles.
// The random 256-bit device secret is a bearer credential; only its hash is persisted.
const guestRate = new Map();
route('POST', '/auth/guest', 0, (q, b, u, req) => {
  if (typeof b.deviceKey !== 'string' || !/^[a-f0-9]{64}$/.test(b.deviceKey)) need(400, 'Неверный ключ гостевого аккаунта');
  const key = crypto.createHash('sha256').update(b.deviceKey).digest('hex');
  const accounts = db.guestAccounts = db.guestAccounts || {};
  let account = accounts[key], user = account && db.users[account.userId];
  if (!user) {
    const ip = req.socket.remoteAddress || 'unknown', t = now();
    for (const [k,v] of guestRate) if (t - v.t > 3600e3) guestRate.delete(k);
    const rate = guestRate.get(ip) || { t, n:0 };
    if (rate.n >= 40 || (!guestRate.has(ip) && guestRate.size >= 2000)) need(429, 'Слишком много новых аккаунтов. Попробуйте позже.');
    rate.n++; guestRate.set(ip,rate);
    user = { id:rid(12), name:'Гость', guest:true, createdAt:t, shopName:'', row:'', shopNum:'', phone:'' };
    db.users[user.id] = user; account = accounts[key] = { userId:user.id };
  }
  if (!user.guest) need(403, 'Недоступный аккаунт');
  if (!account.token || !db.sessions[account.token] || db.sessions[account.token].userId !== user.id) {
    account.token = rid(32); db.sessions[account.token] = { userId:user.id, createdAt:now() };
  }
  touch(); flush();
  return { status:'ok', token:account.token, user:meUser(user) };
});

// --- Вход через Telegram ---
route('POST', '/auth/start', 0, () => {
  if (!BOT) need(503, 'Бот не запущен');
  const code = rid(8); db.codes[code] = { status:'wait', createdAt: now() }; touch();
  return { code, link: `https://t.me/${BOT}?start=${code}`, tgLink: `tg://resolve?domain=${BOT}&start=${code}`, expiresIn: 600 };
});
route('GET', '/auth/check', 0, (q) => {
  const c = db.codes[q.code]; if (!c) need(404, 'Код не найден');
  if (now() - c.createdAt > 600e3) { delete db.codes[q.code]; touch(); need(410, 'Код устарел'); }
  if (c.status !== 'ok') return { status:'pending' };
  const token = rid(24); db.sessions[token] = { userId:c.userId, createdAt: now() }; delete db.codes[q.code]; touch();
  return { status:'ok', token, user: meUser(db.users[c.userId]) };
});
route('POST', '/auth/logout', 1, (q, b, u, req) => { delete db.sessions[req.token]; touch(); return { ok:true }; });

// --- Профиль ---
route('GET', '/me', 1, (q, b, u) => meUser(u));
route('PUT', '/me', 1, async (q, b, u) => { for (const [key,kind] of [['name','person'],['shopName','shop']]) { if (b[key] !== undefined && (key === 'name' || b[key])) { const error = Validation.error(kind,b[key]); if (error) need(400,error); } } if (b.ig) { const g = igNorm(b.ig); if (g && g !== u.ig) { if (!IGC[g] || IGC[g].ex == null) await igLoad(g); if (IGC[g] && IGC[g].ex === false) need(400, 'Instagram-аккаунт @' + g + ' не найден'); } }
  const profilePhone = b.phone !== undefined ? tjPhone(b.phone) : u.phone;
  const profileBazaar=b.bazaar!==undefined?bazOf(b.bazaar):u.bazaar, sector=b.sector!==undefined?Validation.clean(b.sector).toUpperCase():u.sector||'';
  if (b.sector!==undefined && (sector || ['Саховат','Сомон'].includes(profileBazaar)) && Validation.sectorError(sector)) need(400,Validation.sectorError(sector));
  ['name','shopName'].forEach(k => { if (b[k] !== undefined) u[k] = str(b[k], 60); });
  if (b.bazaar !== undefined) u.bazaar = bazOf(b.bazaar);
  u.sector=['Саховат','Сомон'].includes(profileBazaar)?sector:'';
  if (b.row !== undefined) u.row = onlyDigits(b.row).slice(0, 4); if (b.shopNum !== undefined) { const sn = onlyDigits(b.shopNum).replace(/^0+/, '').slice(0, 4); checkShop(sn, u.id, u.shopNum); u.shopNum = sn; } if (b.phone !== undefined) u.phone = profilePhone; if (b.about !== undefined) u.about = str(b.about, 200); if (b.ig !== undefined) { u.ig = igNorm(b.ig); if (u.ig) igLoad(u.ig); } if (b.avatar !== undefined) { if (!b.avatar) { delete u.avatar; } else { if (!/^data:image\/(jpeg|png|webp);base64,/.test(b.avatar) || b.avatar.length > 400e3) need(400, 'Фото слишком большое'); u.avatar = b.avatar; u.avTs = now(); } } touch(); return meUser(u); });
route('GET', '/ig/:name', 0, async (q, b, u, r, p) => { const un = igNorm(p.name); if (!un) need(400, 'Пустой ник'); if (!IGC[un] || !IGC[un].d) await igLoad(un); return { ig: un, exists: IGC[un] ? (IGC[un].ex === undefined ? null : IGC[un].ex) : null, igInfo: igPub(un) }; });
route('GET', '/users/:id', 0, (q, b, u, r, p) => pubUser(db.users[p.id]) || need(404, 'Нет пользователя'));

// --- Теги: словарь (правится без кода) и «неизвестные» слова ---
const requireAdmin = u => { if (!u || !u.admin) need(403, 'Только для админа'); };
route('GET', '/tags', 1, (q, b, u) => { requireAdmin(u); return ({ dict: TAGS.DICT(), count: TAGS.allowed().length, ai: { mode: 'github-actions', configured: !!AI_WORKER_TOKEN, ...aiStatus } }); });
// Служебный доступ: отдельный HMAC-токен, а не пользовательская сессия или API-ключ Gemini.
function workerAuth(req) {
  const provided = Buffer.from((req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
  const expected = Buffer.from(AI_WORKER_TOKEN);
  if (!expected.length || provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) need(401, 'Worker authentication required');
}
route('GET', '/internal/ai/jobs', 0, (q, b, u, req) => {
  workerAuth(req);
  const jobs = Object.values(db.listings).filter(l => !l.archived && l.tu.length && l.aiVersion !== aiVersion(l))
    .slice(0, Math.max(1, Math.min(Number(q.limit) || 5, 10))).map(l => ({
      id: l.id, version: aiVersion(l), text: tagText(l).slice(0, 1800),
      allowed: [...new Set(TAGS.allowed().concat(TAGS.layer1(l)))], unknown: l.tu
    }));
  return { jobs };
});
route('POST', '/internal/ai/results', 0, (q, b, u, req) => {
  workerAuth(req);
  if (!Array.isArray(b.results) || b.results.length > 10) need(400, 'Invalid results');
  let applied = 0, stale = 0;
  for (const r of b.results) {
    const l = db.listings[r.id];
    if (!l || l.archived || r.version !== aiVersion(l)) { stale++; continue; }
    if (l.aiVersion === r.version) continue; // повторная доставка безопасна
    if (!Array.isArray(r.tags) || !Array.isArray(r.unknown)) need(400, 'Invalid AI JSON');
    const allowed = new Map(TAGS.allowed().concat(TAGS.layer1(l)).map(t => [TAGS.norm(t).trim(), t]));
    l.ai2 = [...new Set(r.tags.filter(t => typeof t === 'string').map(t => allowed.get(TAGS.norm(t).trim())).filter(Boolean))].slice(0, 8);
    // Незнакомые слова должны действительно встречаться в тексте, а не выдумываться ИИ.
    tagIt(l); l.aiVersion = r.version; l.aiAt = now();
    l.aiModel = ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite'].includes(r.model) ? r.model : 'unknown';
    applied++;
  }
  aiStatus = db.aiStatus = { state: b.error ? 'error' : 'ok', processed: (aiStatus.processed || 0) + applied,
    lastRun: now(), lastApplied: applied, error: str(b.error, 120) };
  touch(); flush();
  return { applied, stale };
});
route('GET', '/tags/unknown', 1, (q, b, u) => { requireAdmin(u); return ({   // что добавить в словарь: частые слова, которых нет в tags.json
  items: Object.entries(db.unknown || {}).sort((a, b) => b[1].c - a[1].c).slice(0, Math.min(+q.limit || 100, 500))
    .map(([w, r]) => ({ word: w, count: r.c, last: r.t, ai: !!r.ai }))
}); });
route('GET', '/tags/resolve', 1, (q, b, u) => { requireAdmin(u);   // предпросмотр: что система поймёт в тексте
  const r = TAGS.layer2(String(q.text || q.q || ''));
  return { tags: r.tags, unknown: r.unknown, visible: r.tags.slice(0, 8) };
});
route('POST', '/tags/reload', 1, (q, b, u) => {   // перечитать tags.json на ходу после правки
  if (!u.admin) need(403, 'Только для админа');
  const n = TAGS.loadDict(__dirname + '/tags.json');
  for (const l of Object.values(db.listings)) tagIt(l, false);
  touch(); return { ok: true, tags: n };
});
route('POST', '/listings/:id/tag-hide', 1, (q, b, u, r, p) => {   // продавец убирает тег (ничего вводить не обязан)
  const l = own(p, u), t = str(b.tag, 40), all = TAGS.visible(l);
  if (all.indexOf(t) < 0) need(400, 'Такого тега нет');
  l.hideTags = (l.hideTags || []).filter(x => x !== t);
  l.hideTags.push(t); tagIt(l, false); touch(); return listingOut(l, true);
});
route('DELETE', '/listings/:id/tag-hide/:tag', 1, (q, b, u, r, p) => {   // вернуть скрытый тег
  const l = own(p, u); l.hideTags = (l.hideTags || []).filter(x => x !== decodeURIComponent(p.tag));
  tagIt(l); touch(); return listingOut(l, true);
});
// --- Объявления ---
route('GET', '/listings', 0, (q, b, u) => {
  if (q.sizes) { try { q.sizes = Sizes.query(q.sizes); } catch (e) { need(400, e.message); } }
  else if (q.size) { const ctx = {cat:q.sub || (q.cat === 'clothes' ? '' : q.cat),section:q.section,a:{gender:q.gender,ageGroup:q.ageGroup}}; q.sizes = Sizes.parse(q.size, ctx); if (!Sizes.has(q.sizes)) need(400, 'Укажите категорию и корректный размер'); }
  let arr = Object.values(db.listings);
  if (q.seller) { arr = arr.filter(l => l.sellerId === (q.seller === 'me' && u ? u.id : q.seller)); const mine = u && (q.seller === 'me' || q.seller === u.id); if (!mine) arr = arr.filter(isPub); if (q.archived !== undefined) arr = arr.filter(l => !!l.archived === (q.archived === '1')); }
  else { let qq = q, all = arr; arr = all.filter(l => matches(l, qq));
    if (!arr.length && q.q) { const sw = swapLayout(q.q); if (sw) { qq = Object.assign({}, q, { q: sw }); arr = all.filter(l => matches(l, qq)); if (arr.length) var fixedQ = sw; } }
    if (q.q && !+q.offset) { const k = String(qq.q).toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9 ]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 50); if (k && arr.length) { db.qlog = db.qlog || {}; db.qlog[k] = (db.qlog[k] || 0) + 1; } if (u) learnQuery(u, qq, 'search'); }
    if (qq.q && (q.sort || 'rec') === 'rec') { const qs = words(qq.q), qquery = qq.q, rec = recommend(arr, u), pos = new Map(rec.map((l, i) => [l.id, i]));
      arr = rec.map(l => [l, relevance(l, qs, qquery) * 2 - pos.get(l.id) / Math.max(10, rec.length) * 3]).sort((a, b) => b[1] - a[1]).map(x => x[0]); var ranked = 1; } }
  const s = q.sort || 'rec';
  if (s === 'new') arr.sort((a,b) => b.createdAt - a.createdAt);
  else if (s === 'cheap') arr.sort((a,b) => (effectivePrice(a) ?? 1e15) - (effectivePrice(b) ?? 1e15));
  else if (s === 'exp') arr.sort((a,b) => (effectivePrice(b) ?? -1) - (effectivePrice(a) ?? -1));
  else if (q.seller) arr.sort((a,b) => b.createdAt - a.createdAt);
  else if (!ranked) arr = recommend(arr, u);
  if (q.sizes) arr.sort((a,b) => Sizes.rank(b, q.sizes) - Sizes.rank(a, q.sizes));
  const off = +q.offset || 0, lim = Math.min(+q.limit || 40, 300);
  return { total: arr.length, fixedQ: fixedQ || undefined, items: arr.slice(off, off + lim).map(l => listingOut(l)) };
});
// подсказки как в Авито/WB: популярные запросы + названия/подкатегории по префиксу
route('GET', '/suggest', 0, (q) => {
  const raw = String(q.q || '').toLowerCase().replace(/ё/g, 'е').trim().slice(0, 60); if (!raw) return { items: Object.entries(db.qlog || {}).sort((a, b) => b[1] - a[1]).slice(0, 8).map(x => x[0]) };
  const n = swapLayout(raw) && !Object.keys(db.qlog || {}).some(k => k.startsWith(raw)) ? swapLayout(raw) : raw, cnt = {};
  const add = (p, w) => { p = p.replace(/\s+/g, ' ').trim(); if (p && p !== n && p.startsWith(n.split(' ')[0].slice(0, 2))) cnt[p] = (cnt[p] || 0) + w; };
  for (const [k, c] of Object.entries(db.qlog || {})) if (k.startsWith(n)) add(k, 3 + Math.log2(1 + c));
  const t = n.split(' '), last = t.pop(), head = t.join(' ');
  for (const l of Object.values(db.listings)) { if (!isPub(l)) continue; const nm = String(l.name || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
    if (nm.startsWith(n)) add(nm.split(' ').slice(0, t.length + 3).join(' '), 2);
    else for (const w of nm.split(' ')) if (w.length >= 3 && last && w.startsWith(last)) add((head ? head + ' ' : '') + w, 1); }
  return { items: Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a] || a.length - b.length).slice(0, 8), q: n !== raw ? n : undefined };
});
route('GET', '/listings/:id', 0, (q, b, u, r, p) => { const l = db.listings[p.id] || need(404, 'Объявление не найдено'); if (!(isPub(l) || l.archived || (u && (u.id === l.sellerId || u.admin)))) need(404, 'Объявление на проверке'); const tracked = learnListing(u, l, 'view'); if (!u || tracked) { l.views = (l.views||0) + 1; bump(l, 'v'); } touch(); return listingOut(l, true); });
// «Похожие объявления»: совпадение автотегов (включая найденные по словарю синонимы)
route('GET', '/listings/:id/similar', 0, (q, b, u, r, p) => {
  const l = db.listings[p.id] || need(404, 'Объявление не найдено');
  const baseTags = new Set(l.tags || makeTags(l)), hidden = new Set(u && u.hidden || []);
  const baseWords = new Set(words(l.name));
  const candidates = Object.values(db.listings).filter(x => isPub(x) && x.id !== l.id && !hidden.has(x.id) && (!u || x.sellerId !== u.id));
  const recOrder = new Map(recommend(candidates, u).map((x, i) => [x.id, i]));
  const productKeys = new Set(['двойка','тройка','халат','костюм','платье','юбка','рубашка','футболка','худи','свитер','кардиган','кофта','брюки','джинсы','шорты','куртка','шуба','пальто']);
  const baseProducts=TAGS.layer2(l.name).tags.filter(t=>productKeys.has(t));
  const ranked = candidates.map(x => {
    if (Sizes.context(l).kids !== Sizes.context(x).kids) return null;
    const baseCategory = Catalog.normalize(l), candidateCategory = Catalog.normalize(x);
    if(baseCategory.sub!=='other'&&candidateCategory.sub!=='other'&&baseCategory.sub!==candidateCategory.sub)return null;
    let score = 0, semantic = 0;
    for (const tag of (x.tags || makeTags(x))) if (baseTags.has(tag)) {
      if (tag.startsWith('k:') && !['Одежда','Другое','взрослое','детское','женское','мужское','унисекс'].includes(tag.slice(2))) { score += 2; semantic++; }
      if (tag.startsWith('w:') && baseWords.has(tag.slice(2))) { score += 2; semantic++; }
      if (tag.startsWith('a:')) score += 0.35;
      if (tag.startsWith('z:')) score += 0.5;
    }
    const sameGroup = baseCategory.sub !== 'other' && candidateCategory.sub === baseCategory.sub;
    const sameProduct = baseProducts.some(t=>TAGS.layer2(x.name).tags.includes(t));
    if (!sameGroup && !sameProduct) return null; // never match on seller/price/gender alone
    if (sameGroup) score += 6;
    if (l.section && x.section === l.section) score += 10;
    const a = l.a || {}, b = x.a || {};
    if (a.gender && b.gender && a.gender !== b.gender && a.gender !== 'Унисекс' && b.gender !== 'Унисекс') return null;
    if (l.sizes && x.sizes && Sizes.rank(x,l.sizes) === 2) score += 1;
    const priceA = effectivePrice(l), priceB = effectivePrice(x);
    if (priceA > 0 && priceB > 0) score += Math.max(0, 1 - Math.abs(Math.log(priceA / priceB))); 
    // Personalization breaks close matches; it must not displace genuinely similar items.
    score += 0.75 * (1 - recOrder.get(x.id) / Math.max(1, candidates.length));
    return { x, score };
  }).filter(Boolean).sort((a, b) => b.score - a.score || b.x.createdAt - a.x.createdAt || a.x.id.localeCompare(b.x.id));
  const limit = Math.max(1, Math.min(parseInt(q.limit, 10) || 20, 50));
  return { items: ranked.slice(0, limit).map(v => listingOut(v.x)) };
});
// Контейнер (магазин №): 1..9999, один номер — один продавец
function shopOwner(num, exceptId) {
  if (!num) return null;
  for (const x of Object.values(db.users)) if (x.id !== exceptId && x.shopNum === num) return x;
  for (const x of Object.values(db.listings)) if (x.sellerId !== exceptId && !x.archived && x.shopNum === num) return db.users[x.sellerId] || { id: x.sellerId };
  return null;
}
function checkShop(num, uid, cur) {
  if (!num || num === cur) return; // свой текущий номер не проверяем (старые данные)
  const n = +num; if (!(n >= 1 && n <= 9999)) need(400, 'Номер контейнера: от 1 до 9999');
  if (shopOwner(num, uid)) need(409, `Контейнер №${num} уже занят другим продавцом`);
}
function fillAddr(b, u) { // адрес продавца, указанный один раз, подставляется автоматически
  for (const k of ['bazaar', 'sector', 'row', 'shopNum', 'shopName']) if (!String(b[k] == null ? '' : b[k]).trim() && u[k]) b[k] = u[k];
  if (!String(b.phone || '').trim() && u.phone) b.phone = u.phone;
}
function saveAddr(u, l) { u.shopName = l.shopName; u.bazaar = l.bazaar || ''; u.sector = l.sector || ''; u.row = l.row; u.shopNum = l.shopNum; if (l.phone && !u.phone) u.phone = l.phone; }
route('POST', '/listings', 1, (q, b, u) => {
  fillAddr(b, u);
  const l = cleanListing(b, { id: rid(5), sellerId: u.id, createdAt: now(), views:0, contact:'chat', photos:[] });
  if (!l.name || l.name.length < 3) need(400, 'Название от 3 символов');
  if (!l.cat) need(400, 'Выберите категорию');
  if (!l.photos.length) need(400, 'Добавьте фото');
  if (!l.row || !l.shopNum || !l.shopName) need(400, 'Укажите ряд, номер и название магазина');
  checkShop(l.shopNum, u.id, u.shopNum);
  tagIt(l); db.listings[l.id] = l; admin.onListingCreated(l, u);
  saveAddr(u, l);
  touch();
  if (isPub(l)) announce(l);
  return listingOut(l, true);
});
function announce(l) {   // уведомления по сохранённым поискам — когда объявление стало публичным
  const u = { id: l.sellerId };
  for (const s of Object.values(db.searches)) if (s.userId !== u.id && matches(l, s)) notify(s.userId, `Новое по вашему поиску «${s.title}»:\n${l.name} — ${Pricing.text(l)}\nРяд ${l.row}, магазин №${l.shopNum}`);
}
function own(p, u) { const l = db.listings[p.id] || need(404, 'Объявление не найдено'); if (l.sellerId !== u.id) need(403, 'Это не ваше объявление'); return l; }
route('PUT', '/listings/:id', 1, (q, b, u, r, p) => { fillAddr(b, u); if (b.shopNum !== undefined) checkShop(onlyDigits(b.shopNum).replace(/^0+/, '').slice(0, 4), u.id, u.shopNum); const current = own(p, u), l = cleanListing(b, { ...current }); const wasPub = isPub(current); Object.assign(current, l); saveAddr(u, current); current.updatedAt = now(); current.aiAt = 0; current.ai2 = []; delete current.aiVersion; tagIt(current); admin.onListingEdited(current, u); touch(); if (!wasPub && isPub(current)) announce(current); return listingOut(current, true); });
route('POST', '/listings/:id/archive', 1, (q, b, u, r, p) => { const l = own(p, u); l.archived = true; touch(); return listingOut(l, true); });
route('POST', '/listings/:id/restore', 1, (q, b, u, r, p) => { const l = own(p, u); l.archived = false; l.createdAt = now(); touch(); return listingOut(l, true); });
route('POST', '/listings/:id/rise', 1, (q, b, u, r, p) => { const l = own(p, u); l.boostedUntil = now() + 7*864e5; l.freeRiseUsed = true; touch(); return listingOut(l, true); });
route('DELETE', '/listings/:id', 1, (q, b, u, r, p) => { own(p, u); delete db.listings[p.id]; for (const t of Object.values(db.threads)) if (t.listingId === p.id) delete db.threads[t.id]; touch(); return { ok:true }; });

// --- Избранное ---
// аналитика продавца: просмотры, избранное, диалоги по каждому объявлению + по дням (14 дней)
route('GET', '/my/stats', 1, (q, b, u) => {
  const days = []; for (let i = 13; i >= 0; i--) days.push(new Date(Date.now() - i*864e5).toISOString().slice(0,10));
  const items = Object.values(db.listings).filter(l => l.sellerId === u.id).map(l => {
    const st = l.st || {}, chats = Object.values(db.threads).filter(t => t.listingId === l.id).length;
    return { id:l.id, name:l.name, price:Pricing.text(l), priceNum:Pricing.original(l), discountPrice:Pricing.sale(l), photo:l.photos[0]||null, archived:!!l.archived, createdAt:l.createdAt,
      views:l.views||0, favCount:l.favCount||0, chats, daily: days.map(d => ({ d, v:(st[d]||{}).v||0, f:(st[d]||{}).f||0, c:(st[d]||{}).c||0 })) };
  }).sort((a,b) => b.views - a.views);
  const sum = k => items.reduce((s,x) => s + x[k], 0);
  return { days, total: { views:sum('views'), favs:sum('favCount'), chats:sum('chats'), listings:items.length }, items };
});
route('GET', '/favorites', 1, (q, b, u) => ({ items: (u.favs||[]).map(id => db.listings[id]).filter(isPub).map(l => listingOut(l)) }));
route('POST', '/favorites/:id', 1, (q, b, u, r, p) => { u.favs = u.favs || []; if (!u.favs.includes(p.id)) { u.favs.push(p.id); const fl = db.listings[p.id]; if (fl) { fl.favCount = (fl.favCount||0) + 1; bump(fl, 'f'); } learnListing(u, db.listings[p.id], 'fav'); } touch(); return { ok:true, favs:u.favs }; });
route('DELETE', '/favorites/:id', 1, (q, b, u, r, p) => { if ((u.favs||[]).includes(p.id)) { learnListing(u, db.listings[p.id], 'unfav'); const fl = db.listings[p.id]; if (fl) fl.favCount = Math.max(0, (fl.favCount||0) - 1); } u.favs = (u.favs||[]).filter(x => x !== p.id); touch(); return { ok:true, favs:u.favs }; });

// --- Сообщения ---
route('GET', '/threads', 1, (q, b, u) => {
  const a = Object.values(db.threads).filter(t => (t.buyerId === u.id || t.sellerId === u.id) && t.messages.length).map(t => threadOut(t, u.id)).sort((x,y) => y.updatedAt - x.updatedAt);
  return { unread: a.reduce((s,t) => s + t.unread, 0), items: a };
});
route('POST', '/listings/:id/thread', 1, (q, b, u, r, p) => {   // открыть/создать диалог покупателя
  const l = db.listings[p.id] || need(404, 'Объявление не найдено');
  if (l.sellerId === u.id) need(400, 'Это ваше объявление');
  const tid = l.id + '_' + u.id;
  if (!db.threads[tid]) { learnListing(u, l, 'chat'); bump(l, 'c'); }
  if (!db.threads[tid]) { db.threads[tid] = { id: tid, listingId: l.id, buyerId: u.id, sellerId: l.sellerId, messages: [], uB:0, uS:0, createdAt: now() }; touch(); }
  return threadOut(db.threads[tid], u.id);
});
function myThread(p, u) { const t = db.threads[p.id] || need(404, 'Диалог не найден'); if (t.buyerId !== u.id && t.sellerId !== u.id) need(403, 'Нет доступа'); return t; }
// сообщение для клиента: фото/голосовые, ответ, правка, удаление, закреп, прочтение
const msgOut = (m, uid) => ({ id:m.id, clientId:m.clientId, text:m.del ? '' : m.text, t:m.t, u:m.u || m.t, lid:m.lid, mine: m.from === uid, img: m.del ? undefined : m.img, voice: m.del ? undefined : m.voice, dur: m.dur, re: m.re && { id:m.re.id, text:m.re.text, mine: m.re.mine === uid }, ed: m.ed ? 1 : undefined, del: m.del ? 1 : undefined });
const shortMsg = m => m && Object.assign({}, m, { re: undefined, img: m.img ? 1 : undefined, voice: m.voice ? 1 : undefined, text: m.del ? '' : m.text, preview: m.del ? 'Сообщение удалено' : (m.text || (m.img ? 'Фото' : m.voice ? 'Голосовое сообщение' : m.lid ? 'Объявление' : '')) });
route('GET', '/threads/:id', 1, (q, b, u, r, p) => {
  const t = myThread(p, u), me = u.id === t.buyerId; if (me) { t.uB = 0; t.rB = now(); } else { t.uS = 0; t.rS = now(); } touch();
  const since = +q.since || 0;
  return Object.assign(threadOut(t, u.id), { pin: t.pin || null, otherRead: (me ? t.rS : t.rB) || 0,
    messages: t.messages.filter(m => m.t > since || (m.u || 0) > since).map(m => msgOut(m, u.id)) });
});
route('GET', '/threads/:id/messages/:mid/photo', 1, (q, b, u, r, p) => {
  const t = myThread(p, u), m = myMsg(t, p.mid, u);
  if (m.del || !m.img) need(404, 'Фото недоступно');
  return { img: m.img };
});
route('GET', '/threads/:id/messages/:mid/voice', 1, (q, b, u, r, p) => {
  const t = myThread(p, u), m = myMsg(t, p.mid, u);
  if (m.del || !m.voice) need(404, 'Голосовое недоступно');
  return { voice:m.voice, dur:m.dur };
});
const MEDIA = (v, re, max) => typeof v === 'string' && re.test(v) && v.length <= max ? v : '';
route('POST', '/threads/:id/messages', 1, (q, b, u, r, p) => {
  const t = myThread(p, u), text = str(b.text, 2000), img = MEDIA(b.img, /^data:image\/(jpeg|png|webp);base64,/, 900e3), voice = MEDIA(b.voice, /^data:audio\/[\w.+-]+(;codecs=[\w]+)?;base64,/, 1.5e6);
  if (b.img && !img) need(400, 'Фото повреждено или больше 900 КБ');
  if (b.voice && !voice) need(400, 'Голосовое повреждено или слишком большое');
  if (!text && !img && !voice) need(400, 'Пустое сообщение');
  const clientId = typeof b.clientId === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(b.clientId) ? b.clientId : '';
  if (b.clientId && !clientId) need(400, 'Некорректный идентификатор сообщения');
  if (clientId) {
    const previous = t.messages.find(x => x.from === u.id && x.clientId === clientId);
    if (previous) {
      if (!previous.del && (previous.text !== text || !cloud.equivalent(previous.img || '',img) || !cloud.equivalent(previous.voice || '',voice))) need(409, 'Идентификатор уже использован');
      return msgOut(previous, u.id);
    }
  }
  const m = { id: rid(4), clientId:clientId || undefined, from: u.id, text, t: now() }; if (b.listingId && db.listings[b.listingId]) m.lid = String(b.listingId);
  if (img) m.img = img; if (voice) { m.voice = voice; m.dur = Math.min(600, Math.max(0, +b.dur || 0)); }
  if (b.re) { const o = t.messages.find(x => x.id === b.re); if (o) m.re = { id:o.id, text: o.del ? 'Сообщение удалено' : str(o.text || (o.img ? 'Фото' : o.voice ? 'Голосовое сообщение' : ''), 120), mine: o.from }; }
  t.messages.push(m); if (t.messages.length > 3000) t.messages.splice(0, t.messages.length - 3000);
  const toBuyer = u.id === t.sellerId; if (toBuyer) t.uB++; else t.uS++; touch();
  const l = db.listings[t.listingId] || {};
  notify(toBuyer ? t.buyerId : t.sellerId, `${u.name || 'Пользователь'}${l.name ? ' · «' + l.name + '»' : ''}\n${text || (img ? 'Фото' : '🎤 Голосовое сообщение')}`);
  return msgOut(m, u.id);
});
function myMsg(t, id, u, own) { const m = t.messages.find(x => x.id === id) || need(404, 'Сообщение не найдено'); if (own && m.from !== u.id) need(403, 'Можно менять только свои сообщения'); return m; }
route('PUT', '/threads/:id/messages/:mid', 1, (q, b, u, r, p) => {   // редактировать (48 часов)
  const t = myThread(p, u), m = myMsg(t, p.mid, u, 1), text = str(b.text, 2000); if (!text || m.del) need(400, 'Пустое сообщение');
  if (now() - m.t > 48 * 36e5) need(400, 'Изменить можно в течение 48 часов'); m.text = text; m.ed = 1; m.u = now(); touch(); return msgOut(m, u.id);
});
route('DELETE', '/threads/:id/messages/:mid', 1, (q, b, u, r, p) => {  // удалить у всех
  const t = myThread(p, u), m = myMsg(t, p.mid, u, 1); m.del = 1; m.text = ''; delete m.img; delete m.voice; m.u = now();
  if (t.pin && t.pin.id === m.id) t.pin = null; touch(); return msgOut(m, u.id);
});
route('POST', '/threads/:id/pin', 1, (q, b, u, r, p) => {            // закрепить / открепить (b.id = null)
  const t = myThread(p, u); if (!b.id) t.pin = null; else { const m = myMsg(t, b.id, u); t.pin = { id:m.id, text: m.text || (m.img ? 'Фото' : m.voice ? 'Голосовое сообщение' : ''), t: now() }; }
  const last = t.messages[t.messages.length - 1]; if (last) last.u = now(); touch(); return { pin: t.pin };
});

// --- Новые входящие сообщения для системных уведомлений Android (фоновая служба приложения) ---
route('GET', '/updates', 1, (q, b, u) => {
  const since = +q.since || 0, items = [];
  for (const t of Object.values(db.threads)) {
    if (t.buyerId !== u.id && t.sellerId !== u.id) continue;
    const read = (u.id === t.buyerId ? t.rB : t.rS) || 0;
    const ms = t.messages.filter(m => m.t > Math.max(since,read) && m.from !== u.id && !m.del);
    if (!ms.length) continue;
    const o = db.users[ms[ms.length-1].from] || {}, l = db.listings[t.listingId] || {};
    items.push({ tid: t.id, name: o.shopName || o.name || 'Пользователь', item: l.name || '', messages: ms.slice(-5).map(m => m.del ? 'Сообщение удалено' : m.text || (m.img ? 'Фото' : m.voice ? 'Голосовое сообщение' : m.lid ? 'Объявление' : 'Сообщение')) });
  }
  return { now: now(), items };
});

// --- Контакты и личные чаты (без объявления) ---
route('GET', '/contacts', 1, (q, b, u) => {
  const seen = {}, items = [];
  Object.values(db.threads).sort((x,y) => (y.messages.length ? y.messages[y.messages.length-1].t : y.createdAt) - (x.messages.length ? x.messages[x.messages.length-1].t : x.createdAt)).forEach(t => {
    if (t.buyerId !== u.id && t.sellerId !== u.id) return;
    const oid = t.buyerId === u.id ? t.sellerId : t.buyerId;
    if (!oid || oid === u.id || seen[oid] || !db.users[oid]) return; seen[oid] = 1; items.push(pubUser(db.users[oid]));
  });
  return { items };
});
route('GET', '/contacts/find', 1, (q, b, u) => {
  const d = onlyDigits(q.phone).slice(-9); if (d.length < 9) need(400, 'Введите номер полностью: +992 и 9 цифр');
  const f = Object.values(db.users).find(x => x.id !== u.id && onlyDigits(x.phone).slice(-9) === d);
  return f ? pubUser(f) : need(404, 'Пользователь с таким номером не найден');
});
route('POST', '/users/:id/thread', 1, (q, b, u, r, p) => {
  const o = db.users[p.id] || need(404, 'Нет пользователя'); if (o.id === u.id) need(400, 'Это вы');
  const tid = 'd_' + [u.id, o.id].sort().join('_');
  if (!db.threads[tid]) { db.threads[tid] = { id: tid, listingId: null, buyerId: u.id, sellerId: o.id, messages: [], uB:0, uS:0, createdAt: now() }; touch(); }
  return threadOut(db.threads[tid], u.id);
});

// --- Отзывы ---
route('GET', '/users/:id/reviews', 0, (q, b, u, r, p) => {
  const a = db.reviews.filter(x => x.sellerId === p.id).sort((x,y) => y.t - x.t);
  return Object.assign(rating(p.id), { dist: [5,4,3,2,1].map(s => a.filter(x => x.stars === s).length),
    items: a.map(x => ({ id:x.id, stars:x.stars, text:x.text, t:x.t, author: (db.users[x.authorId]||{}).name || (db.users[x.authorId]||{}).shopName || 'Покупатель', listingName: x.listingName })) });
});
route('POST', '/users/:id/reviews', 1, (q, b, u, r, p) => {
  if (p.id === u.id) need(400, 'Нельзя оценить себя');
  if (!db.users[p.id]) need(404, 'Нет продавца');
  const t = Object.values(db.threads).find(t => ((t.sellerId === p.id && t.buyerId === u.id) || (t.sellerId === u.id && t.buyerId === p.id)) && (t.messages || []).length);
  if (!t) need(403, 'Отзыв можно оставить после переписки с продавцом');
  if (t.listingId == null && b.listingId) t.listingId = b.listingId;
  const stars = Math.max(1, Math.min(5, Math.round(+b.stars || 0))), text = str(b.text, 500);
  if (!stars) need(400, 'Поставьте оценку 1–5');
  db.reviews = db.reviews.filter(x => !(x.sellerId === p.id && x.authorId === u.id));
  db.reviews.push({ id: rid(4), sellerId: p.id, authorId: u.id, stars, text, t: now(), listingName: (db.listings[t.listingId]||{}).name || '' }); touch();
  notify(p.id, `Новый отзыв (${stars}/5): ${text}`);
  return rating(p.id);
});

// --- Сохранённые поиски ---
route('GET', '/searches', 1, (q, b, u) => ({ items: Object.values(db.searches).filter(s => s.userId === u.id).map(s => Object.assign({}, s, {
  total: Object.values(db.listings).filter(l => matches(l, s)).length,
  fresh: Object.values(db.listings).filter(l => matches(l, s) && l.createdAt > s.seen).length })) }));
route('POST', '/searches', 1, (q, b, u) => {
  const s = { sub: Catalog.group(b.sub) ? b.sub : '', section: Catalog.valid(b.sub, b.section) ? b.section : '', id: rid(4), userId: u.id, q: str(b.q, 60), cat: CATS.includes(b.cat) ? b.cat : 'all', min: str(b.min, 12), max: str(b.max, 12), sort: str(b.sort, 8) || 'rec', seen: now(), createdAt: now() };
  s.title = [s.q && '«' + s.q + '»', s.cat !== 'all' && s.cat, (s.min || s.max) && `${s.min ? 'от ' + s.min : ''} ${s.max ? 'до ' + s.max : ''} ₽`].filter(Boolean).join(', ') || 'Все объявления';
  db.searches[s.id] = s; learnQuery(u, s, 'saved'); touch(); return s;
});
route('POST', '/searches/:id/seen', 1, (q, b, u, r, p) => { const s = db.searches[p.id]; if (!s || s.userId !== u.id) need(404, 'Нет поиска'); s.seen = now(); touch(); return { ok:true }; });
route('DELETE', '/searches/:id', 1, (q, b, u, r, p) => { const s = db.searches[p.id]; if (s && s.userId === u.id) { delete db.searches[p.id]; touch(); } return { ok:true }; });

// --- Поделиться ---
route('GET', '/listings/:id/share', 0, (q, b, u, r, p) => {
  const l = db.listings[p.id] || need(404, 'Объявление не найдено');
  const url = shareUrl(l.id);
  return { url, text: `${l.name} — ${Pricing.text(l)}\n${l.bazaar ? 'Базар ' + l.bazaar + ', ' : ''}${l.sector ? 'сектор ' + l.sector + ', ' : ''}Ряд ${l.row}, магазин №${l.shopNum} (${l.shopName})` + (url ? `\n${url}` : '') };
});

// --- Рекомендации ---
// Явные сигналы из приложения (необязательно): {type:'hide'|'view'|'fav', listingId}
route('POST', '/events', 1, (q, b, u) => {
  if (b.type === 'search') { learnQuery(u, { q: str(b.q, 80), sub: Catalog.group(b.sub) ? b.sub : '', section: Catalog.valid(b.sub, b.section) ? b.section : '' }, 'search'); return { ok:true }; }
  const l = db.listings[b.listingId] || need(404, 'Объявление не найдено');
  if (!['hide','view','fav'].includes(b.type)) need(400, 'Неизвестное событие');
  learnListing(u, l, b.type); return { ok:true };
});
route('GET', '/recs', 0, (q, b, u) => {   // короткая подборка «Для вас»
  const ex = q.exclude ? String(q.exclude).split(',') : [];
  const arr = recommend(Object.values(db.listings).filter(l => isPub(l) && !ex.includes(l.id) && (!u || l.sellerId !== u.id)), u);
  return { personal: !!(u && u.interests && Object.keys(u.interests).length), items: arr.slice(0, Math.min(+q.limit || 20, 50)).map(l => listingOut(l)) };
});
route('GET', '/me/interests', 1, (q, b, u) => {   // отладка: что система «думает» о пользователе
  const t = now(), I = u.interests || {};
  return { items: Object.keys(I).map(k => ({ tag:k, w:+decayed(I[k], t).toFixed(2) })).sort((a,b) => b.w - a.w).slice(0, 30) };
});
route('DELETE', '/me/interests', 1, (q, b, u) => { u.interests = {}; u.seen = []; u.hidden = []; u.viewSignals = {}; touch(); return { ok:true }; });

function send(res, code, obj) {
  if (res.headersSent || res.writableEnded) return;
  const body = JSON.stringify(obj), ae = (res.req && res.req.headers['accept-encoding']) || '', gz = body.length > 1024 && /gzip/.test(ae);
  const h = { 'content-type':'application/json; charset=utf-8', 'access-control-allow-origin':'*', 'cache-control':'no-store',
    'access-control-allow-headers':'content-type, authorization, x-wa-session', 'access-control-allow-methods':'GET, POST, PUT, DELETE, OPTIONS' };
  if (gz) { h['content-encoding'] = 'gzip'; h.vary = 'accept-encoding'; }
  res.writeHead(code, h); res.end(gz ? require('zlib').gzipSync(body, { level: 4 }) : body);
}
process.on('uncaughtException', e => console.error('uncaught:', e));
process.on('unhandledRejection', e => console.error('unhandled:', e));
http.createServer(async (req, res) => {
  if(stopping)return send(res,503,{error:'Сервер перезапускается'});
  if (req.method === 'OPTIONS') return send(res, 204, {});
  const url = new URL(req.url, 'http://x'), q = Object.fromEntries(url.searchParams);
  if (url.pathname === '/webhooks/whatsapp') return waAuth.webhook(req, res, url);
  const lm = req.method === 'GET' && url.pathname.match(/^\/l\/([\w-]+)$/);
  if (lm) {
    const l = db.listings[lm[1]], esc = v => String(v || '').replace(/[&<>"]/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' })[c]);
    const appLink = 'glassmarket://listing/' + encodeURIComponent(lm[1]);
    const download = 'https://github.com/somontj5/server.js/raw/main/apk/SUGD.TJ-9.24.apk';
    const intent = 'intent://listing/' + encodeURIComponent(lm[1]) + '#Intent;scheme=glassmarket;package=ru.glassmarket.app;S.browser_fallback_url=' + encodeURIComponent(download) + ';end';
    const html = isPub(l) ? `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>${esc(l.name)}</title><meta property="og:title" content="${esc(l.name + ' — ' + Pricing.text(l))}"><meta property="og:description" content="${esc('Ряд ' + l.row + ', магазин №' + l.shopNum)}">
<body style="font-family:sans-serif;max-width:520px;margin:auto;padding:12px">${l.photos[0] ? `<img src="/l/${esc(l.id)}/photo" style="width:100%;border-radius:12px">` : ''}<h2>${esc(l.name)}</h2><h3>${esc(Pricing.text(l))}</h3><p>${l.bazaar ? 'Базар ' + esc(l.bazaar) + ', ' : ''}${l.sector ? 'сектор ' + esc(l.sector) + ', ' : ''}Ряд ${esc(l.row)}, магазин №${esc(l.shopNum)} (${esc(l.shopName)})</p>${l.material ? `<p>Материал: ${esc(l.material)}</p>` : ''}<p style="white-space:pre-wrap">${esc(l.desc)}</p><a id="openApp" href="${esc(intent)}" style="display:block;text-align:center;background:#075b46;color:#fff;padding:14px;border-radius:12px;text-decoration:none">Открыть в SUGD.TJ</a><p style="text-align:center"><a href="${download}">Скачать SUGD.TJ 9.24</a></p><p style="color:#777;font-size:13px">Если приложение не открылось автоматически, нажмите кнопку выше.</p><script>if(/Android/i.test(navigator.userAgent))location.href=${JSON.stringify(appLink)};</script></body>`
      : '<!doctype html><meta charset=utf-8><h3 style="font-family:sans-serif">Объявление снято с публикации</h3>';
    res.writeHead(isPub(l) ? 200 : 404, { 'content-type': 'text/html; charset=utf-8', 'cache-control':'no-store', 'x-content-type-options':'nosniff' }); return res.end(html);
  }
  const pm = req.method === 'GET' && url.pathname.match(/^\/l\/([\w-]+)\/(?:photo|photos\/(\d+))$/);
  if (pm) { const l = db.listings[pm[1]], raw = isPub(l) && l.photos[Number(pm[2]||0)], ph = cloud.cfg ? await cloud.data(raw).catch(()=>null) : raw, m = ph && ph.match(/^data:(image\/\w+);base64,(.+)$/);
    if (m) { res.writeHead(200, { 'content-type': m[1], 'cache-control': 'max-age=86400' }); return res.end(Buffer.from(m[2], 'base64')); }
    if (ph) { res.writeHead(302, { location: ph }); return res.end(); } res.writeHead(404); return res.end(); }
  const im = req.method === 'GET' && url.pathname.match(/^\/ig\/([a-z0-9._]{1,30})\/pic$/);
  if (im) { const d = IGC[im[1]] && IGC[im[1]].d; if (d && d.picBuf) { res.writeHead(200, { 'content-type': d.picType, 'cache-control': 'max-age=43200', 'access-control-allow-origin': '*' }); return res.end(d.picBuf); } res.writeHead(404); return res.end(); }
  const am = req.method === 'GET' && url.pathname.match(/^\/u\/([\w-]+)\/avatar$/);
  if (am) { const au = db.users[am[1]], avatar = au && au.avatar, image = cloud.cfg ? await cloud.data(avatar).catch(()=>null) : avatar, m = image && image.match(/^data:(image\/\w+);base64,(.+)$/);
    if (m) { res.writeHead(200, { 'content-type': m[1], 'cache-control': 'max-age=86400', 'access-control-allow-origin': '*' }); return res.end(Buffer.from(m[2], 'base64')); } res.writeHead(404); return res.end(); }
  const rt = routes.find(r => r.m === req.method && r.re.test(url.pathname));
  if (!rt) return send(res, 404, { error:'Не найдено' });
  let size = 0, chunks = [];
  req.on('data', c => { size += c.length; if (size > 20e6) { send(res, 413, { error:'Слишком большой запрос (фото)' }); req.destroy(); } else chunks.push(c); });
  req.on('end', async () => {
    try {
      let b = {}; if (chunks.length) { try { b = JSON.parse(Buffer.concat(chunks).toString()); } catch { need(400, 'Неверный JSON'); } }
      const tok = (req.headers.authorization || '').replace(/^Bearer\s+/i, ''); req.token = tok;
      const s = db.sessions[tok], u = s && db.users[s.userId];
      if (rt.auth && !u) need(401, 'Требуется вход');
      const out = await rt.h(q, b, u, req, url.pathname.match(rt.re).groups || {});
      flush();
      try {await durable();send(res,200,cloud.cfg?await cloud.expand(out):out)}catch{send(res,503,{error:'Не удалось подтвердить сохранение. Повторите запрос; данные не удалены.'})}
    } catch (e) { if (!(e instanceof E)) console.error(e); send(res, e.code || 500, { error: e.message || 'Ошибка сервера' }); }
  });
}).listen(PORT, '0.0.0.0', () => console.log(`Сервер: http://0.0.0.0:${PORT}` + (PUB ? `  публичный: ${PUB}` : '')));

// чистка просроченных кодов входа
setInterval(() => { waAuth.clean(); for (const c in db.codes) if (now() - db.codes[c].createdAt > 600e3) { delete db.codes[c]; touch(); } }, 60e3);
botLoop();
})().catch(e=>{console.error('Server initialization failed. Check database schema, configuration and writer lease. Existing data was not replaced.');if(/^(SUPABASE_|Both SUPABASE|Supabase |Cloud import|Legacy database|Database lease)/.test(e.message||''))console.error(e.message);process.exit(78)});

// The teacher of the data center.
// It opens the page in a browser with no window, lets the hidden teacher work for a while
// (it starts from everything already in the data center), then saves what was learned
// to the data branch: a new file of lessons, and the brain if it practised more.
//
//   node tools/teacher-run.mjs <folder with index.html> <checkout of the data branch> [minutes] [--no-push]
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn, execFileSync} from 'node:child_process';

const [appDir, dcDir, minArg] = process.argv.slice(2);
const MINUTES = +minArg || 30, PUSH = !process.argv.includes('--no-push');
const KN = path.join(dcDir, 'knowledge');
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// 1. a tiny web server: the page, and the data center's files next to it
const TYPES = {'.html': 'text/html; charset=utf-8', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8'};
const server = http.createServer((req, res) => {
  const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let file = null;
  if (u === '/' || u === '/index.html') file = path.join(appDir, 'index.html');
  else if (u.startsWith('/knowledge/') && !u.includes('..')) file = path.join(KN, u.slice('/knowledge/'.length));
  if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, {'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store'});
  fs.createReadStream(file).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const PORT = server.address().port;

// 2. a browser with no window, driven through its debugging connection
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'teacher-'));
const chrome = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0',
  `--user-data-dir=${profile}`, '--disable-background-timer-throttling', '--disable-renderer-backgrounding', 'about:blank'], {stdio: 'ignore'});
let dbgPort = 0;
for (let i = 0; i < 100 && !dbgPort; i++) {
  await sleep(200);
  try { dbgPort = +fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch (e) {}
}
if (!dbgPort) throw new Error('the browser did not start');
const target = await (await fetch(`http://127.0.0.1:${dbgPort}/json/new?${encodeURIComponent(`http://127.0.0.1:${PORT}/index.html?dc=run`)}`, {method: 'PUT'})).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let nextId = 1; const waiting = new Map();
ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); } };
const send = (method, params = {}) => new Promise(res => { const id = nextId++; waiting.set(id, res); ws.send(JSON.stringify({id, method, params})); });
async function evaluate(expression){
  const m = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true});
  if (m.error || m.result.exceptionDetails) throw new Error(JSON.stringify(m.error || m.result.exceptionDetails).slice(0, 300));
  return m.result.result.value;
}

// 3. wait until the page took everything from the data center, then let the teacher work
let ready = false;
for (let i = 0; i < 600 && !ready; i++) { await sleep(2000); try { ready = await evaluate('!!(window.__dc && window.__dc.ready())'); } catch (e) {} }
if (!ready) throw new Error('the page did not load the data center');
log('start', JSON.stringify(await evaluate('window.__dc.stat()')));
// the inbox: what people's computers sent since last time; the page checks each one before it is learned
let inboxAt = 0;
try { inboxAt = +JSON.parse(fs.readFileSync(path.join(KN, 'index.json'), 'utf8')).inboxAt || 0; } catch (e) {}
let inbox = {max: inboxAt, got: 0, added: 0};
try { inbox = await evaluate(`window.__dc.takeInbox(${inboxAt})`); } catch (e) { log('could not read the inbox', e.message); }
log('inbox', JSON.stringify(inbox));
const end = Date.now() + MINUTES * 60000;
while (Date.now() < end) { await sleep(Math.min(60000, end - Date.now())); log(JSON.stringify(await evaluate('window.__dc.stat()'))); }
const dump = await evaluate('window.__dc.dump()');
ws.close(); chrome.kill(); server.close();
try { fs.rmSync(profile, {recursive: true, force: true}); } catch (e) {}
log(`learned ${dump.items.length} new things; brain practised ${dump.brain ? dump.brain.steps : 0} times`);

// 4. save into the data branch: read the newest copy first, add to it, and try again if someone saved at the same moment
const git = (...a) => execFileSync('git', ['-C', dcDir, ...a], {stdio: ['ignore', 'pipe', 'inherit']}).toString();
const key = t => JSON.stringify([t.qs, t.dsl]);
function write(){
  const ixFile = path.join(KN, 'index.json');
  let ix = fs.existsSync(ixFile) ? JSON.parse(fs.readFileSync(ixFile, 'utf8')) : null;
  if (!ix || !Array.isArray(ix.files)) ix = {v: 1, files: [], count: 0, brain: null, level: 2};
  const have = new Set();
  ix.files.forEach(f => { try { JSON.parse(fs.readFileSync(path.join(KN, f), 'utf8')).forEach(t => have.add(key(t))); } catch (e) {} });
  const fresh = dump.items.filter(t => { const k = key(t); if (have.has(k)) return false; have.add(k); return true; });
  const stamp = Date.now() + '-gh';
  fs.mkdirSync(path.join(KN, 'lessons'), {recursive: true}); fs.mkdirSync(path.join(KN, 'brain'), {recursive: true});
  if (fresh.length) { const f = `lessons/${stamp}.json`; fs.writeFileSync(path.join(KN, f), JSON.stringify(fresh)); ix.files.push(f); ix.count = (+ix.count || 0) + fresh.length; }
  const bp = dump.brain;
  if (bp && !(ix.brain && +ix.brain.steps >= bp.steps)) {
    const old = ix.brain ? [...(ix.brain.files || []), ix.brain.keys] : [];
    const CH = 400000, files = [];
    for (let i = 0; i * CH < bp.data.length; i++) { const f = `brain/${stamp}-w${i}.txt`; files.push(f); fs.writeFileSync(path.join(KN, f), bp.data.slice(i * CH, (i + 1) * CH)); }
    const kf = `brain/${stamp}-keys.json`; fs.writeFileSync(path.join(KN, kf), JSON.stringify(bp.keys));
    old.forEach(f => { if (typeof f === 'string' && f.startsWith('brain/')) fs.rmSync(path.join(KN, f), {force: true}); });
    ix.brain = {files, keys: kf, D: bp.D, H: bp.H, C: bp.C, steps: bp.steps, acc: bp.acc, exams: bp.exams};
  }
  // many small files become a few big ones, so a new computer loads fast
  if (ix.files.length > 150) {
    const all = [];
    ix.files.forEach(f => { try { all.push(...JSON.parse(fs.readFileSync(path.join(KN, f), 'utf8'))); } catch (e) {} fs.rmSync(path.join(KN, f), {force: true}); });
    ix.files = [];
    for (let i = 0; i * 5000 < all.length; i++) { const f = `lessons/${stamp}-all${i}.json`; fs.writeFileSync(path.join(KN, f), JSON.stringify(all.slice(i * 5000, (i + 1) * 5000))); ix.files.push(f); }
    ix.count = all.length;
  }
  if (dump.level > (+ix.level || 0)) ix.level = dump.level;
  if (inbox.max > (+ix.inboxAt || 0)) ix.inboxAt = inbox.max;
  ix.updated = Date.now();
  fs.writeFileSync(ixFile, JSON.stringify(ix));
  return fresh.length;
}
if (!PUSH) { log('saved', write(), 'new things (not sent)'); process.exit(0); }
for (let k = 0; k < 6; k++) {
  git('fetch', '--depth=1', 'origin', 'data'); git('reset', '--hard', 'FETCH_HEAD');
  const n = write();
  git('add', '-A', 'knowledge');
  if (!git('status', '--porcelain').trim()) { log('nothing new to save'); process.exit(0); }
  git('commit', '-q', '-m', `המורה של מרכז הנתונים לימד ${n} דברים חדשים`);
  try { git('push', '-q', 'origin', 'HEAD:data'); log(`saved ${n} new things to the data center`); process.exit(0); }
  catch (e) { log('someone saved at the same moment, trying again'); await sleep(3000 + Math.random() * 5000); }
}
throw new Error('could not save to the data center');

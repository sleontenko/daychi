import assert from 'node:assert/strict';
import test from 'node:test';
import { atLevel, clock, createShelf, filterItems, neighbours, parseRoute, plural } from '../../practice_api/video_web/model.js';
import { createSession } from '../../practice_api/video_web/session.js';

const memory = (data = {}) => ({ data, getItem: k => data[k] ?? null, setItem(k, v) { data[k] = v; }, removeItem(k) { delete data[k]; } });
const item = (id, props) => ({ id, level: 'beginner', category: 'fan', kind: '', media: 'youtube', duration: 1200, ...props });

test('time and Russian plurals', () => {
  assert.deepEqual([0, 65, 3661, null].map(clock), ['0:00', '1:05', '1:01:01', '0:00']);
  assert.deepEqual([1, 2, 5, 11, 21].map(n => plural(n, 'запись', 'записи', 'записей')), ['1 запись', '2 записи', '5 записей', '11 записей', '21 запись']);
});

test('filters combine and unknown duration is never guessed', () => {
  const items = [item('a'), item('b', { level: 'all', duration: 3600 }), item('c', { level: 'advanced', media: 'audio', duration: null }), item('d', { level: null, duration: 4000 })];
  const ids = (filters, search) => filterItems(items, filters, search).map(i => i.id);
  assert.deepEqual(ids({}), ['a', 'b', 'c', 'd']);
  assert.deepEqual(ids({ level: 'beginner' }), ['a', 'b']);
  assert.deepEqual(ids({ duration: 'medium' }), ['b']);
  assert.deepEqual(ids({ duration: 'long' }), ['d']);
  assert.deepEqual(ids({ media: 'audio' }), ['c']);
  assert.deepEqual(ids({}, ['d', 'a']), ['d', 'a']);
  assert.deepEqual(ids({}, []), []);
  assert.equal(atLevel(null, 'teachers'), false);
});

test('positions resume, finish and survive damaged storage', () => {
  let now = 1; const storage = memory(), shelf = createShelf(storage, () => now++);
  shelf.record('a', 100, 1000); shelf.record('b', 990, 1000); shelf.record('c', 5, 1000);
  assert.equal(shelf.resume('a').seconds, 100);
  assert.equal(shelf.resume('b'), null); assert.equal(shelf.done('b'), true); assert.equal(shelf.resume('c'), null);
  assert.deepEqual(shelf.unfinished(), ['a']); assert.deepEqual(shelf.history(), ['c', 'b', 'a']);
  assert.equal(shelf.toggle('later', 'a'), true);
  assert.deepEqual(createShelf(storage).list('later'), ['a']);
  assert.equal(shelf.toggle('later', 'a'), false);
  assert.deepEqual(createShelf(memory({ 'daychi.video.v1': '{bad' })).history(), []);
  assert.deepEqual(createShelf(memory({ 'daychi.video.v1': 'null' })).history(), []);
});

test('routes accept only known shapes', () => {
  assert.deepEqual(parseRoute('#watch=m1&list=first&t=75'), { view: 'watch', id: 'm1', list: 'first', at: 75 });
  assert.deepEqual(parseRoute('#watch=m1&t=abc'), { view: 'watch', id: 'm1', list: null, at: null });
  assert.equal(parseRoute('#watch=<img>').view, 'home'); assert.equal(parseRoute('#view=mine').view, 'mine'); assert.equal(parseRoute('').view, 'home');
  assert.deepEqual(neighbours(['a', 'b'], 'a'), { index: 0, next: 'b' }); assert.equal(neighbours(['a', 'b'], 'b').next, null);
});

const reply = (status, body = {}) => async () => ({ ok: status < 400, status, json: async () => body });
const location = { pathname: '/wiki/video', hash: '#watch=m1' };
test('cabinet session returns to the same recording and sends no bearer', async () => {
  let sent; const storage = memory({ 'daychee-web-token': 'old' });
  const session = createSession({ dataset: { cabinetWeb: '1', cabinetProfile: 'staging' }, storage, location, fetch: async (_, o) => { sent = o; return { ok: false, status: 401 }; } });
  await assert.rejects(session.get('/x'), e => e.status === 401);
  assert.deepEqual(sent.headers, {});
  assert.equal(session.entry(), 'https://staging.xuanxue.su/wiki?returnTo=%2Fwiki%2Fvideo%23watch%3Dm1');
  assert.throws(() => createSession({ dataset: { cabinetWeb: '1', cabinetProfile: 'evil' }, storage, location }));
});

test('invitation session stores a token and drops it when revoked', async () => {
  const storage = memory(), make = fetch => createSession({ dataset: {}, storage, location, fetch });
  assert.equal(make().signedIn(), false);
  assert.match(await make(reply(400, { detail: { code: 'used' } })).redeem('ABC'), /уже использован/);
  assert.equal(await make(reply(200, { token: 't1' })).redeem(' https://x/#CODE '), null);
  const session = make(reply(401)); assert.equal(session.signedIn(), true);
  await assert.rejects(session.get('/x'), e => e.status === 401);
  assert.equal(session.signedIn(), false); assert.deepEqual(storage.data, {});
});

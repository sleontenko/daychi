import { LEVELS, LEVEL_NAME, DURATIONS, MEDIA, atLevel, clock, createShelf, filterItems, neighbours, parseRoute, plural } from './model.js';
import { mediaPlayer, youtubePlayer } from './player.js';
import { createSession } from './session.js';

const root = document.getElementById('app'), rail = document.getElementById('rail');
let storage; try { storage = localStorage; } catch { storage = { getItem: () => null, setItem() {}, removeItem() {} }; }
const session = createSession({ dataset: document.body.dataset, storage, location, fetch: (...a) => fetch(...a) });
const shelf = createShelf(storage);
const PAGE = 24;
const filters = { q: '', level: '', duration: '', media: '', category: '', kind: '' };
let library = null, byId = new Map(), searchIds = null, searchTicket = 0, shown = PAGE, showAll = false;
let player = null, routeTicket = 0, currentHash = location.hash, forward = false;
const scroll = new Map();

const ICONS = {
  video: 'M4 6h12v12H4zM16 10l5-3v10l-5-3', playlists: 'M4 6h16M4 12h10M4 18h10M17 13l4 2.5-4 2.5z',
  mine: 'M6 3h12v18l-6-4.5L6 21z', wiki: 'M5 4h10l4 4v12H5zM9 12h6M9 16h6',
  back: 'M15 18l-6-6 6-6', search: 'M11 4a7 7 0 100 14 7 7 0 000-14zM20 20l-4-4', audio: 'M4 14v-2a8 8 0 0116 0v2M4 14h3v6H4zM17 14h3v6h-3z',
};
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg'), path = document.createElementNS(ns, 'path');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true'); path.setAttribute('d', ICONS[name]); svg.append(path); return svg;
}
// All catalog text goes through text nodes, never HTML.
function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.flat().filter(c => c !== null && c !== undefined && c !== false));
  return node;
}
const link = (hash, props, ...children) => h('a', { href: hash || '#', ...props }, ...children);
const watchHash = (id, list) => '#' + new URLSearchParams({ watch: id, ...(list ? { list } : {}) });

// ---- Каркас ----
function drawRail(active) {
  const tabs = [['', 'video', 'Видео'], ['#view=playlists', 'playlists', 'Плейлисты'], ['#view=mine', 'mine', 'Моё']];
  rail.replaceChildren(...tabs.map(([hash, key, label]) => link(hash, { 'aria-current': active === key ? 'page' : null }, icon(key), h('span', {}, label))),
    h('a', { href: '/wiki' }, icon('wiki'), h('span', {}, 'Вики')));
  rail.hidden = false;
}
function state(title, text, ...actions) {
  rail.hidden = true;
  root.className = '';
  root.replaceChildren(h('div', { class: 'state' }, h('h1', {}, title), text && h('p', {}, text), ...actions));
}
const button = (label, onclick, cls = 'primary') => h('button', { type: 'button', class: cls, onclick }, label);

function showLogin(blocked = false, message = '') {
  stopPlayer();
  library = null; byId = new Map(); searchIds = null;
  if (session.cabinet) {
    return blocked ? state('Доступ ограничен', 'Кабинет школы сейчас не открывает материалы для этого аккаунта.', h('a', { class: 'primary', href: session.home() }, 'Открыть кабинет'))
      : state('Видео школы', 'Записи занятий открыты для учеников школы.', h('a', { class: 'primary', href: session.entry() }, 'Войти через кабинет'));
  }
  const error = h('p', { class: 'error', role: 'alert' }, message), input = h('input', { name: 'code', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', 'aria-label': 'Код приглашения', placeholder: 'Код приглашения', required: true });
  const form = h('form', { class: 'login', onsubmit: async event => {
    event.preventDefault(); const submit = form.querySelector('button'); submit.disabled = true;
    const problem = await session.redeem(input.value); submit.disabled = false;
    if (problem) error.textContent = problem; else boot();
  } }, input, h('button', { class: 'primary' }, 'Войти'));
  state('Видео школы', 'Записи занятий открыты для учеников школы. Введите код приглашения.', form, error);
}
function failed(error, retry) {
  if (error?.status === 401) return showLogin(false, session.cabinet ? '' : 'Доступ закончился или был отозван. Введите новый код.');
  if (error?.status === 403) return showLogin(true, 'Доступ ограничен.');
  stopPlayer();
  state('Видео временно недоступны', error?.status ? 'Сервер не ответил. Попробуйте ещё раз.' : 'Проверьте интернет и попробуйте ещё раз.', button('Повторить', retry));
}

async function boot() {
  if (!session.signedIn()) return showLogin();
  state('Загружаем видео…');
  try { library = await session.get('/api/wiki/video/library'); } catch (error) { return failed(error, boot); }
  byId = new Map(library.items.map(i => [i.id, i]));
  route();
}

// ---- Карточки ----
function thumb(item, cls = '') {
  const progress = shelf.progress(item.id), box = h('span', { class: 'thumb ' + cls });
  if (item.youtube) box.append(h('img', { src: `https://i.ytimg.com/vi/${item.youtube}/mqdefault.jpg`, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', onerror: e => e.target.remove() }));
  else { box.classList.add('sound'); box.append(icon(item.media === 'audio' ? 'audio' : 'video')); }
  if (item.has_notes) box.append(h('span', { class: 'badge' }, 'Есть конспект'));
  const duration = item.duration || progress?.duration;
  if (duration) box.append(h('span', { class: 'time' }, clock(duration)));
  if (progress && duration) { const bar = h('i'); bar.style.width = Math.min(100, progress.seconds / duration * 100) + '%'; box.append(h('span', { class: 'bar' }, bar)); }
  return box;
}
const meta = item => [item.media === 'audio' && 'Аудио', item.category_name, item.date].filter(Boolean).join(' · ');
const card = (item, list) => link(watchHash(item.id, list), { class: 'card' }, thumb(item), h('strong', {}, item.title), h('small', {}, meta(item)));
const grid = (items, list) => h('div', { class: 'grid' }, items.map(i => card(i, list)));
const section = (title, body, more) => h('section', {}, h('div', { class: 'head' }, h('h2', {}, title), more), body);
function playlistCard(p) {
  const items = p.items.map(id => byId.get(id)), hours = items.every(i => i.duration) && items.reduce((n, i) => n + i.duration, 0) / 3600;
  const seen = p.items.filter(id => shelf.done(id)).length;
  return link('#playlist=' + p.id, { class: 'playlist ' + (p.level || 'none') }, h('b', {}, LEVEL_NAME[p.level] || 'Ступень уточняется'), h('strong', {}, p.title), h('span', {}, p.description),
    h('small', {}, [plural(items.length, 'запись', 'записи', 'записей'), hours && hours.toFixed(1).replace('.', ',') + ' ч', seen && `просмотрено ${seen}`].filter(Boolean).join(' · ')));
}

// ---- Главная ----
const select = (name, options, label) => h('select', { 'aria-label': label, class: filters[name] ? 'on' : '', onchange: e => { filters[name] = e.target.value; shown = PAGE; drawHome(); root.querySelector(`select[aria-label="${label}"]`)?.focus(); } },
  options.map(([value, text]) => h('option', { value, selected: filters[name] === value }, text)));
let typing;
function home() {
  root.className = 'page';
  const input = h('input', { type: 'search', placeholder: 'Поиск по видео, терминам и конспектам', 'aria-label': 'Поиск по видео', value: filters.q, maxlength: 200, oninput: () => { clearTimeout(typing); typing = setTimeout(() => search(input.value), 250); } });
  root.replaceChildren(h('header', { class: 'top' }, h('h1', {}, 'Видео'), h('label', { class: 'search' }, icon('search'), input)), h('div', { id: 'filters' }), h('div', { id: 'results', 'aria-live': 'polite' }));
  drawHome();
}
async function search(value) {
  const own = ++searchTicket; filters.q = value.trim(); shown = PAGE;
  if (!filters.q) { searchIds = null; return drawHome(); }
  try { const { ids } = await session.get('/api/wiki/video/search?' + new URLSearchParams({ q: filters.q })); if (own === searchTicket) { searchIds = ids; drawHome(); } }
  catch (error) {
    if (own !== searchTicket) return;
    if (error.status === 401 || error.status === 403) return failed(error);
    searchIds = null; const out = document.getElementById('results');
    if (out) out.replaceChildren(h('p', { class: 'empty', role: 'alert' }, 'Поиск не ответил. ', button('Повторить', () => search(filters.q), 'text')));
  }
}
function drawHome() {
  const bar = document.getElementById('filters'), out = document.getElementById('results'); if (!bar || !out) return;
  const categories = [...new Map(library.items.map(i => [i.category, i.category_name]))], kinds = [...new Set(library.items.map(i => i.kind).filter(Boolean))];
  bar.replaceChildren(h('div', { class: 'chips', role: 'group', 'aria-label': 'Ступень' }, LEVELS.map(([value, label]) => h('button', { type: 'button', 'aria-pressed': String(filters.level === value), onclick: () => { filters.level = value; shown = PAGE; drawHome(); } }, label))),
    h('div', { class: 'chips selects' }, select('category', [['', 'Все разделы'], ...categories], 'Раздел'), select('duration', DURATIONS, 'Длительность'), select('media', MEDIA, 'Формат'), kinds.length > 1 && select('kind', [['', 'Любой тип'], ...kinds.map(k => [k, k])], 'Тип занятия')));
  const found = filterItems(library.items, filters, searchIds), narrowed = filters.q || filters.duration || filters.media || filters.category || filters.kind;
  if (narrowed || showAll) {
    out.replaceChildren(section(narrowed ? `Найдено: ${found.length}` : 'Все записи', found.length ? grid(found.slice(0, shown)) : h('p', { class: 'empty' }, 'Ничего не нашлось. Попробуйте другое слово или уберите фильтр.'),
      button(narrowed ? 'Сбросить' : 'Свернуть', () => { Object.assign(filters, { q: '', duration: '', media: '', category: '', kind: '' }); searchIds = null; ++searchTicket; clearTimeout(typing); showAll = false; root.querySelector('.search input').value = ''; drawHome(); }, 'text')),
      ...(filters.duration ? [h('p', { class: 'hint' }, 'У части записей длительность пока неизвестна, в этот фильтр они не попадают.')] : []),
      ...(found.length > shown ? [button('Показать ещё', () => { shown += PAGE; drawHome(); }, 'more')] : []));
    return;
  }
  const going = shelf.unfinished().map(id => byId.get(id)).filter(i => i && atLevel(i.level, filters.level)).slice(0, 2);
  const playlists = library.playlists.filter(p => atLevel(p.level, filters.level));
  out.replaceChildren(...[
    going.length && section('Продолжить просмотр', h('div', { class: 'going' }, going.map(item => {
      const p = shelf.progress(item.id), total = item.duration || p.duration;
      return link(watchHash(item.id), { class: 'continue' }, thumb(item), h('span', {}, h('small', {}, item.category_name), h('strong', {}, item.title), h('small', {}, total ? `Осталось ${clock(total - p.seconds)}` : `Остановились на ${clock(p.seconds)}`)));
    }))),
    playlists.length && section(filters.level ? 'Плейлисты для вашей ступени' : 'Плейлисты', h('div', { class: 'playlists' }, playlists.slice(0, 3).map(playlistCard)), link('#view=playlists', {}, 'Все плейлисты')),
    found.length && section('Новое с занятий', grid(found.slice(0, 8)), button(`Все записи (${found.length})`, () => { showAll = true; drawHome(); scrollTo(0, 0); }, 'text')),
    !found.length && h('p', { class: 'empty' }, 'На этой ступени пока нет записей.'),
  ].filter(Boolean));
}

// ---- Плейлисты и моё ----
function playlists() {
  root.className = 'page';
  const list = library.playlists.filter(p => atLevel(p.level, filters.level));
  root.replaceChildren(h('header', { class: 'top' }, h('h1', {}, 'Плейлисты')),
    h('div', { class: 'chips', role: 'group', 'aria-label': 'Ступень' }, LEVELS.map(([value, label]) => h('button', { type: 'button', 'aria-pressed': String(filters.level === value), onclick: () => { filters.level = value; playlists(); } }, label))),
    list.length ? h('div', { class: 'playlists' }, list.map(playlistCard)) : h('p', { class: 'empty' }, 'Для этой ступени плейлистов пока нет.'));
}
const row = (item, number, current, list) => link(watchHash(item.id, list), { class: 'row', 'aria-current': current === item.id ? 'true' : null }, h('span', { class: 'num' }, String(number)), h('strong', {}, item.title),
  h('small', {}, current === item.id ? 'сейчас' : shelf.done(item.id) ? 'просмотрено' : item.duration ? clock(item.duration) : item.media === 'audio' ? 'аудио' : ''));
function playlist(id) {
  const p = library.playlists.find(v => v.id === id); if (!p) return missing();
  const next = p.items.find(v => !shelf.done(v)) || p.items[0];
  root.className = 'page';
  root.replaceChildren(link('#view=playlists', { class: 'back' }, icon('back'), 'Плейлисты'), h('header', { class: 'intro' }, h('small', {}, LEVEL_NAME[p.level] || 'Ступень уточняется'), h('h1', {}, p.title), h('p', {}, p.description), link(watchHash(next, p.id), { class: 'primary' }, p.items.some(v => shelf.progress(v)) ? 'Продолжить' : 'Начать')),
    h('div', { class: 'rows' }, p.items.map((v, i) => row(byId.get(v), i + 1, null, p.id))));
}
function mine() {
  root.className = 'page';
  const pick = ids => ids.map(id => byId.get(id)).filter(Boolean), blocks = [['Смотреть позже', pick(shelf.list('later'))], ['Избранное', pick(shelf.list('favorite'))], ['История', pick(shelf.history()).slice(0, 24)]].filter(([, v]) => v.length);
  root.replaceChildren(h('header', { class: 'top' }, h('h1', {}, 'Моя библиотека')), h('p', { class: 'hint' }, 'Списки и место остановки хранятся только на этом устройстве.'),
    ...(blocks.length ? blocks.map(([title, items]) => section(title, grid(items))) : [h('p', { class: 'empty' }, 'Здесь появятся записи, которые вы начнёте смотреть или сохраните.')]),
    session.cabinet ? h('a', { class: 'logout', href: session.logoutUrl() }, 'Выйти') : button('Выйти', async () => { await session.logout(); showLogin(); }, 'logout'));
}
function missing() { root.className = 'page'; root.replaceChildren(h('p', { class: 'empty' }, 'Такой записи больше нет. '), link('', { class: 'primary' }, 'Ко всем видео')); }

// ---- Просмотр ----
function stopPlayer() { player?.destroy(); player = null; }
async function watch({ id, list, at }) {
  const own = ++routeTicket, item = byId.get(id); if (!item) return missing();
  const p = library.playlists.find(v => v.id === list && v.items.includes(id));
  const queue = p ? p.items : library.items.filter(i => i.category === item.category).map(i => i.id);
  // Outside a playlist show a short window that always includes the current recording.
  const from = p ? 0 : Math.max(0, queue.indexOf(id) - 2), visible = p ? queue : queue.slice(from, from + 20), { index, next } = neighbours(queue, id);
  const stage = h('div', { class: 'stage' + (item.media === 'audio' ? ' audio' : '') }, h('p', {}, 'Открываем запись…'));
  const parts = h('div', { class: 'chips', hidden: true }), notice = h('div', { class: 'notice', role: 'status' }), summary = h('p', { class: 'summary' });
  const toggle = (name, off, on) => { const b = h('button', { type: 'button', 'aria-pressed': String(shelf.has(name, id)), onclick: () => { const active = shelf.toggle(name, id); b.setAttribute('aria-pressed', String(active)); b.textContent = active ? on : off; } }, shelf.has(name, id) ? on : off); return b; };
  const tabs = h('div', { role: 'tablist', 'aria-label': 'Разбор записи' }), panel = h('div', { role: 'tabpanel', id: 'panel' }, h('p', { class: 'hint' }, 'Загружаем разбор…'));
  root.className = 'watch';
  root.replaceChildren(link(p ? '#playlist=' + p.id : '', { class: 'back' }, icon('back'), p ? `${p.title} · ${index + 1} из ${queue.length}` : 'Видео'),
    h('div', { class: 'columns' }, h('article', {}, stage, parts, notice, h('h1', {}, item.title),
      h('div', { class: 'tags' }, LEVEL_NAME[item.level] && h('span', { class: 'level' }, LEVEL_NAME[item.level]), h('span', {}, item.category_name), item.kind && h('span', {}, item.kind), h('span', { class: 'actions' }, toggle('favorite', 'В избранное', 'В избранном'), toggle('later', 'Смотреть позже', 'Отложено'))), summary),
    h('aside', { 'aria-label': 'Разбор записи' }, tabs, panel)));

  const path = '/api/wiki/video/items/' + encodeURIComponent(id);
  let data; try { data = await session.get(path); } catch (error) {
    if (own !== routeTicket) return;
    if (error.status === 404) return missing();
    return failed(error, route);
  }
  if (own !== routeTicket) return;
  const saved = shelf.resume(id); let part = at === null ? Math.min(saved?.part || 0, data.sources.length - 1) : 0, last = 0;
  const points = data.notes?.points || [];
  function light(seconds) {
    const starts = [...panel.querySelectorAll('.point')]; let active = null;
    for (const b of starts) if (Number(b.dataset.at) <= seconds) active = b;
    for (const b of starts) b.classList.toggle('on', b === active);
  }
  function play(number, start) {
    stopPlayer(); part = number; notice.replaceChildren();
    const source = data.sources[number], options = { start, title: item.title,
      onTime(seconds, duration) { light(seconds); if (Math.abs(seconds - last) >= 5) { last = seconds; shelf.record(id, seconds, duration, number); } },
      onEnded() {
        if (number + 1 < data.sources.length) return notice.replaceChildren(button(`Часть ${number + 2}`, () => play(number + 1, 0)));
        shelf.record(id, item.duration || last + 1, item.duration || last + 1, number);
        if (next) notice.replaceChildren(h('span', {}, 'Дальше: ' + byId.get(next).title), link(watchHash(next, p?.id), { class: 'primary' }, 'Смотреть'));
      },
      onError() { notice.replaceChildren(h('span', {}, 'Запись не открывается. Возможно, к файлу закрыт доступ.'), button('Повторить', () => play(number, player?.time() || start))); },
      refresh: async () => (await session.get(path)).sources[number].url };
    stage.classList.toggle('audio', source.type === 'audio');
    if (source.type === 'youtube') player = youtubePlayer(stage, source.id, options);
    else { const box = h('div', { class: 'media' }); stage.replaceChildren(...(source.type === 'audio' ? [icon('audio')] : []), box); player = mediaPlayer(box, source, options); }
    if (data.sources.length > 1) { parts.hidden = false; parts.replaceChildren(...data.sources.map((_, i) => h('button', { type: 'button', 'aria-pressed': String(i === number), onclick: () => play(i, 0) }, 'Часть ' + (i + 1)))); }
  }
  const start = at ?? saved?.seconds ?? 0;
  play(part, start);
  if (at === null && saved) notice.replaceChildren(h('span', {}, `Продолжаем с ${clock(saved.seconds)}`), button('Сначала', () => { player.seek(0); notice.replaceChildren(); }, 'text'));
  // Timestamps belong to the source they were checked against, not to whichever part is playing.
  const seek = (seconds, resource) => { notice.replaceChildren(); const number = data.sources.findIndex(s => s.resource === resource); if (number >= 0 && part !== number) play(number, seconds); else player.seek(seconds); if (matchMedia('(max-width: 899px)').matches) stage.scrollIntoView({ block: 'start' }); };
  const stamp = (seconds, resource) => h('button', { type: 'button', class: 'stamp', 'aria-label': 'Перейти к ' + clock(seconds), onclick: () => seek(seconds, resource) }, clock(seconds));
  if (data.notes) summary.append(data.notes.summary + ' ', h('small', {}, 'Конспект — черновик, проверенный по источнику, не одобрен преподавателем.'));

  const panels = {
    notes: () => points.length ? [h('h2', {}, 'Тезисы · нажмите, чтобы перейти'), ...points.map(point => h('button', { type: 'button', class: 'point', 'data-at': point.start_seconds, onclick: () => seek(point.start_seconds, data.notes.resource_id) }, h('span', { class: 'stamp' }, clock(point.start_seconds)), h('span', {}, point.text)))] : [h('p', { class: 'hint' }, 'Конспекта к этой записи пока нет.')],
    terms: () => data.terms.length ? [h('h2', {}, 'Понятия из вики'), ...data.terms.map(term => h('div', { class: 'term' }, h('a', { href: '/wiki#view=concept&id=' + encodeURIComponent(term.id) }, term.title), term.note && h('p', {}, term.note), term.seconds !== null && stamp(term.seconds, data.notes?.resource_id)))] : [h('p', { class: 'hint' }, 'Понятия к этой записи пока не размечены.')],
    article() {
      if (!data.article) return [h('p', { class: 'hint' }, 'Статья по этому занятию ещё готовится.')];
      const evidence = new Map(data.article.evidence.map(e => [e.id, e]));
      const own = new Set([data.article.resource_id]);
      const paragraph = claim => h('p', {}, claim.text + ' ', claim.evidence_ids.map(v => evidence.get(v)).filter(e => e && own.has(e.resource_id) && Number.isFinite(e.start_seconds)).map(e => stamp(e.start_seconds, e.resource_id)));
      return [...data.article.introduction.map(paragraph), ...data.article.sections.flatMap(s => [h('h3', {}, s.heading), ...s.paragraphs.map(paragraph)]), h('a', { href: '/wiki#view=article&id=' + encodeURIComponent(id) }, 'Открыть в вики')];
    },
    next: () => [h('h2', {}, p ? p.title : 'Ещё из раздела'), h('div', { class: 'rows' }, visible.map((v, i) => row(byId.get(v), from + i + 1, id, p?.id)))],
  };
  const names = { notes: 'Конспект', terms: 'Термины', article: 'Статья', next: 'Далее' };
  function open(name, focus = false) {
    tabs.replaceChildren(...Object.entries(names).map(([key, label]) => h('button', { type: 'button', role: 'tab', 'aria-controls': 'panel', 'aria-selected': String(key === name), tabindex: key === name ? '0' : '-1', onclick: () => open(key, true),
      onkeydown: e => { const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (step) { const keys = Object.keys(names); open(keys[(keys.indexOf(key) + step + keys.length) % keys.length], true); } } }, label)));
    panel.replaceChildren(...panels[name]()); panel.scrollTop = 0; light(last || start);
    if (focus) tabs.querySelector('[aria-selected=true]').focus();
  }
  open(points.length ? 'notes' : p || !data.article ? 'next' : 'article');
}

// ---- Переходы ----
function route() {
  if (!library) return;
  ++routeTicket; stopPlayer();
  const target = parseRoute(location.hash);
  drawRail({ playlist: 'playlists', playlists: 'playlists', mine: 'mine' }[target.view] || 'video');
  document.body.classList.toggle('watching', target.view === 'watch');
  ({ home, playlists, mine, playlist: () => playlist(target.id), watch: () => void watch(target) })[target.view]();
  const y = forward ? 0 : scroll.get(location.hash) || 0; forward = false;
  scrollTo(0, y);
}
history.scrollRestoration = 'manual';
addEventListener('scroll', () => scroll.set(currentHash, scrollY), { passive: true });
document.addEventListener('click', event => { const a = event.target.closest('a[href^="#"]'); if (a && !event.metaKey && !event.ctrlKey) { forward = true; if (a.getAttribute('href') === (location.hash || '#')) { forward = false; event.preventDefault(); } } });
addEventListener('hashchange', () => { currentHash = location.hash; route(); });
// Returning to a page the browser kept alive must not show content the session no longer covers.
addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
document.addEventListener('visibilitychange', async () => {
  if (document.hidden || !library || !session.cabinet) return;
  try { await session.check(); } catch (error) { if (error.status === 401 || error.status === 403) failed(error); }
});
boot();

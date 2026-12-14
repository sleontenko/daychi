export const LEVELS = [['', 'Все'], ['beginner', 'Новички'], ['advanced', 'Продвинутые'], ['teachers', 'Для преподавателей']];
export const LEVEL_NAME = { beginner: 'Новички', advanced: 'Продвинутые', teachers: 'Для преподавателей', all: 'Для всех' };
export const DURATIONS = [['', 'Любая длительность'], ['short', 'До 30 мин'], ['medium', '30–60 мин'], ['long', 'Больше часа']];
export const MEDIA = [['', 'Видео и аудио'], ['video', 'Только видео'], ['audio', 'Только аудио']];

export function clock(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s % 60).padStart(2, '0');
}
export function plural(n, one, few, many) {
  const t = n % 100, u = n % 10;
  return n + ' ' + (t > 10 && t < 15 ? many : u === 1 ? one : u > 1 && u < 5 ? few : many);
}
// Material for everyone belongs to every stage.
export const atLevel = (value, level) => !level || value === level || value === 'all';
const band = seconds => !seconds ? null : seconds < 1800 ? 'short' : seconds <= 3600 ? 'medium' : 'long';

export function filterItems(items, filters, searchIds = null) {
  const order = searchIds && new Map(searchIds.map((id, i) => [id, i]));
  const found = items.filter(i => atLevel(i.level, filters.level) &&
    (!filters.category || i.category === filters.category) && (!filters.kind || i.kind === filters.kind) &&
    (!filters.media || (i.media === 'audio') === (filters.media === 'audio')) &&
    (!filters.duration || band(i.duration) === filters.duration) && (!order || order.has(i.id)));
  return order ? found.sort((a, b) => order.get(a.id) - order.get(b.id)) : found;
}

// Device-local state: positions and lists hold material ids only, never content.
export function createShelf(storage, now = () => Date.now()) {
  const KEY = 'daychi.video.v1';
  let state = { progress: {}, favorite: [], later: [] };
  try {
    const saved = JSON.parse(storage.getItem(KEY) || '{}');
    if (saved.progress && typeof saved.progress === 'object' && !Array.isArray(saved.progress)) state.progress = saved.progress;
    for (const key of ['favorite', 'later']) if (Array.isArray(saved[key])) state[key] = saved[key].filter(v => typeof v === 'string');
  } catch { /* start clean */ }
  const save = () => { try { storage.setItem(KEY, JSON.stringify(state)); } catch { /* private mode */ } };
  const done = p => p.duration > 0 && p.seconds >= p.duration * 0.95;
  return {
    progress: id => state.progress[id] || null,
    done: id => Boolean(state.progress[id] && done(state.progress[id])),
    record(id, seconds, duration, part = 0) {
      if (!(seconds >= 0)) return;
      state.progress[id] = { seconds: Math.floor(seconds), duration: Math.floor(duration || 0), part, at: now() };
      const rows = Object.entries(state.progress);
      if (rows.length > 500) state.progress = Object.fromEntries(rows.sort((a, b) => b[1].at - a[1].at).slice(0, 500));
      save();
    },
    // Resume only a started, unfinished recording.
    resume(id) { const p = state.progress[id]; return p && p.seconds >= 15 && !done(p) ? p : null; },
    unfinished() {
      return Object.entries(state.progress).filter(([, p]) => p.seconds >= 15 && !done(p)).sort((a, b) => b[1].at - a[1].at).map(([id]) => id);
    },
    history: () => Object.entries(state.progress).sort((a, b) => b[1].at - a[1].at).map(([id]) => id),
    has: (list, id) => state[list].includes(id),
    toggle(list, id) {
      state[list] = state[list].includes(id) ? state[list].filter(v => v !== id) : [id, ...state[list]];
      save(); return state[list].includes(id);
    },
    list: name => [...state[name]],
  };
}

export function neighbours(ids, current) {
  const i = ids.indexOf(current);
  return { index: i, next: i >= 0 ? ids[i + 1] || null : null };
}
export function parseRoute(hash) {
  const p = new URLSearchParams(hash.replace(/^#/, '')), id = v => /^[\w:-]{1,160}$/.test(v || '') ? v : null;
  if (id(p.get('watch'))) return { view: 'watch', id: p.get('watch'), list: id(p.get('list')), at: /^\d{1,6}$/.test(p.get('t') || '') ? Number(p.get('t')) : null };
  if (id(p.get('playlist'))) return { view: 'playlist', id: p.get('playlist') };
  return { view: ['playlists', 'mine'].includes(p.get('view')) ? p.get('view') : 'home' };
}

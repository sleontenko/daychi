// One small interface over YouTube's documented iframe messages and a native media element.
// No third-party script runs in this page: the player stays inside its own frame.
const YT = 'https://www.youtube-nocookie.com';

export function youtubePlayer(box, id, { start = 0, title, onTime, onEnded, onError }) {
  const frame = document.createElement('iframe');
  frame.src = `${YT}/embed/${encodeURIComponent(id)}?` + new URLSearchParams({ enablejsapi: 1, playsinline: 1, rel: 0,
    hl: 'ru', start: Math.floor(start), origin: location.origin });
  frame.title = title; frame.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
  frame.allowFullscreen = true; frame.referrerPolicy = 'strict-origin-when-cross-origin';
  let heard = false, time = start, duration = 0, pending = null;
  const send = message => frame.contentWindow?.postMessage(JSON.stringify({ id: 1, channel: 'widget', ...message }), YT);
  const command = (func, args = []) => send({ event: 'command', func, args });
  const receive = event => {
    if (event.source !== frame.contentWindow || event.origin !== YT) return;
    let data; try { data = JSON.parse(event.data); } catch { return; }
    if (!heard) {
      heard = true; command('addEventListener', ['onStateChange']); command('addEventListener', ['onError']);
      if (pending !== null) { command('seekTo', [pending, true]); command('playVideo'); pending = null; }
    }
    if (data.event === 'onError') return onError(Number(data.info));
    const info = data.info;
    if (info && typeof info === 'object') {
      if (Number.isFinite(info.duration) && info.duration > 0) duration = info.duration;
      if (Number.isFinite(info.currentTime)) { time = info.currentTime; onTime(time, duration); }
    }
    if (data.event === 'onStateChange' && data.info === 0) onEnded();
  };
  addEventListener('message', receive);
  const greet = setInterval(() => heard ? clearInterval(greet) : send({ event: 'listening' }), 300);
  box.replaceChildren(frame);
  return {
    seek(seconds) { if (heard) { command('seekTo', [seconds, true]); command('playVideo'); } else pending = seconds; },
    time: () => time,
    destroy() { clearInterval(greet); removeEventListener('message', receive); frame.remove(); },
  };
}

export function mediaPlayer(box, source, { start = 0, title, refresh, onTime, onEnded, onError }) {
  const media = document.createElement(source.type === 'audio' ? 'audio' : 'video');
  media.controls = true; media.preload = 'metadata'; media.playsInline = true; media.setAttribute('aria-label', title);
  let target = start, retried = false, alive = true;
  const position = () => { if (target) { media.currentTime = target; target = 0; } };
  media.addEventListener('loadedmetadata', position);
  media.addEventListener('timeupdate', () => { if (!target) onTime(media.currentTime, media.duration || 0); });
  media.addEventListener('playing', () => { retried = false; });
  media.addEventListener('ended', onEnded);
  media.addEventListener('error', async () => {
    // Access tickets expire; ask once for a fresh one and continue from the same place.
    if (!alive) return;
    if (retried) return onError();
    retried = true;
    const at = media.currentTime || target, playing = !media.paused;
    try { const url = await refresh(); if (!alive) return; target = at; media.src = url; if (playing) media.play().catch(() => {}); }
    catch { if (alive) onError(); }
  });
  media.src = source.url;
  box.replaceChildren(media);
  return {
    seek(seconds) {
      if (media.readyState) media.currentTime = seconds; else target = seconds;
      media.play().catch(() => {});
    },
    time: () => media.currentTime || target,
    destroy() { alive = false; media.pause(); media.removeAttribute('src'); media.load(); media.remove(); },
  };
}

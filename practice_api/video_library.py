"""Video library over the existing catalog: protected lists, player data and Drive media.

Levels, series and playlists come from a private file (VIDEO_LIBRARY, contract
docs/contracts/video-library-v1.md). Without it the catalog still plays.
"""
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import threading
import time
from urllib.parse import urlsplit

import anyio
from fastapi import Depends, HTTPException, Query, Request
from fastapi.responses import FileResponse, StreamingResponse
import httpx2 as httpx
from pydantic import BaseModel, Field

from .wiki_archive_sources import drive_resource
from .wiki_content import youtube_id

LEVEL = r'^(beginner|advanced|teachers|all)$'
TICKET_SECONDS = 3 * 3600
MAX_STREAMS = 24
MEDIA_TYPES = {'audio/mp4', 'audio/x-m4a', 'audio/mpeg', 'audio/mp3', 'audio/aac', 'audio/wav',
               'audio/x-wav', 'audio/ogg', 'video/mp4', 'video/quicktime', 'application/octet-stream'}
DRIVE_HOST = 'drive.usercontent.google.com'
ASSETS = {'app.js': 'text/javascript', 'model.js': 'text/javascript', 'player.js': 'text/javascript',
          'session.js': 'text/javascript', 'app.css': 'text/css', 'icon.png': 'image/png',
          'manifest.webmanifest': 'application/manifest+json'}
PAGE_HEADERS = {
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; "
        "media-src 'self'; img-src 'self' https://i.ytimg.com; manifest-src 'self'; "
        "frame-src https://www.youtube-nocookie.com; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    # YouTube refuses embeds without a referrer (error 153); only the origin is sent.
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow',
    'Cache-Control': 'no-cache',
}


class Entry(BaseModel):
    media: str = Field(pattern=r'^(youtube|audio|video|unavailable)$')
    level: str | None = Field(default=None, pattern=LEVEL)
    kind: str = Field(default='', max_length=40)
    duration_seconds: int | None = Field(default=None, gt=0, le=100000)


class Playlist(BaseModel):
    id: str = Field(pattern=r'^[a-z0-9-]{1,60}$')
    title: str = Field(min_length=1, max_length=200)
    description: str = Field(default='', max_length=500)
    level: str | None = Field(default=None, pattern=LEVEL)
    items: list[str] = Field(min_length=1, max_length=1000)


class Library(BaseModel):
    format: str = Field(pattern=r'^daychi-video-library/1$')
    items: dict[str, Entry]
    playlists: list[Playlist]


class LibraryFile:
    """Reload on change; keep the last valid version if an update is malformed."""
    def __init__(self, path):
        self.path, self.stamp, self.value = Path(path), None, None
        self.lock = threading.Lock()

    def get(self):
        with self.lock:
            try:
                stamp = self.path.stat().st_mtime_ns
                if stamp != self.stamp:
                    self.value = Library.model_validate_json(self.path.read_bytes())
                    self.stamp = stamp
            except (OSError, ValueError):
                pass
            return self.value or Library(format='daychi-video-library/1', items={}, playlists=[])


class RelayResponse(StreamingResponse):
    """Release the upstream even when the listener leaves before the first byte."""
    def __init__(self, *args, close, **kwargs):
        super().__init__(*args, **kwargs)
        self.close = close

    async def __call__(self, scope, receive, send):
        try:
            await super().__call__(scope, receive, send)
        finally:
            with anyio.CancelScope(shield=True):
                await self.close()


def video_id(url):
    """Also accept finished live streams and shorts, which the notes importer does not use."""
    parts = urlsplit(url)
    match = re.fullmatch(r'/(?:live|shorts)/([A-Za-z0-9_-]{11})/?', parts.path)
    if match and (parts.hostname or '').lower() in ('youtube.com', 'www.youtube.com', 'm.youtube.com'):
        return match[1]
    return youtube_id(url)


def playable(row, library):
    """Ordered sources a browser can play. Zoom, Facebook and documents stay out."""
    result, seen = [], set()
    for link in row['links']:
        video = video_id(link['url'])
        key = 'yt:' + video if video else drive_resource(link['url'])
        if not key or key in seen:
            continue
        seen.add(key)
        entry = library.items.get(key)
        if entry and entry.media == 'unavailable':
            continue
        if not video and not entry and link['type'] != 'drive_recording':
            continue  # An unprobed Drive link may be a document or a folder.
        result.append({'key': key, 'type': 'youtube' if video else entry.media if entry else 'audio', 'entry': entry})
    return result


def mount_video_library(app, load, authorize, *, path=None, transport=None):
    library_file = LibraryFile(path or os.getenv('VIDEO_LIBRARY', 'data/video-library/video-library.json'))
    content, articles, semantic = app.state.wiki_content, app.state.wiki_articles, app.state.wiki_semantics
    folder = Path(__file__).with_name('video_web')
    signing_key = secrets.token_bytes(32)
    streams = threading.BoundedSemaphore(MAX_STREAMS)

    def sign(material_id, number, expires):
        return hmac.new(signing_key, f'{material_id}:{number}:{expires}'.encode(), hashlib.sha256).hexdigest()

    def find(material_id):
        row = next((r for r in load() if r['id'] == material_id), None)
        sources = playable(row, library_file.get()) if row else []
        if not sources:
            raise HTTPException(404, 'Запись не найдена')
        return row, sources

    @app.get('/wiki/video', include_in_schema=False)
    def page():
        return FileResponse(folder / 'index.html', headers=PAGE_HEADERS)

    @app.get('/video-assets/{name}', include_in_schema=False)
    def asset(name: str):
        if name not in ASSETS:
            raise HTTPException(404)
        return FileResponse(folder / name, media_type=ASSETS[name], headers=PAGE_HEADERS)

    @app.get('/api/wiki/video/library', dependencies=[Depends(authorize)])
    def library():
        private, rows = library_file.get(), load()
        noted = content.update_times(rows)
        written = articles.projection(rows)['updates'] if articles.enabled else {}
        items, by_key = [], {}
        for row in rows:
            sources = playable(row, private)
            if not sources:
                continue
            first = sources[0]
            entry = first['entry']
            for source in sources:
                by_key.setdefault(source['key'], row['id'])
            items.append({'id': row['id'], 'title': row['title'], 'date': row['date'], 'timestamp': row['timestamp'],
                          'category': row['category'], 'category_name': row['category_name'], 'subtopic': row['subtopic'],
                          'media': first['type'], 'youtube': first['key'][3:] if first['type'] == 'youtube' else None,
                          'level': entry.level if entry else None, 'kind': entry.kind if entry else '',
                          'duration': entry.duration_seconds if entry else None,
                          'has_notes': row['id'] in noted, 'has_article': row['id'] in written})
        items.sort(key=lambda item: (-item['timestamp'], item['id']))
        playlists = []
        for playlist in private.playlists:
            members = list(dict.fromkeys(by_key[key] for key in playlist.items if key in by_key))
            if members:
                playlists.append(playlist.model_dump(exclude={'items'}) | {'items': members})
        return {'items': items, 'playlists': playlists}

    @app.get('/api/wiki/video/search', dependencies=[Depends(authorize)])
    def search(q: str = Query(min_length=1, max_length=200)):
        """Find in titles, summaries and concept names; return ids, best first."""
        from .wiki_app import fold
        tokens = fold(q).split()
        private, rows, concepts = library_file.get(), load(), {}
        if semantic.enabled:
            for page in semantic.active_pages(rows):
                for link in page['links']:
                    concepts.setdefault(link['material_id'], []).extend([page['title'], *page['aliases']])
        if articles.enabled:
            projection = articles.projection(rows)
            names = {n['id']: [n['label'], *n['aliases']] for n in projection['nodes']}
            for edge in projection['edges']:
                concepts.setdefault(edge['s'], []).extend(names.get(edge['t'], []))
        found = []
        for row in rows:
            if not playable(row, private):
                continue
            title = fold(row['title'])
            note = content.get(row['id'], row['links']) or {}
            text = fold(' '.join([row['title'], row['category_name'], row['subtopic'], note.get('summary', ''),
                                  *(p['text'] for p in note.get('points', [])), *concepts.get(row['id'], [])]))
            if tokens and all(t in text for t in tokens):
                found.append((-sum(t in title for t in tokens), -row['timestamp'], row['id']))
        return {'ids': [identity for _, _, identity in sorted(found)]}

    @app.get('/api/wiki/video/items/{material_id}', dependencies=[Depends(authorize)])
    def item(material_id: str):
        row, sources = find(material_id)
        expires = int(time.time()) + TICKET_SECONDS
        result = []
        for number, source in enumerate(sources):
            if source['type'] == 'youtube':
                result.append({'type': 'youtube', 'id': source['key'][3:], 'resource': source['key'][3:]})
            else:
                # Media elements cannot send a bearer; the ticket opens this one file only.
                result.append({'type': source['type'], 'resource': source['key'], 'url': f'/api/wiki/video/items/{material_id}/media/{number}'
                               f'?expires={expires}&ticket={sign(material_id, number, expires)}'})
        article = articles.article(material_id, load()) if articles.enabled else None
        terms = {}
        for link in semantic.material_links(material_id, load()) if semantic.enabled else []:
            terms[link['id']] = {'id': link['id'], 'title': link['title'], 'note': link['rationale'],
                                 'seconds': min((p['start_seconds'] for p in link['points']), default=None)}
        for link in (article or {}).get('links', []):
            if link['material_id'] == material_id:
                terms.setdefault(link['concept_id'], {'id': link['concept_id'], 'title': link['concept_title'],
                                                      'note': '', 'seconds': None})
        return {'id': material_id, 'title': row['title'], 'sources': result,
                'notes': content.get(material_id, row['links']), 'article': article, 'terms': list(terms.values())}

    @app.get('/api/wiki/video/items/{material_id}/media/{number}')
    async def media(material_id: str, number: int, request: Request,
                    expires: int = Query(ge=0), ticket: str = Query(pattern=r'^[0-9a-f]{64}$')):
        if expires < time.time() or not hmac.compare_digest(sign(material_id, number, expires), ticket):
            raise HTTPException(403, 'Ссылка на запись устарела')
        _, sources = find(material_id)
        if not 0 <= number < len(sources) or sources[number]['type'] == 'youtube':
            raise HTTPException(404, 'Запись не найдена')
        wanted = request.headers.get('range', 'bytes=0-')
        if not re.fullmatch(r'bytes=(\d{1,15}-\d{0,15}|-\d{1,15})', wanted):
            raise HTTPException(416, 'Некорректный диапазон')
        if not streams.acquire(blocking=False):
            raise HTTPException(503, 'Слишком много одновременных записей. Повторите позже')
        client = httpx.AsyncClient(transport=transport, trust_env=False, follow_redirects=False,
                                   timeout=httpx.Timeout(30, connect=10))
        upstream, handed_over = None, False

        async def close():
            try:
                if upstream is not None:
                    await upstream.aclose()
                await client.aclose()
            finally:
                streams.release()
        try:
            upstream = await client.send(client.build_request('GET', f'https://{DRIVE_HOST}/download', params={
                'id': sources[number]['key'][6:], 'export': 'download', 'confirm': 't'},
                headers={'Range': wanted, 'Accept-Encoding': 'identity'}), stream=True)
            kind = upstream.headers.get('content-type', '').split(';')[0].strip().lower()
            if upstream.status_code == 416:
                raise HTTPException(416, 'Некорректный диапазон')
            if upstream.status_code not in (200, 206) or kind not in MEDIA_TYPES:
                raise HTTPException(502, 'Запись сейчас недоступна на Google Drive')
            headers = {name: upstream.headers[name] for name in ('content-length', 'content-range')
                       if name in upstream.headers}
            if kind == 'application/octet-stream':
                kind = 'audio/mp4' if sources[number]['type'] == 'audio' else 'video/mp4'

            response = RelayResponse(upstream.aiter_raw(), upstream.status_code, headers={
                **headers, 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff',
                'Content-Disposition': 'inline'}, media_type=kind, close=close)
            handed_over = True
            return response
        except httpx.HTTPError:
            raise HTTPException(502, 'Запись сейчас недоступна на Google Drive') from None
        finally:
            if not handed_over:
                await close()

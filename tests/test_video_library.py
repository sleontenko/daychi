import json
import time

import httpx2 as httpx
import pytest
from fastapi.testclient import TestClient

from practice_api import video_library, wiki_app
from practice_api.web_wiki_session import SessionResult
from practice_api.wiki_app import WikiSettings, create_wiki_app
from practice_api.wiki_content import Batch
from tests.test_web_wiki_session import fixture
from tests.test_wiki_content import payload

AUDIO, GONE, DOC = 'syntheticAudio1', 'syntheticGone01', 'syntheticDocum1'
DATA = bytes(range(200))


def record(n, title, *links):
    return {'id': f'nikita:base:{n}', 'title': title, 'source_date_label': f'{n} сен 2026', 'source_timestamp_ms': n,
            'category_id': 'fan', 'category_name': 'Веер', 'subtopic': '', 'subtopic_key': '', 'source_text': title,
            'links': [{'url': u, 'type': t, 'label': 'Запись'} for u, t in links]}


def drive(identity):
    return f'https://drive.google.com/file/d/{identity}/view'


class Chunks(httpx.AsyncByteStream):
    def __init__(self, body):
        self.body = body

    async def __aiter__(self):
        for start in range(0, len(self.body), 64):
            yield self.body[start:start + 64]


def google(request):
    assert request.url.host == 'drive.usercontent.google.com'
    assert 'authorization' not in request.headers and 'cookie' not in request.headers
    if request.url.params['id'] != AUDIO:
        return httpx.Response(200, headers={'Content-Type': 'text/html'}, text='Sign in')
    first, _, last = request.headers['range'][6:].partition('-')
    if int(first) >= len(DATA):
        return httpx.Response(416)
    body = DATA[int(first):int(last) + 1 if last else None]
    return httpx.Response(206, stream=Chunks(body), headers={'Content-Type': 'audio/mp4', 'Set-Cookie': 'google=1',
        'Content-Range': f'bytes {first}-{int(first) + len(body) - 1}/{len(DATA)}'})


@pytest.fixture
def site(tmp_path, monkeypatch):
    index, private = tmp_path / 'index.json', tmp_path / 'library.json'
    index.write_text(json.dumps([
        record(1, 'Урок', ('https://youtu.be/abcdefghijk', 'video'), ('https://zoom.example/secret', 'zoom')),
        record(2, 'Аудиоурок', (drive(AUDIO), 'drive_recording')),
        record(3, 'Закрытый файл', (drive(GONE), 'drive_recording')),
        record(4, 'Только документ', (drive(DOC), 'document')),
        record(5, 'Только Zoom', ('https://zoom.example/secret', 'zoom'))]))
    private.write_text(json.dumps({'format': 'daychi-video-library/1', 'items': {
        'yt:abcdefghijk': {'media': 'youtube', 'level': 'beginner', 'kind': 'Урок', 'duration_seconds': 1200},
        'drive:' + AUDIO: {'media': 'audio', 'level': 'teachers'}, 'drive:' + GONE: {'media': 'unavailable'}},
        'playlists': [{'id': 'first', 'title': 'Первые шаги', 'level': 'beginner',
                       'items': ['drive:' + GONE, 'yt:abcdefghijk', 'yt:not_in_base']},
                      {'id': 'empty', 'title': 'Пустой', 'items': ['drive:' + GONE]}]}))
    mount = video_library.mount_video_library
    monkeypatch.setattr(wiki_app, 'mount_video_library', lambda app, load, authorize:
                        mount(app, load, authorize, path=private, transport=httpx.MockTransport(google)))
    app = create_wiki_app(WikiSettings(index, tmp_path / 'wiki.sqlite3', 'student', 'pw'))
    app.state.wiki_content.import_batch(Batch(batch_id='one', records=[payload()]), app.state.wiki_catalog())
    client = TestClient(app)
    token = client.post('/api/wiki/login', json={'username': 'student', 'password': 'pw'}).json()['token']
    return client, {'Authorization': 'Bearer ' + token}, private


def by_title(client, auth):
    return {i['title']: i for i in client.get('/api/wiki/video/library', headers=auth).json()['items']}


def media_url(client, auth):
    identity = by_title(client, auth)['Аудиоурок']['id']
    return client.get('/api/wiki/video/items/' + identity, headers=auth).json()['sources'][0]['url']


def test_every_content_route_requires_access(site):
    client, auth, _ = site
    identity = by_title(client, auth)['Урок']['id']
    for path in ('library', 'search?q=урок', 'items/' + identity):
        assert client.get('/api/wiki/video/' + path).status_code == 401


def test_library_lists_only_playable_records_and_existing_playlist_items(site):
    client, auth, _ = site
    response = client.get('/api/wiki/video/library', headers=auth)
    items = {i['title']: i for i in response.json()['items']}
    assert list(items) == ['Аудиоурок', 'Урок']
    assert items['Урок'] | {'id': ''} == {'id': '', 'title': 'Урок', 'date': '1 сен 2026', 'timestamp': 1,
        'category': 'fan', 'category_name': 'Веер', 'subtopic': '', 'media': 'youtube', 'youtube': 'abcdefghijk',
        'level': 'beginner', 'kind': 'Урок', 'duration': 1200, 'has_notes': True, 'has_article': False}
    assert items['Аудиоурок']['media'] == 'audio' and items['Аудиоурок']['youtube'] is None
    assert [(p['id'], p['items']) for p in response.json()['playlists']] == [('first', [items['Урок']['id']])]
    assert 'zoom.example' not in response.text and AUDIO not in response.text


def test_live_and_shorts_links_are_videos_only_on_youtube():
    assert video_library.video_id('https://www.youtube.com/live/abcdefghijk?si=x') == 'abcdefghijk'
    assert video_library.video_id('https://youtube.com/shorts/abcdefghijk') == 'abcdefghijk'
    assert video_library.video_id('https://youtu.be/abcdefghijk') == 'abcdefghijk'
    assert video_library.video_id('https://evil.test/live/abcdefghijk') is None
    assert video_library.video_id('https://www.youtube.com/playlist?list=abcdefghijk') is None


def test_missing_or_broken_private_file_keeps_the_library_working(site):
    client, auth, private = site
    assert len(by_title(client, auth)) == 2
    private.write_text('{broken')
    assert len(client.get('/api/wiki/video/library', headers=auth).json()['items']) == 2
    assert video_library.LibraryFile(private.with_name('absent.json')).get().playlists == []


def test_search_reads_titles_and_notes(site):
    client, auth, _ = site
    items = by_title(client, auth)
    find = lambda q: client.get('/api/wiki/video/search', params={'q': q}, headers=auth).json()['ids']
    assert find('аудиоурок') == [items['Аудиоурок']['id']]
    assert find('фраза РАСШИФРОВКИ') == [items['Урок']['id']]
    assert find('закрытый') == [] and find('нетакогослова') == []


def test_item_carries_notes_and_unknown_or_unplayable_is_missing(site):
    client, auth, _ = site
    value = client.get('/api/wiki/video/items/' + by_title(client, auth)['Урок']['id'], headers=auth).json()
    assert value['sources'] == [{'type': 'youtube', 'id': 'abcdefghijk', 'resource': 'abcdefghijk'}]
    assert value['notes']['points'][0]['start_seconds'] == 10 and value['notes']['status'] == 'source_checked_draft'
    assert client.get('/api/wiki/video/items/unknown', headers=auth).status_code == 404


def test_drive_audio_is_relayed_by_ranges_without_the_bearer(site):
    client, auth, _ = site
    url = media_url(client, auth)
    assert AUDIO not in url
    part = client.get(url, headers={'Range': 'bytes=50-99'})
    assert part.status_code == 206 and part.content == DATA[50:100]
    assert part.headers['content-range'] == 'bytes 50-99/200' and part.headers['content-type'] == 'audio/mp4'
    assert part.headers['cache-control'] == 'no-store' and 'set-cookie' not in part.headers
    assert client.get(url).content == DATA
    assert client.get(url, headers={'Range': 'bytes=500-'}).status_code == 416
    assert client.get(url, headers={'Range': 'bytes=0-1,5-6'}).status_code == 416


def test_ticket_opens_one_file_until_it_expires(site, monkeypatch):
    client, auth, _ = site
    url = media_url(client, auth)
    assert client.get(url[:-1] + ('0' if url[-1] != '0' else '1')).status_code == 403
    assert client.get(url.replace('/media/0', '/media/1')).status_code == 403
    assert client.get(url.split('?')[0]).status_code == 422
    later = time.time() + video_library.TICKET_SECONDS + 5
    monkeypatch.setattr(video_library.time, 'time', lambda: later)
    assert client.get(url).status_code == 403


def test_closed_drive_file_is_an_error_not_a_google_page_and_slots_are_released(site):
    client, auth, private = site
    library = json.loads(private.read_text())
    library['items']['drive:' + GONE] = {'media': 'audio'}
    private.write_text(json.dumps(library))
    identity = by_title(client, auth)['Закрытый файл']['id']
    url = client.get('/api/wiki/video/items/' + identity, headers=auth).json()['sources'][0]['url']
    for _ in range(video_library.MAX_STREAMS + 2):
        response = client.get(url)
        assert response.status_code == 502 and 'Sign in' not in response.text
    good = media_url(client, auth)
    for _ in range(video_library.MAX_STREAMS + 2):
        assert client.get(good).status_code == 206


def test_page_is_locked_down_and_every_listed_asset_exists(site):
    client, _, _ = site
    page = client.get('/wiki/video')
    policy = page.headers['content-security-policy']
    assert page.status_code == 200 and "script-src 'self'" in policy and 'unsafe' not in policy
    assert "frame-ancestors 'none'" in policy and page.headers['referrer-policy'] == 'strict-origin-when-cross-origin'
    assert '<body>' in page.text and 'style=' not in page.text
    for name, kind in video_library.ASSETS.items():
        asset = client.get('/video-assets/' + name)
        assert asset.status_code == 200 and asset.headers['content-type'].startswith(kind)
    assert client.get('/video-assets/index.html').status_code == 404


@pytest.mark.parametrize('profile', ['production', 'staging'])
def test_cabinet_session_guards_the_video_page(tmp_path, monkeypatch, profile):
    states = [204, 401, 403, 503]
    async def check(_):
        return SessionResult(states.pop(0))
    app, _, _ = fixture(tmp_path, monkeypatch, check, profile)
    from practice_api.web_wiki_session import PROFILES
    client = TestClient(app, base_url='https://' + PROFILES[profile].wiki_host)
    page = client.get('/wiki/video')
    assert f'data-cabinet-profile="{profile}"' in page.text and 'app.js' in page.text
    assert 'youtube-nocookie' in page.headers['content-security-policy']
    assert client.get('/video-assets/app.js').status_code == 200
    cookie = {'Cookie': PROFILES[profile].cookie_name + '=synthetic-browser-session'}
    for status in (200, 401, 403, 503):
        assert client.get('/api/wiki/video/library', headers=cookie).status_code == status

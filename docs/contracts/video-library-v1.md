# Video library · daychi-video-library/1

Private file read by `practice_api/video_library.py`. It adds levels, lesson kinds,
durations and playlists to the existing wiki catalog. It never creates records.

- Path: `VIDEO_LIBRARY`, default `data/video-library/video-library.json`. Keep it outside Git:
  it names members-only recordings.
- The server rereads it when it changes. A malformed update keeps the last valid version.
  A missing file leaves the catalog playable without levels and playlists.
- Keys are `yt:<video id>` or `drive:<file id>`, taken from the catalog's own links.
- `media`: `youtube`, `audio`, `video`, or `unavailable` (hidden from the library).
- `level`: `beginner`, `advanced`, `teachers`, `all`, or absent when undecided.
- Playlist items keep their order; unknown and unavailable keys are skipped, empty playlists are hidden.

Synthetic example:

```json
{
  "format": "daychi-video-library/1",
  "items": {
    "yt:abcdefghijk": {"media": "youtube", "level": "beginner", "kind": "Практика", "duration_seconds": 1200},
    "drive:syntheticAudio1": {"media": "audio", "level": "all"}
  },
  "playlists": [
    {"id": "first-steps", "title": "Первые шаги", "description": "По порядку.", "level": "beginner",
     "items": ["yt:abcdefghijk"]}
  ]
}
```

## Reader API

All under `/api/wiki/video/`, so the existing invitation bearer or the Cabinet
session boundary applies: `library`, `search?q=`, `items/{id}`, `items/{id}/media/{n}`.

Media elements cannot send a bearer. `items/{id}` therefore returns a signed media URL
for one source, valid for 3 hours. On an invitation session, a URL issued before access
was revoked works until it expires; on a Cabinet session every media request is checked too.
The server relays the Drive file by byte ranges (24 streams at once at most). It sends Google
no reader data and does not follow redirects. Server traffic equals the audio played.

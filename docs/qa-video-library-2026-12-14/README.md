# Video library candidate · 14 December 2026

Web page `/wiki/video` for phones, tablets and desktop browsers. Not approved as a design
reference and not deployed. All pictures here use invented lessons and a public Google demo video.

Reference: the owner's private [iPad mockup](https://claude.ai/artifact/325f5120-0ab3-4202-ad8d-9003c7fdc288).
It shows real lesson titles, so it is linked, not copied.

| View | Runtime | Difference from the mockup |
| --- | --- | --- |
| Home, 1194×834 | [home](home-ipad.jpg) | "Continue watching" appears after the first viewing; filters use system pickers |
| Recording | [watch](watch-ipad.jpg) | YouTube's own controls |
| Playlist | [playlist](playlist-ipad.jpg) | Not drawn in the mockup |
| Sign-in | [sign-in](sign-in-ipad.jpg) | Not drawn in the mockup |
| Phone, 390×844 | [home](home-phone.jpg), [watch](watch-phone.jpg), [nothing found](empty-search-phone.jpg) | Not drawn; one column and bottom navigation |

## Checked

- No horizontal overflow at 320, 390, 412, 834 and 1194 px.
- Search, filters, playlist order, resume, saved lists and Back with the filter kept.
- Drive audio and video: play and seek through the server relay.
- YouTube in Safari on macOS and on an iPad simulator (iOS 27): play, then jump to 10:00.
- A revoked invitation returns to sign-in; a Cabinet 401 and 403 show their own screens.

## Open

- In a fresh Chrome profile YouTube played from the start but returned no media after a long
  jump. A bare YouTube embed without this page's code did the same. Check on a real Android phone.
- Cabinet sign-in and return were not exercised against the live Cabinet.
- No physical iPhone, iPad or Android device was used.

# Sign-in wiring — hsk-auth.js

Built and tested end to end against the live site. **Not wired into `index.html` yet** — that file belongs to the app build agent.

Files in the repo root:

- `hsk-auth.js` — the module (Google + Facebook sign-in, session bridge, cross-device sync, Arabic card)
- `preview.html` — a test page for the module (`https://hsk-study.github.io/hsk/preview.html`). Delete it whenever; nothing else depends on it.

## Wiring (two steps)

1. In `index.html`, before the app script:

```html
<script src="./hsk-auth.js"></script>
<script src="./app-vNNN.js" defer></script>
```

2. Wherever the card should show — the settings page, and optionally above the email/password form on `/board`:

```html
<div data-hsk-auth-slot></div>
```

The module finds every `[data-hsk-auth-slot]` element and mounts the card itself. It also exposes `window.HSKAuth.mount(el)` if you prefer to call it.

## What it does

- **Google**: Firebase popup OAuth in the same project, then the Google access token is exchanged through `accounts:signInWithIdp` for a full Firebase session (idToken **and** refreshToken).
- **Session shape**: it writes `hsk-auth-v1` in exactly the object the bundle already reads (`idToken / uid / email / expires / refreshToken`), so the existing leaderboard write, `cs()` refresh and sign-out keep working untouched.
- **Sync**: `hsk-points-v1`, `hsk-srs-v2`, `hsk-session-v1`, `hsk-met-v1` ↔ `users/{uid}/data/state`. Every merge is additive (max totals, unioned logs/items/done-flags); nothing is ever replaced with an emptier copy. `hsk-progress-v1` stays with the bundle (`users/{uid}/data/progress`).
- **Guest mode**: nothing runs without a stored session. No account is required, ever.

## Notes for the app build agent

- When a merge pulls in data the device did not have, the module reloads the page once so the bundle's in-memory state picks it up. Guarded by `sessionStorage` (20 s), so it cannot loop.
- The settings copy «تقدّمك ونقاطك على الجهاز ده بس. مفيش حساب ومفيش سيرفر.» stops being true once this ships.
- Worth considering: call the bundle's progress pull (`id()`) on app start, not only on `/board`, so a new device gets words/days before the learner opens the leaderboard.
- **Facebook** is built but off: `FACEBOOK_APP_ID` at the top of `hsk-auth.js` is empty, so the button is not rendered. Filling it (plus the Facebook provider in the Firebase console) turns it on.

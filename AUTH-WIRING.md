# Sign-in wiring — hsk-auth.js

Built and tested end to end against the live site (Google sign-in with the owner's account, progress restored on a cleared device, merges verified both ways, read-failure guards exercised). **Not wired into `index.html`** — that file belongs to the app build agent.

`hsk-auth.js` in the repo root is the whole module. There is no preview page: the public test page was removed after the security review.

## Wiring (two steps)

1. In `index.html`, load the module before the app script:

```html
<script src="./hsk-auth.js"></script>
<script src="./app-vNNN.js" defer></script>
```

2. Wherever the card should show — the settings page, and optionally above the email/password form on `/board` — render a container and mount into it:

```html
<div id="hsk-auth-slot"></div>
<script>window.HSKAuth && window.HSKAuth.mount('#hsk-auth-slot');</script>
```

If the app renders that container later, call `window.HSKAuth.mount(element)` right after it renders. `mount()` returns a handle with `render()` and `destroy()`.

## What it does

- **Google**: Firebase popup OAuth in the same project, through the SDK with `browserSessionPersistence`.
- **Session**: it writes `hsk-auth-v1` in exactly the object the bundle already reads (`idToken / uid / email / expires / refreshToken`), so the existing leaderboard write, `cs()` refresh and sign-out keep working. **`refreshToken` is always an empty string** — this build never stores a long-lived token. The ID token is renewed by the SDK while the page is open; when the browser session ends the learner signs in again, and the card says so.
- **Sync**: `hsk-points-v1`, `hsk-srs-v2`, `hsk-session-v1`, `hsk-met-v1` to and from `users/{uid}/data/state`. Every merge is additive (max totals, unioned logs, items and done-flags); nothing is replaced with an emptier copy. `hsk-progress-v1` stays with the bundle (`users/{uid}/data/progress`).
- **Read failures never write**: if the Firestore read fails or returns a document this file cannot parse, the sync aborts and leaves the account alone. Only a confirmed empty account or a confirmed good read is ever written over.
- **Guest mode**: nothing runs without a stored session. No account is required, ever.

## Notes for the app build agent

- When a merge pulls in data the device did not have, the module reloads the page once so the bundle's in-memory state picks it up. Guarded by `sessionStorage` (20 s), so it cannot loop.
- The settings copy «تقدّمك ونقاطك على الجهاز ده بس. مفيش حساب ومفيش سيرفر.» stops being true once this ships.
- Worth considering: call the bundle's progress pull (`id()`) on app start, not only on `/board`, so a new device gets words and days before the learner opens the leaderboard. The same "failed read must not write" rule applies to the bundle's own push of `hsk-progress-v1`.
- **Facebook** is built but off: `FACEBOOK_APP_ID` at the top of `hsk-auth.js` is empty, so the button is not rendered. Filling it (plus the Facebook provider in the Firebase console) turns it on.

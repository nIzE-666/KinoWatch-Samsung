# KPuppy performance knowledge base

This is the shared source of truth for performance work in KPuppy. It is meant
for humans and multiple coding agents: read it before profiling or changing a
performance-sensitive path, and update it when a finding is confirmed, fixed,
rejected, or superseded.

Last updated: **2026-08-15**, release **v0.1.5**.

Samsung fork update: **2026-10-12**, KinoWatch **0.2.2**. The upstream webOS
measurements below remain reference history. This fork targets Tizen 5.5 /
Chromium 69 and keeps the catalogue caches and poster pipeline. AVPlay UI
updates at most once per displayed second; progress is submitted every 10
seconds and at lifecycle boundaries. Quality highlight applies only on OK.
Preparation has a progress-aware 45-second inactivity limit and a 120-second
hard cap. AVC HLS4 is selected first at the chosen quality after the real TV
stalled at 99% preparing the supplied HEVC HLS. Resume seeks wait for the first playback
clock because READY seek stalled on the physical TV. Connection recovery
refreshes only the current video's links and preserves position; automatic
attempts are capped at two. See [Tizen validation](TIZEN_VALIDATION.md) for
device evidence and unresolved playback interruptions. Final automated suite:
**683 passing tests**. No catalogue metadata or image stages were removed.
PLAYING seek also failed for the tested MP4, and the user reported an app exit.
MP4 uses the HTML media element when HLS4 is absent. Media-element MP4 decoding
also failed, so this client requests AVC instead of HEVC/HDR. The MP4 codec
was not independently established from the HLS manifest.
Codec settings are applied once per client migration, before obtaining links;
only media-link caches are invalidated on a service-device settings change.
The service returns AVC manifests, but progressive MP4 resume still fails in
the media element. HLS4 is now selected first through AVPlay to avoid that path.
The user confirmed picture, sound and resume at 138 seconds using AVC HLS4.
In that run preparation took ~12.2 seconds and the resume seek took ~4.8 seconds.
On 2026-10-12 the user also confirmed 4K playback on the UE43TU7090UXRU with
the installed production app. No 4K manifest, timing or resume measurement
was captured because temporary diagnostics were disabled.
The user subsequently confirmed 720p, 1080p, 4K, sound and audio-track
switching without problems on this model; no additional codec measurements
were captured.
Long playback and recovery from another connection interruption remain unverified.
Production bundle: **589.02 kB**, gzip **177.32 kB**; temporary PC diagnostics
are disabled in the final package.

Samsung fork optimization pass (**2026-11-25**, local PC verification before TV
re-test):
- AVPlay stability & responsiveness: `streamCandidates` now always prioritizes
  HLS (`hls4` -> primary HLS -> `hls2` -> `hls`) with HTTP MP4 strictly as the
  last fallback (fixing audio-switch `master-v1aN` regression); safe URL
  hostname parsing in `SamsungAVPlayer.load()` and `SamsungPlaybackScreen`;
  450 ms debounced buffered seek with immediate preview and flush-on-real-seek;
  automatic recovery resets after 5 stable playback ticks and covers
  `PLAYER_ERROR_INVALID_URI` and `PrepareTimeout` with `refresh: true`; removed
  per-second synchronous `localStorage` writes from `onTime`/`timeupdate`;
  single stable `keydown` listener; throttled `onBuffering` updates; episodes
  panel focuses the current `(season, episode)`; full `useI18n()` localization;
  visible playback-error toast in `App.handlePlay`.
- Catalogue, memory & bundle: removed unused `@sentry/browser` dependency and
  license artifacts; added raw-string parse caching for `getTokens()` and
  `getLocalSettings()` and capped `kpuppy_audio_*` preferences at 100 entries;
  added LRU eviction (`MAX_CACHE_ENTRIES = 250`) to `src/api/cache.ts`; moved
  `screenFocus` in `App` to `useRef` and kept `ScreenManager` mounted under
  `.player-preparing-overlay` with input blocked; added shared
  `IntersectionObserver` lazy loading (`rootMargin: '300px 400px'`) in
  `PosterImage`, prioritized the first 4 home shelves in `MainScreen`, reduced
  `VirtualGrid` `renderBuffer` for unfocused seasons in `SeasonsScreen`, and
  replaced focused card `drop-shadow` with `box-shadow`.
- Chromium 69 CSS & lint hygiene: replaced all `aspect-ratio` rules with
  `padding-top` percentage boxes and replaced all 14 `gap` declarations with
  margins (`0` `aspect-ratio:` and `0` `gap:` in production bundle); resolved
  all 5 ESLint errors and 11 Stylelint errors.
- Automated baseline (PC): **695 passing tests** across **56 test files**,
  `tsc --noEmit` 0 errors, `eslint` 0 errors, `stylelint` 0 errors (0
  `flexbox-gap` warnings), production bundle **588 666 bytes (588.67 kB)**,
  gzip **176.80 kB**. Real-TV profiling on UE43TU7090UXRU pending next device
  session.

Samsung fork optimization & resilience pass (**2026-11-26**, local PC verification
before TV re-test):
- Remote focus, auth resilience & catalog races: prevented series cards from
  entering hidden `qualitySelect` on Up and kept `Back`/`Left` active during
  `ItemScreen` loading/error without preview; added `playRequestIdRef` so `Back`
  cancels `playerPreparing` and discards late `handlePlay` results; preserved
  OAuth tokens on startup network/timeout/5xx errors with a retry/exit screen
  (clearing tokens only on explicit 400/401 `ApiError`); removed duplicate
  `registerDevice()` call in `useAuth`; added 60s clock-skew proactive refresh,
  `AbortController` timeout cancellation, single 401 refresh+retry, and
  `withInflight` deduplication across 7 additional Kinopub endpoints; added
  request-generation guards (`SearchScreen`, `CategoryScreen`, `BookmarksScreen`,
  `CollectionsScreen`, `HistoryScreen`), soft grid loading preserving filter bar
  and focus in `CategoryScreen`, fixed `BookmarksScreen` create-folder Enter
  input focus + localized `Cancel`, and added `Back -> menu` on
  `CategoryScreen`, `SettingsScreen`, and `UserScreen`.
- Navigation rendering, DOM & RAM (ARMv7 / Chrome 69): wrapped `MovieCard`,
  `MovieRow`, `EpisodeCard`, `EpisodeRow`, and `CollectionCard` in
  `preact/compat` `memo` with stable index/row callbacks across all home and
  catalog screens; limited `VirtualGrid` row-height measurement to
  `measuredRowHeight === 0` (removing forced layouts on focus/scroll ticks);
  used direct O(1) `container.children[focusedIndex]` lookup in
  `useScrollToFocused` for `:scope > *`; released the decoded banner
  `HTMLImageElement` after `drawBannerCover` and zeroed canvas backing store
  (`0x0`) on unmount while preserving all 4 webOS banner stages; switched
  `CollectionCard` collage tiles to `small`-first posters and `<PosterImage>`.
- AVPlay prefetch & lifecycle + UX: `ItemScreen` now prefetches `getMediaLinks`
  for the active continue episode instead of always S1E1; `SamsungPlayerScreen`
  prefetches `nextEpisodeMediaId` once within 90s of episode end and uses
  official `avplay.suspend()` / `restore()` on `visibilitychange` (with safe
  stream reinit on Play if `restore()` fails); `SeasonsScreen` auto-focuses the
  current continue episode; `EpisodeCard` is localized via `useI18n()` with an
  unwatched progress bar; added LRU-capped (100) per-series subtitle
  persistence/auto-apply, top-bar local clock + estimated finish time, and
  buffered seek delta badge.
- Automated baseline (PC): **721 passing tests** across **56 test files**,
  `tsc --noEmit` 0 errors, `eslint` 0 errors, `stylelint` 0 errors (0
  `flexbox-gap` warnings), production bundle **607 748 bytes (607.75 kB)**,
  gzip **183.03 kB** (`0` `aspect-ratio:`, `0` flexbox `gap:`). Real-TV
  profiling on UE43TU7090UXRU pending next device session.

## 1. Product and platform constraints

KPuppy targets LG webOS TVs and an old browser engine (`browserslist` is
Chrome 53). CPU, GPU, memory, image decoding, storage, and networking all share
limited TV resources. A desktop browser can hide problems that are obvious on
the TV.

The following are product requirements, not optimization opportunities:

- Movie and series cards should keep their available information. Do not make
  the UI faster by removing ratings, country, cast, description, or other data
  unless the user explicitly approves that trade-off.
- The large item poster may appear after a delay, but it must load reliably.
  Reliability is more important than making that poster appear a fraction of a
  second earlier.
- Keyboard/D-pad, Magic Remote pointer, and mouse wheel behavior must all
  remain usable.
- Avoid modern browser assumptions. In particular, native `loading="lazy"`
  and `ResizeObserver` are not reliable assumptions for Chrome 53.

## 2. Non-negotiable image-rendering invariant

Read [`.cursor/rules/webos-image-rendering.mdc`](../.cursor/rules/webos-image-rendering.mdc)
before editing item-card image code.

The large item banner is intentionally implemented as:

1. off-DOM preload with `useDecodedImage`;
2. retries and a safety timeout;
3. mount only after preload completes;
4. downscale/crop through `drawBannerCover` onto a screen-sized canvas.

Do not replace this pipeline with a full-resolution `<img>`. On affected webOS
devices, that can stall the compositor: the spinner appears frozen and the
poster only appears after a key press. Previously attempted opacity,
`translateZ`, `decode()`, repaint-timer, and early-mount workarounds were not
reliable.

Any future memory optimization of this pipeline must preserve all four stages
and be verified on a real TV with several large and bright posters.

## 3. Current performance baseline

These values are reference points, not permanent budgets. Update them after a
material performance change or dependency upgrade.

| Measurement | v0.0.93 baseline | How verified |
| --- | ---: | --- |
| Automated tests | 620 passing | `npm run test:run` |
| Production bundle | 634.43 kB | Vite build output |
| Production bundle, gzip | 190.39 kB | Vite build output |
| Continue Watching initial network fan-out | 2 list requests | movies + serials |
| Continue Watching metadata concurrency | maximum 3 | worker pool in `enrichMovieItemsMeta` |
| Player time UI updates | maximum 1 per displayed second | integer-second guard |
| Playback progress submission | wall-clock 10s while playing, plus pause/exit/hide; localStorage snapshot | existing player callback + interval; power-off keeps last local time |
| API cache default TTL | 5 minutes | `src/api/cache.ts` |

The full repository ESLint baseline previously contained five pre-existing
errors; as of **2026-11-25** both ESLint (`npm run lint`) and Stylelint
(`npm run lint:css`) report **0 errors** (and 0 `flexbox-gap` warnings). Do not
add new lint debt.

## 4. Implemented optimizations

### KinoWatch Tizen pass (2026-11-26)

| Area | Current design | Expected effect |
| --- | --- | --- |
| Card & shelf memoization | `MovieCard`, `MovieRow`, `EpisodeCard`, `EpisodeRow`, `CollectionCard` wrapped in `preact/compat` `memo` with stable index/row callbacks across `MainScreen` and catalog screens | D-pad step re-renders only the 2 cards whose focus changes; unfocused home shelves skip reconciliation |
| Layout & DOM lookups | `VirtualGrid` measures row height only when `measuredRowHeight === 0`; `useScrollToFocused` uses `container.children[focusedIndex]` for `:scope > *` | Removes per-key/per-scroll forced `getBoundingClientRect()` and `querySelectorAll(':scope > *')` walks |
| Banner & collage memory | `useDecodedImage.releaseImage()` drops source `HTMLImageElement` after `drawBannerCover` while keeping all 4 pipeline stages; canvas resets to `0x0` on unmount; `CollectionCard` uses `small`-first collage tiles via `PosterImage` | Reclaims decoded full-size poster memory on ARMv7 TVs and lazy-loads collection thumbnails cleanly |
| Network & token resilience | 60s clock-skew proactive refresh, `AbortController` timeout aborts, single 401 refresh+retry, `withInflight` on 7 additional endpoints, startup network retry screen without clearing tokens, active/next-episode `getMediaLinks` prefetch | Prevents dead TCP sockets, duplicate inflight API bursts, spurious logouts on TV boot without Wi-Fi, and shortens episode startup/auto-advance latency |
| AVPlay lifecycle | `SamsungAVPlayer.suspend()` / `restore()` wired to `visibilitychange` with safe stream reinit on failed restore | Releases hardware decoder cleanly when TV switches apps/Home and recovers gracefully on return |

### KinoWatch Tizen pass (2026-11-25)

| Area | Current design | Expected effect |
| --- | --- | --- |
| Samsung stream priority | `streamCandidates` always puts HLS (`hls4` -> primary HLS -> `hls2` -> `hls`) before HTTP MP4 even after `withHlsAudioIndex` rewrites `master-v1aN` | Avoids falling back to AVPlay MP4 seek hangs when switching audio tracks |
| Samsung seek & UI load | 450 ms debounced buffered seek with immediate preview, throttled `onBuffering` (>=5% and >=200 ms), single stable `keydown` listener, no per-second `localStorage` writes in `onTime`/`timeupdate` | Prevents dropped remote seek presses, reduces main-thread jank and synchronous storage I/O during playback |
| Recovery & errors | `recoveryAttempts` resets after 5 stable ticks; auto-recovery refreshes links on `PLAYER_ERROR_INVALID_URI` and `PrepareTimeout`; `App.handlePlay` displays a dismissible error toast instead of swallowing failures | Keeps long sessions resilient to CDN link expiry and surfaces startup errors clearly |
| Play preparation & App focus | `ScreenManager` stays mounted under `.player-preparing-overlay` (input blocked); `screenFocus` moved to `useRef` | Eliminates browse UI unmount/remount churn on Play and avoids full `App`/`SideMenu` re-renders on D-pad navigation |
| Poster & shelf loading | Shared `IntersectionObserver` (`300px 400px`) gates `PosterImage` `src` and stall timers; `MainScreen` loads the first 4 shelves before lower shelves; `SeasonsScreen` reduces `renderBuffer` for unfocused seasons | Eliminates initial Chromium 69 poster download/decode storm and reduces offscreen DOM/image pressure |
| Caches, storage & bundle | Unused `@sentry/browser` removed; `getTokens`/`getLocalSettings` reuse parsed values when raw storage is unchanged; `kpuppy_audio_*` pruned at 100 entries; API cache uses 250-entry LRU; card focus uses `box-shadow` instead of `drop-shadow` | Bounds memory/storage growth over long sessions and avoids GPU filter repaints |
| Chrome 69 CSS compatibility | Replaced all `aspect-ratio` and `gap` rules with `padding-top` boxes and margins (`0` occurrences in built bundle) | Ensures consistent card geometry and spacing on Tizen 5.5 / Chromium 69 |

### v0.0.93

| Area | Current design | Expected effect |
| --- | --- | --- |
| Episode thumbnails | A broken episode URL falls back to the series poster; silent stalls retain bounded retries; failure of both sources shows a local placeholder | Removes persistent broken-image tiles without weakening transient webOS load recovery |

### v0.0.92

| Area | Current design | Expected effect |
| --- | --- | --- |
| Wheel/D-pad hand-off | A directional key cancels any active wheel ease-out before focus scrolling runs | Prevents a stale wheel target from pulling the newly focused card outside the viewport |
| Wheel frame pacing | Scroll position follows elapsed frame time, with a temporary `scroll-position` hint and no focused-card drop-shadow while moving | Avoids the sub-pixel animation tail and reduces old-Chromium repaint work |

### v0.0.91

| Area | Current design | Expected effect |
| --- | --- | --- |
| Home / Continue Watching | Render the base movies + serials lists immediately; fill missing rating/year/quality in the background | The row is no longer blocked by one item-detail request per card |
| Metadata enrichment | `enrichMovieItemsMeta(items, concurrency)` uses a worker pool, currently capped at 3 for UI callers | Avoids request, JSON parsing, and garbage-collection bursts on Chrome 53 |
| New episodes / watching category | Base cards render before the same bounded enrichment | Faster first useful paint without losing metadata |
| Wheel scrolling | Wheel deltas accumulate into a `requestAnimationFrame` ease-out target | Removes the discrete, jerky feel of Magic Remote wheel ticks |
| Loading UI | Home-row spinner is horizontally centered | Correct feedback while a row is unavailable |
| Media links | `getMediaLinks` uses the shared five-minute cache and in-flight request deduplication | Avoids duplicate media-link work between the item card and Play |
| Watch-list state | Series membership reuses cached `getWatchingSerials()` | Removes the previous movies + serials double request on every series card |
| Playback progress cache | `markTime` patches cached item progress locally | Back navigation retains a warm item card and an up-to-date resume time |
| List invalidation | Watching/history lists are invalidated once when VOD playback closes | Avoids broad cache walks and cold refetches every progress tick |
| Player rendering | Current time state changes at most once per integer second; qualities are memoized | Reduces VNode reconciliation while video decoding is active |
| Controls rendering | Showing already-visible controls reuses the previous state object | Pointer movement still resets the hide timer without forcing a render |

Relevant code paths:

- `src/api/kinopub.ts`: watching, enrichment, media-links, mark-time cache patch
- `src/api/cache.ts`: TTL, in-flight deduplication, invalidation semantics
- `src/screens/MainScreen.tsx`: progressive Continue Watching rendering
- `src/screens/CategoryScreen.tsx`: progressive watching-category rendering
- `src/screens/NewEpisodesScreen.tsx`: progressive new-episode rendering
- `src/screens/PlayerScreen.tsx`: player UI update frequency
- `src/hooks/useWheelScroll.ts`: accumulated smooth wheel movement
- `src/app.tsx`: playback lifecycle and list invalidation

## 5. Open findings and priorities

These findings came from static review, not a device profiler trace. Reproduce
and re-read the current implementation before making changes. Priorities are
based on likely TV impact.

### P0 — highest expected impact

1. ~~**Play preparation unmounts the browse UI.**~~ *(Implemented 2026-11-25)*
   `ScreenManager` now stays mounted under `.player-preparing-overlay` while
   input is blocked (`!state.playerPreparing`). Verify on real TV for Play,
   failed Play, Back, trailers, and Live TV.

2. ~~**Card poster downloads are not truly lazy on Chrome 53/69.**~~ *(Implemented 2026-11-25)*
   `PosterImage` now gates `src` and the stall timer via a shared
   `IntersectionObserver` (`rootMargin: '300px 400px'`) with immediate fallback
   when unsupported, and `MainScreen` prioritizes the first 4 shelves.

3. **Quality navigation reloads the stream on every Up/Down step.**
   Already fixed in Samsung players (apply on OK); still open in legacy webOS
   `PlayerScreen` if needed.

4. ~~**Large season screens can mount too many episode images.**~~ *(Mitigated 2026-11-25)*
   `SeasonsScreen` now passes a smaller `renderBuffer` to `VirtualGrid` for
   unfocused seasons (`Math.max(episodesPerRow, 6)` vs `24` for focused).

### P1 — meaningful, measure before implementation

1. **Focus and search state are lifted into `App`.** *(Partially implemented 2026-11-25)*
   `screenFocus` is now stored in a `useRef` to avoid `App`/`SideMenu`
   re-renders on D-pad movement; search state remains lifted.
2. ~~**Search and category loading can replace the existing grid.**~~ *(Implemented 2026-11-26)*
   `CategoryScreen` now keeps the filter header and focus mounted during filter
   reloads while showing a grid spinner, and `SearchScreen`, `CategoryScreen`,
   `BookmarksScreen`, `CollectionsScreen`, and `HistoryScreen` use
   request-generation guards so stale responses cannot overwrite newer state.
3. **All home rows and cards stay mounted.** Measure DOM count, image requests,
   and focus-navigation cost before adding vertical/horizontal windowing.
4. ~~**Tokens are parsed from localStorage in API paths.**~~ *(Implemented 2026-11-25)*
   `getTokens()` and `getLocalSettings()` now cache parsed objects keyed by the
   raw storage string.
5. ~~**The API cache is unbounded and uses substring invalidation.**~~ *(Partially implemented 2026-11-25)*
   `src/api/cache.ts` now enforces a 250-entry LRU cap while preserving
   `withInflight` and `invalidateCache`.
6. **hls.js runs on the main thread with 40-second buffers.** Measure buffering,
   memory, and dropped frames on weak TVs before changing buffer sizes. Network
   stability may be more important than lower memory use.
7. ~~**The decoded source for the item banner may remain alive after canvas
   draw.**~~ *(Implemented 2026-11-26)*
   `ItemScreen` now calls `releaseImage()` right after `drawBannerCover` (keeping
   all 4 stages and `<canvas>` intact) and zeroes `canvas.width`/`height` on
   unmount. Verify on a real TV with several large posters.
8. **The `<video>` poster can use large artwork.** Confirm whether it causes the
   same compositor/memory class of problem before using a smaller thumbnail or
   omitting it.

### P2 — lower expected impact

1. ~~Focused movie cards use CSS `drop-shadow`~~ *(Implemented 2026-11-25)* —
   replaced with `box-shadow: 0 8px 16px rgba(0, 0, 0, 0.55)` and disabled
   during wheel scrolling.
2. ~~Per-title audio preferences (`kpuppy_audio_*`) are not pruned.~~ *(Implemented 2026-11-25)* —
   pruned to the 100 most recent entries via `kpuppy_audio_index`.

## 6. Measurement protocol

Do not claim a performance improvement from code inspection alone. For every
device measurement, record:

- app version and commit;
- TV model/year, webOS version, and connection type;
- content ID or screen used;
- cold start versus warm cache;
- what was measured and how many repetitions;
- before/after result and any behavioral trade-off.

Useful scenarios:

1. Cold-open Home and time until the first useful row and Continue Watching
   cards appear.
2. Count requests in the first 10 seconds, especially item details and posters.
3. Scroll Home vertically and a row horizontally using the Magic Remote wheel.
4. Open/close ten item cards and observe memory recovery and poster reliability.
5. Start playback, watch for at least two minutes, open/close controls, then
   return to the item card and Home.
6. Open a long series, change seasons, select episodes, and observe memory and
   input latency.
7. Open the quality panel and navigate across every option without unintended
   stream reloads.

When exact profiling is unavailable, use repeatable proxies: request counts,
DOM/image counts, state-update counts, time stamps around API stages, and
recorded video of input-to-paint latency. Clearly label such results as proxies.

## 7. Multi-agent coordination

Performance work commonly overlaps a few high-conflict files:
`src/app.tsx`, `src/api/kinopub.ts`, `src/api/cache.ts`,
`src/screens/PlayerScreen.tsx`, and `src/screens/ItemScreen.tsx`.

Before parallel work:

1. Give each agent one bounded subsystem and an explicit file set.
2. Assign only one owner to each high-conflict file.
3. State whether the task is diagnosis-only or includes implementation.
4. Require each agent to report evidence, behavioral risks, tests, and touched
   files—not only a proposed patch.
5. Integrate and test related changes together; independently passing patches
   can still conflict through App state, caching, or focus behavior.

Use this hand-off template:

```md
### Performance hand-off
- Scope:
- Status: investigating | implementing | verified | blocked
- Files owned/touched:
- Baseline/reproduction:
- Change or finding:
- Evidence:
- Behavioral risks:
- Tests/device checks:
- Follow-up:
```

Do not use this document as a shared lock file during simultaneous edits.
Nominate one agent/integrator to update the status tables after collecting the
other agents' hand-offs.

## 8. Verification checklist

Minimum automated checks for performance changes:

```bash
npm run test:run
npx tsc --noEmit
npm run build
git diff --check
```

Run `npm run lint` and `npm run lint:css` as diagnostics. Compare failures with
the baseline above so existing debt is not confused with a regression.

Minimum behavior checks on a TV or the closest available webOS environment:

- Home opens and both wheel directions remain controllable.
- Continue Watching appears quickly and later gains all available metadata;
  no data disappears during enrichment.
- A large item poster eventually appears without requiring a key press.
- Item loading, Play, failed Play, Back, and repeated navigation do not strand a
  spinner or lose navigation state.
- Movies and series resume correctly after progress updates.
- Previous/next episode controls and end-of-episode auto-advance still work.
- Audio, subtitles, quality, pointer, D-pad, and colored keys remain functional.
- Home/history/watching are fresh after leaving playback.

## 9. Updating this document

For every completed performance change:

1. Move or annotate the corresponding open finding.
2. Add the final design to **Implemented optimizations**.
3. Update the baseline numbers if tests or bundle size changed materially.
4. Record real-device evidence when available.
5. Keep historical explanation concise; Git remains the detailed history.

Release mechanics are documented separately in [`docs/RELEASE.md`](RELEASE.md).

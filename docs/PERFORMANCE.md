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

Samsung fork Live TV (Tizen 5.5), P0/P1 resilience & upstream port pass
(**2026-12-06**, local PC verification before TV re-test):
- Live TV on Tizen 5.5 (`SamsungLivePlayerScreen`): real-TV diagnostics on
  UE43TU7090UXRU showed `webapis.avplay` rejects live HLS streams with
  `PLAYER_ERROR_NOT_SUPPORTED_FORMAT`, whereas bundled `hls.light.min.js`
  started 1080p59.94 live in ~3.35 s (830 decoded frames, 0 errors). Live TV
  now routes through a dedicated `SamsungLivePlayerScreen` starting on MSE
  (`createTizenLiveHls()`: originally `backBufferLength: 15`,
  `maxBufferLength: 15`, `maxMaxBufferLength: 30`, `maxBufferSize: 20 MB`,
  `enableWorker: false`; subsequently tightened in Wave 3 #61 to `6/12/4 s`,
  `8 MB`) for
  HLS streams with automatic and manual `MSE <-> AVPlay` fallback, per-channel
  session engine cache, strict single-HW-decoder teardown serialization, 12 s
  stall watchdog, bounded exponential reconnect with `refreshTVChannelUrl`,
  `ChannelUp`/`ChannelDown` zapping with 300 ms debounce, and `LiveTVScreen`
  error recovery / logo fallback.
- P0/P1 resilience & cache/memory hygiene: isolated episode progress targets
  across series transitions (`onTimeUpdate(time, target)`), preserved OAuth
  tokens on transient network/429/5xx refresh failures with 15 s OAuth
  timeouts, added `AVPlay.seek()` timeout and `restore()` state validation +
  background load cancellation, added remote-navigable `ErrorBoundary` /
  `ErrorState` wrapping playback and auth, replaced substring cache
  invalidation with key-boundary matching and `invalidationVersion` inflight
  guards (upstream PR #2), prevented shared `getMediaLinks` inflight aborts,
  blocked all overlay keys during `playerPreparing`, cleared session state on
  logout, prioritized HLS AVPlay routing over HTML `<video>` MP4 for VOD,
  nulled closure-captured `HTMLImageElement` in `useDecodedImage` while
  keeping all 4 webOS banner stages, and ported upstream PR #3 (OK-confirm
  quality in `PlayerScreen`), PR #4 (`SearchScreen` grid preservation + Retry),
  and PR #5 (`VirtualGrid` default `renderBuffer = 24`).
- Automated baseline (PC): **762 passing tests** across **58 test files**,
  `tsc --noEmit` 0 errors, `eslint` 0 errors, `stylelint` 0 errors (0
  `flexbox-gap` warnings), production bundle **640 184 bytes (640.18 kB)**,
  gzip **191.63 kB** (`0` `aspect-ratio:`, `0` flexbox `gap:`, `0` `:has(`,
  ES2019 AST-verified `0` `?.`/`??`; `dist/index.html` `0` `crossorigin` and
  `0` `type="module"`).
- Real-TV verification (`407b81a` on Samsung UE43TU7090UXRU) + VOD AVPlay
  follow-up fix (**2026-12-06**, PC-verified before VOD re-test):
  - Live TV (`SamsungLivePlayerScreen`) confirmed on UE43TU7090UXRU: 51/51
    channels & logos, 1080p59.94 (505 frames), 4K 50fps HEVC (449 frames),
    720p59.94 (601 frames), `Ch+` zapping, toolbar, 51-item channel drawer,
    clean `Back` exit (`avplayState: NONE`), 0 JS exceptions.
  - VOD AVPlay hardening after TV regression (`TypeMismatchError` on resume
    seek after `PLAYING` + `GET_LIVE_DURATION` VOD quirk): avoided querying
    `GET_LIVE_DURATION` on finite VOD streams so `"0|0"`/`"0|duration"` cannot
    misclassify VOD as live; extended preparation inactivity timer on
    `onevent` (`PLAYER_MSG_BITRATE_CHANGE`), `onbufferingstart`,
    `prepareAsync` success, and resume-seek start (still capped at 120 s);
    enforced WebIDL 32-bit integer coercion for `seekTo`, `setSelectTrack`,
    and buffering params; added method-tagged errors (`AVPlay(seekTo): ...`);
    kept working `PLAYING` VOD streams alive with a non-fatal warning when
    firmware rejects resume `seekTo` (closing only if AVPlay exits
    `PLAYING`/`PAUSED`); prioritized classic `hls` ahead of `hls2` (which
    returns `PLAYER_ERROR_NOT_SUPPORTED_FORMAT` on UE43TU7090UXRU); added
    `.focused` alongside `.selected` on Live TV / VOD panel drawer items.
  - Updated PC baseline: **768 passing tests** across **58 test files**,
    `tsc --noEmit` 0 errors, `eslint` 0 errors, `stylelint` 0 errors,
    production bundle **642 726 bytes (642.73 kB)**, gzip **192.50 kB** (`0`
    `aspect-ratio:`, `0` flexbox `gap:`, `0` `:has(`, ES2019 AST-verified `0`
    `?.`/`??`; `dist/index.html` `0` `crossorigin` and `0` `type="module"`).
    Real-TV VOD re-test on UE43TU7090UXRU pending next device session.

Samsung fork Stage 1 (v2.32 Priority 1 port: player quick settings, subtitles,
CDN speedtest, network & MSE resilience, **2026-12-07**, PC-verified before TV
re-test):
- In-player quick settings (`SamsungPlayerScreen`, `avplay.ts`, `storage.ts`):
  added 5th toolbar panel (`5`, keyCode `53`) with live AVPlay display-mode
  switching (`letterbox` / `fullscreen` / `auto`, no stream reload, default +
  100-entry LRU per-item persistence) and lazy `getDeviceInfo()` (fetched only
  on panel open, cancelled on close/unmount — zero startup latency) for
  `serverLocation`, `support4k`, `supportHevc` (with Samsung TV warning), and
  `supportHdr`, reloading at current position via `getMediaLinks(..., refresh)`.
- Low-memory CDN speedtest (`src/api/speedtest.ts`, `SettingsScreen.tsx`):
  sequential `cdntogo.net` test (`ckSize=4`, ~4 MB, 8 s `AbortController`
  timeout, 4.5 s transfer cap) streaming chunks via `ReadableStream.getReader()`
  and discarding immediately (no large JS heap buffering), with `arrayBuffer()`
  fallback, full abort cleanup on Back/leave, fastest-node badge, and one-press
  server application.
- Subtitles & AC-3 (`subtitleCues.ts`, `SamsungPlayerScreen.tsx`,
  `streamCandidates.ts`, `SamsungPlaybackScreen.tsx`): stripped ASS/SSA
  override blocks (`{\\...}`), mapped `\N`/`\n`/`\h`, added live `±0.5 s`
  delay offset (clamped `[-30, 30] s`, applied without refetching file),
  persisted Chrome-69-safe subtitle size/background/position presets with live
  preview, and added opt-in `preferAc3` (`?ac3default=1`, default off).
- Network & Live TV MSE resilience (`kinopub.ts`, `mseHls.ts`,
  `SamsungLivePlayerScreen.tsx`): added validated custom/backup API mirror
  setting with `lastGoodApiBase` failover (5000 ms probe on timeout, `5xx`, or
  non-JSON `403`), protected tokens from logout on non-JSON `403` ISP/WAF block
  pages, and added per-channel `hls.js` broken-level exclusion (`400`/`403`/
  `502`) preferring lower variants before escalating to reconnect/AVPlay.
- Automated baseline (PC): **796 passing tests** across **59 test files**,
  `tsc --noEmit` 0 errors, `eslint` 0 errors, `stylelint` 0 errors (0
  `flexbox-gap` warnings, 0 warnings in modified CSS), production bundle
  **678 212 bytes (678.21 kB)**, gzip **203.39 kB** (`0` `aspect-ratio:`, `0`
  flexbox `gap:`, `0` `:has(`, `0` `inset:`, ES2019 AST-verified `0` `?.`/`??`;
  `dist/index.html` `0` `crossorigin` and `0` `type="module"`). Real-TV
  verification on UE43TU7090UXRU pending coordinator packaging and TV session.

Samsung fork Stage 2 (v2.32 Priority 2 port: verified `cdntogo.net` speedtest
hostnames, official `/v1/*` features, customizable menu & actor portraits,
**2026-12-07**, PC-verified before TV re-test):
- Verified CDN speedtest hostnames (`src/api/speedtest.ts`): replaced dead
  `nl-static-1` / `ru-static-1` nodes with verified `cdntogo.net` candidates
  (`ams-static-01/02/03`, `msk-static-05/06/07`, `fra/ger/de-static-01`) plus
  active stream URL node extraction (`[a-z]+-static-\d+`), sequential candidate
  fallback within a single bounded per-server timeout budget, keeping low-RAM
  `ReadableStream.getReader()` discard streaming intact.
- Official `/v1/*` item & catalog features (`src/api/kinopub.ts`,
  `ItemScreen.tsx`, `CategoryScreen.tsx`, `episodes.ts`): added 5-minute cached
  item comments modal (`/v1/items/comments`, stripped to plain text),
  `no-store` 👍/👎 voting (`/v1/items/vote`, targeted item cache invalidation),
  lazy `/v1/items/trailer` fallback only when `item.trailer?.url` is absent,
  Random Episode playback for series with ≥2 playable episodes, cached subtitle
  language filter (`/v1/subtitles` -> `subtitles` query param), and client-side
  `hideAnime` filtering applied after API cache read so toggling takes immediate
  effect without extra fetches or unsupported query parameters.
- History, device unlink, customizable SideMenu & capped actor portraits
  (`HistoryScreen.tsx`, `SeasonsScreen.tsx`, `UserScreen.tsx`, `SideMenu.tsx`,
  `SettingsScreen.tsx`, `ItemDetails.tsx`, `src/utils/md5.ts`, `storage.ts`):
  added remote-safe confirmation modals for granular history clearing
  (`/v1/history/clear-for-media`, `/v1/history/clear-for-season`), added
  best-effort `/v1/device/unlink` as the 3rd logout option while strictly
  keeping default focus on Cancel (index 0), added optional SideMenu section
  hiding with `home`/`settings`/`user` always protected and dynamic focus
  clamping, and added zero-dependency UTF-8 MD5 actor portraits
  (`media.srvkp.com/actors/<md5>.jpg`, toggleable via `showActorPortraits`,
  lazy-loaded 44–48 px circles with initials fallback on error, capped at 6 on
  summary and 12 on full details to bound ARMv7 TV memory; all 4 banner canvas
  stages remain untouched).
- Automated baseline (PC): **822 passing tests** across **60 test files**,
  `tsc --noEmit` 0 errors, `eslint` 0 errors, `stylelint` 0 errors (0
  `flexbox-gap` warnings, 0 warnings in modified CSS), production bundle
  **709 749 bytes (709.75 kB)**, gzip **212.04 kB** (`+31.54 kB` / `+8.65 kB`
  gzip vs Stage 1 `30cbfa9`; `0` `aspect-ratio:`, `0` flexbox `gap:`, `0`
  `:has(`, `0` `inset:`, ES2019 AST-verified `0` `?.`/`??`; `dist/index.html`
  `0` `crossorigin` and `0` `type="module"`). Real-TV verification on
  UE43TU7090UXRU pending coordinator packaging and TV session.

Samsung fork Stage 3 (v2.32 Priority 3 port: direct IntroDB skip intro/recap/outro
and TVMaze upcoming episode schedule, **2026-12-07**, PC-verified before TV
re-test):
- Direct IntroDB skip client & AVPlay integration (`src/utils/imdb.ts`,
  `src/api/introdb.ts`, `SamsungPlayerScreen.tsx`, `app.tsx`, `storage.ts`,
  `SettingsScreen.tsx`): normalized raw KinoPub `imdb` IDs (`formatImdbId`),
  added detached non-blocking `api.introdb.app/segments` fetching with 5000 ms
  `AbortController` timeout, 100-entry LRU + `localStorage` cache (14 d hits,
  7 d 404/empty negative cache; transient outages never negative-cached),
  integer-second segment evaluation with per-episode handled/dismissed keys
  (no re-trigger/loop on seek-back), optional single-fire `autoSkipIntro`,
  floating skip prompt (`OK` skip / `Back` dismiss without exiting player /
  outro next-episode handoff), and Settings toggles (`enableIntroSkip` default
  on, `autoSkipIntro` default off).
- Direct TVMaze upcoming schedule (`src/api/tvmaze.ts`, `ItemScreen.tsx`,
  `SeasonsScreen.tsx`, `formatDate.ts`): added detached non-blocking lookup +
  episodes fetching keyed on `(loadedItemId, loadedImdbId)` so background
  `getMediaLinks`/`toggleWatched` updates never cancel or duplicate requests,
  shared 5000 ms timeout, 80-show LRU + `localStorage` cache (24 h active, 7 d
  404 or ended without upcoming episodes, compact ≤120 episodes per show),
  upcoming episode badge on `ItemScreen`, dimmed non-playable upcoming rows on
  `SeasonsScreen`, and `showEpisodeSchedule` toggle (default on). Both external
  services are 100% silent on network/offline/404 failures and never block
  playback or item rendering.
- Automated baseline (PC): **844 passing tests** across **63 test files**,
  `tsc --noEmit` 0 errors, `eslint` 0 errors, `stylelint` 0 errors (0
  `flexbox-gap` warnings, 0 warnings in modified CSS), production bundle
  **728 907 bytes (728.91 kB)**, gzip **217.80 kB** (`+19.16 kB` / `+5.76 kB`
  gzip vs Stage 2 `dfce09f`; `0` `aspect-ratio:`, `0` flexbox `gap:`, `0`
  `:has(`, `0` `inset:`, ES2019 AST-verified `0` `?.`/`??`; `dist/index.html`
  `0` `crossorigin` and `0` `type="module"`). Real-TV verification on
  UE43TU7090UXRU pending coordinator packaging and TV session.

Real-TV E2E follow-up (`fc0c46d` on Samsung UE43TU7090UXRU -> Russia CDN
speedtest fix, **2026-12-07**, PC-verified):
- Real-TV E2E of `fc0c46d` passed every Stage 1–3 feature with 0 JS exceptions,
  with one live network finding: `speed.msk-static-05.cdntogo.net` stalled
  >10 s on the TV while `msk-static-06` and `msk-static-07` answered cleanly,
  and splitting an 8 s budget across 3 hosts with `ckSize=4` aborted mid-stream
  into `Timeout` while discarding downloaded bytes.
- Updated `src/api/speedtest.ts` to prioritize `msk-static-06` ->
  `msk-static-07` -> `msk-static-05`, lowered default `ckSize` to `2` (~2 MiB),
  raised total server budget to `12000 ms` with a `3500 ms` fast connect/TTFB
  failover timer before switching to up to `4500 ms` transfer time once headers
  arrive, and computed `speedMbps` as `status: 'done'` when a mid-stream timeout
  fires after `>= 64 KiB` (`65536` bytes) have been read.
- Updated PC baseline: **846 passing tests** across **63 test files**,
  `tsc --noEmit` 0 errors, `eslint` 0 errors, `stylelint` 0 errors (0
  `flexbox-gap` warnings), production bundle **729 302 bytes (729.30 kB)**,
  gzip **217.97 kB** (ES2019 AST-verified `0` `?.`/`??`).

Samsung fork VOD Upgrades A/B/C + Audit 1 & Audit 2 bugfix pass
(**2026-12-09**, PC-verified before TV re-test):
- Upgrade A — Classic `hls` priority & non-destructive `v2` migration
  (`src/platform/media.ts`, `src/tizen/streamCandidates.ts`,
  `src/preferredDefaults.ts`, `src/screens/SamsungPlaybackScreen.tsx`,
  `src/screens/SamsungPlayerScreen.tsx`, `src/app.tsx`):
  prioritizes muxed classic `HLS` (`master-v1aN.m3u8` / `index-v1-aN.m3u8`,
  ~2x faster AVPlay startup than demuxed `HLS4`) while respecting explicit
  `streamingType` (`hls4`/`hls2`/`http`) and keeping rewritten primary HLS
  first so audio switches are never hijacked back to `hls4`; adds
  non-destructive `v1 -> v2` migration (`kinowatch_tizen_avc_hls_defaults_applied_v2`)
  that updates only `streamingType` from `HLS4` to `HLS` without changing the
  user's `serverLocation`, `support4k`, `supportHevc`, or `supportHdr`; tracks
  in-player quality across episode transitions and clears
  `kpuppy_playback_progress` on logout.
- Upgrade B — Advisory 2–3 s dead-CDN detector & live startup stages
  (`src/tizen/cdnProbe.ts`, `src/tizen/avplay.ts`,
  `src/screens/SamsungPlayerScreen.tsx`):
  emits live startup stage transitions (`connecting`, `preparing`, `buffering`,
  `resuming`) instead of static `0%`; runs `probeStreamCdn` in parallel (250 ms
  deferred) while loading at `0%` using plain CORS `GET` (no `Range` header, 0
  `OPTIONS` preflight), 8000 ms timeout (above 5.3 s cold TLS), 1-hop `.m3u8`
  resolution to the CDN host, immediate `body.cancel()` on media headers (0
  media bytes buffered in JS heap), and 2-probe fast-fail confirmation (300 ms
  retry) before showing an advisory 1-press `OK` server-switch banner
  (`paused: false`).
- Upgrade C — Unified optional VOD MSE engine (`src/tizen/vodMse.ts`,
  `src/player/mseHls.ts`, `src/screens/SamsungPlayerScreen.tsx`, `src/app.tsx`):
  routes Tizen VOD unconditionally through `SamsungPlaybackScreen` /
  `SamsungPlayerScreen` with live `AVPlay <-> MSE (hls.js)` switching in Panel
  `5` and Settings (`createTizenVodHls()`: `enableWorker: true`, originally
  `maxBufferLength: 15`, `maxMaxBufferLength: 25`, `maxBufferSize: 20 MB`,
  `backBufferLength: 10`; subsequently tightened in Wave 3 #61 to `10/18/6 s`,
  `10 MB`), strict single-HW-decoder teardown (`close()`,
  `.avplay-active` toggle, `rAF + 50 ms` settle on `mse -> avplay`), and
  automatic `MSE -> AVPlay` fallback when only demuxed `hls4` or unsupported
  codecs are available (never sending `?ac3default=1` to MSE).
- Audit 1 & Audit 2 playback, API, memory & UI/CSS fixes:
  registered key `'5'` on Tizen; raised speedtest budgets (`6500 ms` connect /
  `18000 ms` total) with `ru2` hosts; gave the final API mirror candidate full
  timeout and cancelled unconsumed response bodies on failover; prevented
  concurrent `401` double-refresh logouts; coalesced queued `markTime` writes,
  marked cached items completed within 30 s of duration, and guarded `0 s`
  flushes; cancelled pending 15 s `AVPlay.seek()` timers cleanly on `close()` /
  `suspend()`; isolated concurrent subtitle fetch aborts; fixed
  `SamsungLivePlayerScreen` 403 level-ban reset and EPG re-init loop; pruned
  past TVMaze episodes and capped stored upcoming episodes at 40 per show
  (shrinking 80-show `localStorage` usage from `> 1 MB` to `< 25 KB`); gated
  hidden `ItemScreen` full-details actor portraits on `detailsExpanded`; fixed
  `VirtualGrid` unfocused (`-1`) top-side virtualization; resolved
  `SettingsScreen` 1080p vertical scroll + modal backdrops + running speedtest
  `OK` guard, `SeasonsScreen` Rules of Hooks ordering, `HistoryScreen`
  empty-section focus & 2-button movie clear dialog, `SearchScreen` retry/empty
  focus recovery, `gridNavigation` partial last-row `Down`, `MainScreen` and
  `CategoryScreen` focus clamping + `hideAnime` sparse-page auto-advance,
  `BookmarksScreen` input `Left`/`Right`/`Enter` + safe `Cancel` delete default,
  `CollectionsScreen` `ensureAllLoaded` guards, `.screen-overlay` stacking
  context trap, `ItemScreen` voted focus contrast + wrapped 2-row action bar
  navigation, and removed remaining `inset:` / `overflow-wrap: anywhere` rules
  (all 4 webOS/Tizen banner canvas stages remain untouched).
- Updated PC baseline: **880 passing tests** across **65 test files**,
  `tsc --noEmit` 0 errors, `eslint` 0 errors, `stylelint` 0 errors (0
  `flexbox-gap` warnings), production bundle **769 993 bytes (769.99 kB)**,
  gzip **228.41 kB** (`dist/assets/index-CeLLskwq.js`, ES2019 AST-verified `0`
  `?.`/`??`, `0` `aspect-ratio:`, `0` flexbox `gap:`, `0` `:has(`, `0`
  `inset:`, `0` `overflow-wrap: anywhere`; `dist/index.html` `0` `crossorigin`
  and `0` `type="module"`). Real-TV verification on UE43TU7090UXRU pending next
  device session.

Samsung fork Audit Wave 3 — P2 Memory (10 MB JS Heap), CPU, DOM Virtualization,
Media Buffers & Bundle Hygiene (**#53–#70**, **2026-12-18**, PC-verified):
- Player CPU & DOM windowing (#53–#58): lazy-initialized `activeEngine` in
  `SamsungPlayerScreen`, deferred choice/toolbar list computation to open
  panels, skipped hidden-overlay `currentTime` state churn, and windowed long
  episode/channel lists (`±15` items around focus with spacers); added
  horizontal card windowing with exact-width spacers in `MovieRow` /
  `EpisodeRow` and vertical shelf windowing in `MainScreen` / `SeasonsScreen`;
  windowed the 4-column `LiveTVScreen` channel grid using `PosterImage` shared
  `IntersectionObserver` and per-card `(channelId, logoUrl)` failure state;
  fixed `VirtualGrid` local-coordinate offsets, disjoint focused-row +
  viewport bands (preventing `[0..630)` materialization on jump to index 600),
  and single scroll-owner compensation; restored `memo` stability across D-pad
  steps in `SeasonsScreen` and `NewEpisodesScreen`; deduplicated `playerType`
  persistence, suppressed no-op `saveLocalSettings` writes/events, and
  cancelled both nested `requestAnimationFrame` handles in `SideMenu`.
- Cache, enrichment & external APIs (#59, #60, #64–#66): added explicit
  `getCacheEntry` hit/miss lookup with 60 s negative TTL for missing trailers
  (`404`) and a 2 MiB soft approximate-weight LRU cap (`estimateCacheWeight`,
  no `JSON.stringify`); made `enrichMovieItemsMeta` cancellable on unmount
  without aborting shared inflight requests and stored compact card metadata
  guarded by `invalidationVersion`; bounded `CollectionsScreen` A–Z / shuffle
  scans to 5 pages/batch with progress, cancellation, and `VirtualGrid`
  virtualization, and bounded `HistoryScreen` consecutive empty-filtered pages
  (5 pages/batch) with a focusable `Load more` continuation; stream-capped
  TVMaze (`128 KiB` lookup / `1.5 MiB` episodes) and IntroDB (`128 KiB`)
  responses via `readBoundedJson`, debounced/coalesced `localStorage` flushes
  with quota-error oldest-entry eviction, and switched TVMaze `"today"` /
  `daysUntil` / `displayDate` math to local TV calendar dates with
  `visibilitychange` + local-midnight refreshes.
- Media buffers, subtitles, images, dialogs, errors & bundle hygiene
  (#61–#63, #67–#70):
  - Recalibrated `hls.js` buffers (`src/player/mseHls.ts`) using `hls.js`'s
    `Math.min(maxMaxBufferLength, Math.max(maxBufferLength, 8 * maxBufferSize / bitrate))`
    forward-buffer formula so high-bitrate streams stay bounded on Tizen 5.5
    (all figures below are **nominal media-buffer estimates**; actual
    back-buffer eviction depends on HLS segment duration and rounding in
    `hls.js` `base-stream-controller.ts` / `buffer-controller.ts`, and real-TV
    hardware measurements remain pending):
    - **VOD (`createTizenVodHls`)**: `maxBufferLength: 10`,
      `maxMaxBufferLength: 18`, `maxBufferSize: 10 MB`, `backBufferLength: 6`,
      `enableWorker: true` (nominal media-buffer estimate at 20 Mbps /
      2.5 MB/s: `max(10, 4) = 10 s` = `25 MB` forward + `15 MB` back = `40 MB`
      vs previous `37.5 MB` + `25 MB` = `62.5 MB`, `~−36%`; at 8 Mbps /
      1 MB/s: `10 s` = `10 MB` forward + `6 s` = `6 MB` back = `16 MB` vs
      previous `20 s` = `20 MB` forward + `10 s` = `10 MB` back = `30 MB`,
      `~−47%`; at 4 Mbps / 0.5 MB/s: capped at `18 s` = `9 MB` forward +
      `6 s` = `3 MB` back = `12 MB` vs previous `17.5 MB`, `~−31%`).
    - **Live (`createTizenLiveHls` & `createLiveHls`)**: `maxBufferLength: 6`,
      `maxMaxBufferLength: 12`, `maxBufferSize: 8 MB`, `backBufferLength: 4`,
      `enableWorker: false` (nominal media-buffer estimate at 20 Mbps /
      2.5 MB/s: `max(6, 3.2) = 6 s` = `15 MB` forward + `10 MB` back = `25 MB`
      vs previous `37.5 MB` + `37.5 MB` = `75 MB`, `~−67%`; at 6 Mbps /
      0.75 MB/s: `10.67 s` = `8 MB` forward + `4 s` = `3 MB` back = `11 MB` vs
      previous `31.25 MB`, `~−65%`).
  - Enforced incremental 4 MiB streaming byte cap (`readBoundedResponseBytes`)
    and 10,000-cue cap for SRT/VTT parsing, aborted/revoked stale & evicted
    VTT Blob Object URLs (`MAX_VTT_CACHE_ENTRIES = 8`) in `PlayerScreen`, and
    replaced the fixed 8-cue overlap lookback with a compact `WeakMap`
    `Float64Array` `prefixMaxEnd` index in `subtitleCues.ts`.
  - Unified `PosterImage` `error` and `stall` retries with a global
    `MAX_CONCURRENT_RETRIES = 4` queue, jittered exponential backoff, zero
    synchronous `offsetWidth` reflows, and signed-URL preservation, plus
    right-sized HTML `<video poster>` (`medium || small || big`); all 4 canvas
    banner stages in `useDecodedImage.ts` / `MainScreen.tsx` / `ItemScreen.tsx`
    remain untouched.
  - Fixed long-dialog scroll geometry (`position: relative` +
    `getBoundingClientRect`), added TV ARIA roles/labels/states + deferred rAF
    opener focus restore without double `OK`, added `menuNavNonce` + item/route
    identity to `ErrorBoundary` `resetKey` with sanitized `ERR_*` display, and
    stripped `.remote-debug` CSS/JS (`0` occurrences) and unreachable webOS
    branches (`launchNativePlayer`, `webos/service`, `PalmSystem`,
    `PlayerScreen` webOS MSE/HLS diag) via `__KINOWATCH_TIZEN_BUILD__` while
    keeping single IIFE, `hls.light.mjs`, all 4 locales, and all visible
    metadata intact.
- Production bundle comparison vs Wave 2 base (`4ed5028`: `882 312 B` raw /
  `259 392 B` gzip): Wave 3 (`#53–#70`, including Astra Round 1–3 review fixes)
  production bundle is **914 203 B** (`914.20 kB`) raw / **269 463 B**
  (`269.46 kB` zlib-9; `270.02 kB` Vite gzip) (`+31.89 kB` raw / `+10.07 kB`
  gzip net after adding Wave 3 DOM virtualization, streaming caps, modal focus
  trapping, and scan controls while `#70` trimmed dev `.remote-debug` styles
  and dead webOS player/service branches; `0` `.remote-debug`, `0`
  `PalmSystem`/`launchNativePlayer`/`luna://`, `0` `aspect-ratio`, `0` flexbox
  `gap:`, `0` `:has(`, `0` `inset:`, `0` `overflow-wrap: anywhere`, ES2019 AST
  verified `0` errors). Automated PC baseline: **1134 passing tests** across
  **89 test files** (`tsc --noEmit` 0 errors, `eslint` 0 errors, `stylelint` 0
  errors and 0 `flexbox-gap` warnings; on-TV hardware measurements remain
  pending).

Samsung fork Audit Wave 4 — P3 Upstream Shelf Focus, TV UX, Release `0.3.0`,
CI AST Gate & Script Hardening (**#71–#83**, **2026-12-18**, PC-verified):
- Shelf & TV UX (`#71`, `#80–#83`): added exact overflowing-shelf trailing
  center spacer (`computeTrailingCenterSpacer`, inert `aria-hidden` spacer,
  `:last-child` / `data-last-card` spacing fix, SideMenu resize recomputation)
  in `MovieRow` / `EpisodeRow` + `useScrollToFocused`; added localized host and
  field disclosures for TVMaze (`IMDb ID`) and IntroDB (`IMDb ID + season +
  episode`) plus one-press disable + selective cache clear (`clearTvMazeCache`
  + `clearIntroDbCache`) and immediate active request abort; added bottom-row
  pagination (`perpage=48`, dedup, stale query guard, bottom Retry, focus
  restore by ID, `VirtualGrid`) to `SearchScreen`; propagated refreshed Live TV
  channel URLs via `onChannelsRefreshed` without restarting active playback
  and added in-memory instant Previous Channel (`PRE_CH` `10190` / `0` / OSD /
  channel drawer, zero signed URLs persisted to disk); added progressive
  accelerated seek (`10s -> 30s -> 60s` on rapid repeat/hold without requiring
  `keyup`, reset on `keyup`/reversal/pause/panel, single 450 ms debounced seek
  with target time + delta display).
- Release `0.3.0`, CI AST gate & script hardening (`#72–#79`): synced version
  `0.3.0` across `package.json`, `package-lock.json`, and `tizen-meta/config.xml`
  (preserving `KinoWatch1.App` / `KinoWatch1` / `5.5`); updated `README.md`,
  `CONTRIBUTING.md`, and `docs/*` while keeping historical `0.2.2` logs intact;
  added `scripts/verify-bundle.mjs` (Acorn ES2019 AST + PostCSS Chrome 69 CSS
  AST + HTML/config/license gate) and Preact Rules-of-Hooks ESLint rule (which
  also fixed 4 pre-existing conditional hook placements in `CategoryScreen` and
  `CollectionsScreen`) wired into `.github/workflows/ci.yml`; hardened
  `prepare-release.ps1` (strict allowlist staging, `-Force` hidden-file scan,
  ZIP entry + unpack + SHA256 verification, `-CommitSha`), `package-tizen.ps1`
  (isolated temp dir + internal `.wgt` `config.xml` check), `install-tizen.ps1`
  + `tizen-sdk-parsers.ps1` (line-by-line rejection of `disconnected`/
  `unsuccessful` before positive serial/app-ID confirmation),
  `capture-screenshots.mjs` (synthetic offline fixtures by default, strict
  loopback + top-frame origin guard in opt-in real mode), and
  `tv-diagnostics.mjs` / `diagnostics.ts` (strict per-event schema preserving
  switch fields, URL/header scrubbing, explicit origin allowlist, one-time
  session token, explicit local bind host).
- Production bundle (`0.3.0`, `dist/assets/index-D9izCZm4.js`, including all
  Astra Wave 4 Round 1–3 review fixes): **932 523 B** (`910.67 KiB`) raw /
  **275 061 B** (`268.61 KiB` zlib-9; `275.63 kB` Vite gzip) (`+17.89 KiB` /
  `+2.00%` raw, `+5.47 KiB` / `+2.08%` gzip-9 vs Wave 3 `914 203 B` /
  `269 463 B`), `verify:bundle` PASS (`762` CSS rules, `2 991` declarations, 0
  Acorn ES2019 errors on bundle + inline `globalThis` polyfill, WHATWG HTML5
  `parse5` (`scriptingEnabled: true`) verifying single direct `body > div#app`
  outside `<template>`/`<noscript>` + exact on-disk asset manifest,
  port-independent diagnostics build markers blocked, 0 banned CSS features,
  0 `.remote-debug`, 0 webOS/diagnostics leakage). Automated PC baseline:
  **1179 passing tests** across **93 test files** (`tsc --noEmit` 0 errors,
  `eslint` + Preact hooks including anonymous default exports 0 errors,
  `stylelint` 0 errors and 0 `flexbox-gap` warnings). Real-TV re-verification
  on UE43TU7090UXRU pending next device session.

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

### KinoWatch Tizen VOD Upgrades A/B/C & Audit 1+2 pass (2026-12-09)

| Area | Current design | Expected effect |
| --- | --- | --- |
| VOD stream startup & migration | Classic muxed `hls` (`master-v1aN.m3u8`) prioritized by default on Tizen with non-destructive `v1 -> v2` migration and rewritten primary HLS preserved first | Cuts AVPlay VOD preparation latency (~2x faster than demuxed `hls4`) while preserving user server/codec settings and audio-track switches |
| Dead-CDN detection & startup UX | Advisory parallel `probeStreamCdn` (plain CORS GET, 8 s timeout, 0 buffered media bytes, 2-probe fast-fail) + live AVPlay/MSE startup stage labels + 1-press `OK` server switch | Surfaces unresponsive CDN nodes within ~2–3 s instead of leaving users staring at `0%` without false-positiving 5.3 s cold TLS handshakes |
| Unified VOD MSE engine | `SamsungVodMsePlayer` + `createTizenVodHls()` (10 s forward / 18 s max / 6 s back / 10 MB cap, `enableWorker: true`; tightened from 15/25/10 s & 20 MB in Wave 3 #61) integrated inside `SamsungPlayerScreen` with strict HW-decoder teardown and auto-fallback to AVPlay | Offers faster MSE startup on muxed classic `hls` streams with tighter nominal media-buffer bounds on Tizen 5.5 ARMv7 (8 Mbps VOD estimate `30 -> 16 MB`, 20 Mbps `62.5 -> 40 MB`; on-TV validation pending) and safely falls back on `hls4`/unsupported codecs |
| Storage, images & virtualization | TVMaze cache prunes past episodes and caps to 40 earliest upcoming per show; `ItemScreen` gates hidden full-details actor portraits on `detailsExpanded`; `VirtualGrid` skips `focusedRow` clamp when `focusedIndex === -1` | Reduces 80-show TVMaze `localStorage` footprint from `> 1 MB` to `< 25 KB`, eliminates 12 hidden Chromium 69 actor JPEG fetches on item open, and restores top-side virtualization for unfocused grids |
| Auth, API & UI focus hygiene | Concurrent `401` single-refresh reuse, `markTime` per-target coalescing, final-host full failover timeout, `AVPlay.seek()` cancel on `close()`, Settings 1080p scroll + modal overlays, and D-pad focus/hook fixes across catalog screens | Eliminates spurious token logouts, redundant seek queues, leaked seek timers, and remote focus traps on 1080p TVs |

### KinoWatch Tizen Live TV & resilience pass (2026-12-06)

| Area | Current design | Expected effect |
| --- | --- | --- |
| Tizen Live TV engine & buffers | `SamsungLivePlayerScreen` starts HLS live streams directly on MSE (`createTizenLiveHls()` with 6 s forward / 12 s max / 4 s back / 8 MB cap, `enableWorker: false`; tightened from 15/30/15 s & 20 MB in Wave 3 #61) with bidirectional `MSE <-> AVPlay` fallback, session engine cache, strict HW-decoder serialization, and 300 ms channel-zap debounce | Avoids 1.3–2.9 s wasted AVPlay `NOT_SUPPORTED_FORMAT` startup penalty on UE43TU7090UXRU, lowers nominal live media-buffer estimate (20 Mbps `75 -> 25 MB`; on-TV validation pending), and prevents rapid channel-zapping stream storms |
| Cache & inflight safety | `src/api/cache.ts` uses `try/finally` with `invalidationVersion` (`isCurrent()`) and key-boundary `invalidateCache`; `getMediaLinks` races caller abort signals outside shared inflight fetches; `getTVChannels({ refresh })` updates only `'tv'` | Prevents stale inflight responses from poisoning fresh caches, avoids prefix-collision evictions (`bookmark:1` vs `bookmark:10`), and stops one caller's abort from breaking shared prefetch |
| Banner image closure cleanup | `useDecodedImage` nulls closure-held `HTMLImageElement` inside `detachCurrent()` on completion, retry, and `releaseImage()` while keeping all 4 webOS defensive banner stages intact | Releases decoded full-size banner bitmaps immediately after `drawBannerCover` instead of pinning them until unmount |
| Catalog & player responsiveness | `VirtualGrid` defaults to `renderBuffer = 24` (PR #5); `PlayerScreen` applies quality on OK in all modes (PR #3); `SearchScreen` keeps the grid mounted during reloads with inline indicator (PR #4); `PlayerScreen` bounds fatal live MSE retries with backoff | Eliminates unnecessary stream reloads during quality browsing, reduces offscreen grid DOM, keeps search browsing smooth, and avoids infinite error loops |
| Playback & auth fault isolation | `onTimeUpdate(time, target)` binds episode identity; `AVPlay.seek()` adds a 15 s timeout and `restore()` validates state; `authFetch`/`ensureFreshTokens` preserve tokens on transient 429/5xx/network errors; `ErrorBoundary`/`ErrorState` support full remote navigation | Prevents cross-episode progress corruption, hung seek promises, spurious logouts on weak TV Wi-Fi, and remote lockouts on crashes |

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
| Samsung stream priority | Historical 2026-11-25 pass put HLS (`hls4` -> primary HLS -> `hls2` -> `hls`) before HTTP MP4; superseded in 2026-12-09 Upgrade A by classic `hls` priority (`hls` -> `hls4` -> `hls2`) and Wave 1 #05 (MP4 routed strictly to HTML `<video>`, never AVPlay) | Avoids AVPlay MP4 seek hangs and cuts VOD startup latency |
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

3. ~~**Quality navigation reloads the stream on every Up/Down step.**~~ *(Implemented 2026-12-06)*
   Fixed in Samsung players and ported to `PlayerScreen` (upstream PR #3):
   Up/Down moves `.quality-focused` highlight and only `OK` triggers a stream
   reload regardless of `preferHttp`.

4. ~~**Large season screens can mount too many episode images.**~~ *(Mitigated 2026-11-25)*
   `SeasonsScreen` now passes a smaller `renderBuffer` to `VirtualGrid` for
   unfocused seasons (`Math.max(episodesPerRow, 6)` vs `24` for focused).

### P1 — meaningful, measure before implementation

1. **Focus and search state are lifted into `App`.** *(Partially implemented 2026-11-25)*
   `screenFocus` is now stored in a `useRef` to avoid `App`/`SideMenu`
   re-renders on D-pad movement; search state remains lifted.
2. ~~**Search and category loading can replace the existing grid.**~~ *(Implemented 2026-11-26 / 2026-12-06)*
   `CategoryScreen` and `SearchScreen` (upstream PR #4) now keep controls and
   existing results mounted during reloads while displaying a loading indicator
   and remote-navigable Retry on error, with request-generation guards across
   `SearchScreen`, `CategoryScreen`, `BookmarksScreen`, `CollectionsScreen`,
   `HistoryScreen`, and `LiveTVScreen`.
3. ~~**All home rows and cards stay mounted.**~~ *(Implemented 2026-12-18, Wave 3 #54)*
   `MovieRow` and `EpisodeRow` now window horizontal cards with exact-width
   spacers, and `MainScreen` / `SeasonsScreen` window vertical shelves around
   focus/scroll while holding measured height placeholders for distant rows.
4. ~~**Tokens are parsed from localStorage in API paths.**~~ *(Implemented 2026-11-25)*
   `getTokens()` and `getLocalSettings()` now cache parsed objects keyed by the
   raw storage string.
5. ~~**The API cache is unbounded and uses substring invalidation.**~~ *(Implemented 2026-11-25 / 2026-12-06)*
   `src/api/cache.ts` enforces a 250-entry LRU cap, key-boundary
   `invalidateCache()` matching, and `invalidationVersion` (`isCurrent()`)
   protection for `withInflight` and `cachedFetch` (upstream PR #2).
6. **hls.js runs on the main thread with 40-second buffers.** *(Mitigated 2026-12-06 / 2026-12-09 / tightened Wave 3 #61)*
   Live TV (`createTizenLiveHls()` and `createLiveHls()`) caps live buffers at
   `maxBufferLength: 6`, `maxMaxBufferLength: 12`, `backBufferLength: 4`, and
   `maxBufferSize: 8 MB` (`enableWorker: false`), while Tizen VOD MSE
   (`createTizenVodHls()`) uses `enableWorker: true` with
   `maxBufferLength: 10`, `maxMaxBufferLength: 18`, `backBufferLength: 6`, and
   `maxBufferSize: 10 MB`. Nominal media-buffer estimates drop from `30 -> 16 MB`
   (`~−47%`) at 8 Mbps VOD and `62.5 -> 40 MB` (VOD) / `75 -> 25 MB` (Live) at
   20 Mbps, subject to HLS segment duration and rounding. Real-TV hardware
   measurements (buffering, actual `buffered` ranges, peak memory, dropped
   frames) remain pending before tuning further.
7. ~~**The decoded source for the item banner may remain alive after canvas
   draw.**~~ *(Implemented 2026-11-26 / 2026-12-06)*
   `ItemScreen` calls `releaseImage()` right after `drawBannerCover` and zeroes
   `canvas.width`/`height` on unmount, and `useDecodedImage` nulls the
   closure-captured `HTMLImageElement` reference on finish/retry/release while
   preserving all 4 stages and `<canvas>` intact. Verify on a real TV with
   several large posters.
8. **The `<video>` poster can use large artwork.** *(Mitigated Wave 3 #67)*
   HTML `<video poster>` now selects `medium || small || big` instead of full
   `big` artwork; confirm memory/compositor impact on real TV hardware.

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

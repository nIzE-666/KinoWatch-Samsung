export type Language = 'en' | 'ru' | 'uk' | 'de'

export const LANGUAGES: { id: Language; label: string }[] = [
  { id: 'en', label: 'English' },
  { id: 'ru', label: 'Русский' },
  { id: 'uk', label: 'Українська' },
  { id: 'de', label: 'Deutsch' },
]

export function isLanguage(value: string | null | undefined): value is Language {
  return value === 'en' || value === 'ru' || value === 'uk' || value === 'de'
}

export interface Translations {
  // App
  appName: string
  loading: string
  loadingContent: string

  // Menu
  menuHome: string
  menuSearch: string
  menuContinue: string
  menuNewEpisodes: string
  menuWatching: string
  menuBookmarks: string
  menuCollections: string
  menuHistory: string
  menuMovies: string
  menuSeries: string
  menuConcerts: string
  menu3D: string
  menuDocs: string
  menuTvShows: string
  menuLiveTV: string
  menuSettings: string
  menuProfile: string

  // Categories
  categoryMovies: string
  categorySeries: string
  categoryConcerts: string
  category3D: string
  categoryDocs: string
  categoryTvShows: string
  categoryContinueWatching: string

  // Main Screen
  popularMovies: string
  newMovies: string
  popularSeries: string
  newSeries: string
  newConcerts: string
  new3D: string
  newDocs: string
  newDocuseries: string
  newTvShows: string

  // Search
  searchPlaceholder: string
  searchHint: string
  searchNoResults: string
  searchResults: string

  // Item Details
  play: string
  startWatching: string
  allWatched: string
  seasons: string
  season: string
  episode: string
  episodes: string
  videoVersion: string
  videoVersions: string
  versionUnavailableNotice: string
  previousEpisode: string
  nextEpisode: string
  toggleWatchedHint: string
  markWatched: string
  markUnwatched: string
  director: string
  cast: string
  country: string
  fullInfo: string
  backToSummary: string
  synopsis: string
  hourShort: string
  minuteShort: string
  secondShort: string
  typeMovie: string
  typeSeries: string
  typeDocumentary: string
  typeDocuseries: string
  typeTvShow: string
  typeConcert: string
  type3D: string

  // Settings
  settings: string
  clientSettings: string
  localSettings: string
  support4k: string
  supportHevc: string
  supportHdr: string
  supportSsl: string
  mixedPlaylist: string
  server: string
  streaming: string
  language: string
  on: string
  off: string
  notSelected: string
  saving: string

  // Profile
  profile: string
  subscription: string
  subscriptionActive: string
  subscriptionInactive: string
  expires: string
  daysLeft: string
  logout: string
  confirmLogout: string

  // Auth
  authTitle: string
  authInstructions: string
  authVisit: string
  authEnterCode: string
  authWaiting: string
  authCodeExpired: string
  authStartFailed: string
  authFailed: string

  // Errors
  errorLoading: string
  errorNoItems: string
  retry: string
  cancel: string
  startupNetworkError: string
  noSeasonsAvailable: string
  newEpisodesCount: string

  // Common
  loadingMore: string
  loadMore: string

  // Quality
  quality: string
  qualityAuto: string
  quality4k: string
  quality1080p: string
  quality720p: string
  quality480p: string

  // Audio/Subtitles
  audio: string
  subtitles: string
  subtitlesOff: string
  original: string

  // Player
  player: string
  playerNative: string
  playerBuiltin: string
  pause: string
  playerLoadingVideo: string
  playerSettingError: string
  playerNoStreamUrl: string
  playerTryingAltFormat: string
  playerAvplayError: string
  playerReconnecting: string
  playerAvplayUnavailable: string
  playerLiveSeekUnavailable: string
  playerNoQualityUrl: string
  playerTrackUnavailable: string
  playerLoadingSubtitles: string
  playerNoOptions: string
  playerRetryOrBack: string
  playerRemoteHelp: string
  playerEndsAt: string
  playbackStartFailed: string
  exitPlayer: string
  liveRefresh: string
  liveChannels: string
  livePreviousChannel: string
  liveEngine: string
  liveChannelUnavailable: string
  liveSwitchingEngine: string
  liveRemoteHelp: string
  liveStalled: string
  liveStreamEnded: string

  // Bookmarks
  addToBookmarks: string
  removeFromBookmarks: string
  createFolder: string
  deleteFolder: string
  deleteFolderHint: string
  newFolderName: string
  confirmDelete: string
  collectionsShuffle: string
  collectionsPageDown: string
  collectionsJumpTop: string
  collectionsSortAz: string
  bookmarkAdded: string
  bookmarkRemoved: string

  // Similar
  similar: string
  seeAll: string

  // Trailer
  trailer: string

  // Watchlist
  addToWatchlist: string
  removeFromWatchlist: string

  // Filters
  genre: string
  allGenres: string
  allCountries: string
  allTypes: string
  type: string
  sort: string
  sortNewest: string
  sortRating: string
  sortViews: string
  sortYear: string
  sortTitle: string
  year: string
  allYears: string
  filter4k: string
  allQualities: string
  filterKp: string
  filterImdb: string
  ratingAny: string
  ratingFrom6: string
  ratingFrom7: string
  ratingFrom8: string
  filterFinished: string
  finishedAny: string
  finishedOnly: string
  searchField: string
  searchFieldAny: string
  searchFieldTitle: string
  searchFieldActor: string
  searchFieldDirector: string
  applyRecommendedSettings: string
  recommendedSettingsApplied: string

  // Home screen
  showContinueWatching: string
  pinSideMenu: string
  freshMovies: string
  freshSeries: string

  // In-player quick settings & display mode
  playerSettings: string
  displayMode: string
  displayModeLetterbox: string
  displayModeFullscreen: string
  displayModeAuto: string
  playerHevcHint: string
  playerSettingsLoading: string
  playerSettingsLoadError: string
  playerSettingsApplying: string
  playerDisplayModeNextReload: string

  // Speedtest
  speedtest: string
  speedtestTitle: string
  speedtestTesting: string
  speedtestWaiting: string
  speedtestError: string
  speedtestFastest: string
  speedtestHint: string
  speedtestRetest: string
  speedtestApplied: string

  // Subtitle delay & style
  subtitleShiftMinus: string
  subtitleShiftPlus: string
  subtitleShiftReset: string
  subtitleSize: string
  subtitleSizeSmall: string
  subtitleSizeMedium: string
  subtitleSizeLarge: string
  subtitleSizeXlarge: string
  subtitleBg: string
  subtitleBgTranslucent: string
  subtitleBgSolid: string
  subtitleBgNone: string
  subtitlePos: string
  subtitlePosBottom: string
  subtitlePosLower: string
  subtitlePosRaised: string

  // AC-3 & API mirror
  preferAc3: string
  apiMirror: string
  apiMirrorDefault: string
  apiMirrorActive: string
  apiMirrorPlaceholder: string
  apiMirrorSave: string
  apiMirrorReset: string
  apiMirrorInvalid: string
  apiMirrorSaved: string
  apiMirrorConfirmWarning: string
  apiMirrorConfirmAction: string
  apiBlocked403: string
  tu7000HevcConfirmTitle: string
  tu7000HevcConfirmWarning: string
  tu7000HevcConfirmAction: string
  playerHevcFallbackNotice: string
  playerHevcBlockedError: string
  playerHevcConfirmAgain: string

  // Live TV broken level fallback
  liveBrokenLevelFallback: string

  // Stage 2: comments, voting, random episode, subtitle filter, hide anime, history clear, unlink, menu sections, actor portraits
  comments: string
  commentsEmpty: string
  commentsError: string
  commentsHint: string
  voteLike: string
  voteDislike: string
  voteRecorded: string
  voteAlreadyVoted: string
  voteFailed: string
  randomEpisode: string
  allSubtitles: string
  hideAnime: string
  clearHistory: string
  clearHistoryConfirm: string
  clearHistoryMedia: string
  clearHistoryAll: string
  clearSeasonHistory: string
  clearSeasonHistoryConfirm: string
  unlinkAndLogout: string
  menuSections: string
  menuSectionsHint: string
  showActorPortraits: string

  // Stage 3: IntroDB skip & TVMaze episode schedule
  enableIntroSkip: string
  enableIntroSkipDesc: string
  autoSkipIntro: string
  showEpisodeSchedule: string
  showEpisodeScheduleDesc: string
  disableExternalMetadata: string
  disableExternalMetadataDesc: string
  externalMetadataDisabled: string
  skipIntro: string
  skipRecap: string
  skipOutroNext: string
  skipOutroCredits: string
  introSkipped: string
  nextEpisodeSchedule: string
  scheduleToday: string
  scheduleTomorrow: string
  scheduleInDays: string
  upcomingInSeason: string
  episodeNotAiredYet: string

  // VOD startup stages, dead-CDN detector, engine selector & resume
  playerStageConnecting: string
  playerStagePreparing: string
  playerStageBuffering: string
  playerStageResuming: string
  playerDeadCdnSwitch: string
  playerDeadCdnOpenSettings: string
  playerDeadCdnHint: string
  playerEngineAvplayHint: string
  playerEngineMseHint: string
  playerResumeRequired: string
  playerResumeBookmarkPreserved: string
  playerSubtitleTimeout: string
  settingsSaveFailed: string
  unlinkFailedMessage: string
  retryUnlink: string
  signOutLocallyOnly: string
  storageQuotaWarning: string
}

const en: Translations = {
  appName: 'KinoWatch',
  loading: 'Loading...',
  loadingContent: 'Loading content...',

  menuHome: 'Home',
  menuSearch: 'Search',
  menuContinue: 'Continue',
  menuNewEpisodes: 'New Episodes',
  menuWatching: "I'm Watching",
  menuBookmarks: 'Bookmarks',
  menuCollections: 'Collections',
  menuHistory: 'History',
  menuMovies: 'Movies',
  menuSeries: 'Series',
  menuConcerts: 'Concerts',
  menu3D: '3D',
  menuDocs: 'Docs',
  menuTvShows: 'TV Shows',
  menuLiveTV: 'Live TV',
  menuSettings: 'Settings',
  menuProfile: 'Profile',

  categoryMovies: 'Movies',
  categorySeries: 'Series',
  categoryConcerts: 'Concerts',
  category3D: '3D',
  categoryDocs: 'Documentaries',
  categoryTvShows: 'TV Shows',
  categoryContinueWatching: 'Continue Watching',

  popularMovies: 'Popular Movies',
  newMovies: 'New Movies',
  popularSeries: 'Popular Series',
  newSeries: 'New Series',
  newConcerts: 'New Concerts',
  new3D: 'New 3D',
  newDocs: 'New Documentaries',
  newDocuseries: 'New Docuseries',
  newTvShows: 'New TV Shows',

  searchPlaceholder: 'Search...',
  searchHint: 'Type to search',
  searchNoResults: 'No results found',
  searchResults: 'Search Results',

  play: 'Play',
  startWatching: 'Start watching',
  allWatched: 'All watched',
  seasons: 'Seasons',
  season: 'Season',
  episode: 'Episode',
  episodes: 'Episodes',
  videoVersion: 'Version',
  videoVersions: 'Versions',
  versionUnavailableNotice: 'Selected version is no longer available. Please confirm playback.',
  previousEpisode: 'Previous',
  nextEpisode: 'Next',
  toggleWatchedHint: 'Green — mark watched / unwatched',
  markWatched: 'Mark as watched',
  markUnwatched: 'Remove watched mark',
  director: 'Director',
  cast: 'Cast',
  country: 'Country',
  fullInfo: 'Full information',
  backToSummary: 'Back to overview',
  synopsis: 'Synopsis',
  hourShort: 'h',
  minuteShort: 'min',
  secondShort: 'sec',
  typeMovie: 'Movie',
  typeSeries: 'Series',
  typeDocumentary: 'Documentary',
  typeDocuseries: 'Docuseries',
  typeTvShow: 'TV show',
  typeConcert: 'Concert',
  type3D: '3D',

  settings: 'Settings',
  clientSettings: 'Streaming',
  localSettings: 'Application',
  support4k: '4K Support',
  supportHevc: 'HEVC/H.265',
  supportHdr: 'HDR',
  supportSsl: 'SSL/HTTPS',
  mixedPlaylist: 'Mixed Playlist',
  server: 'Server',
  streaming: 'Streaming',
  language: 'Language',
  on: 'On',
  off: 'Off',
  notSelected: 'Not selected',
  saving: 'Saving...',

  profile: 'Profile',
  subscription: 'Subscription',
  subscriptionActive: 'Active',
  subscriptionInactive: 'Inactive',
  expires: 'Expires',
  daysLeft: 'days left',
  logout: 'Logout',
  confirmLogout: 'Are you sure you want to log out?',

  authTitle: 'Sign In',
  authInstructions: 'To sign in, visit:',
  authVisit: 'kino.watch/device',
  authEnterCode: 'Enter the code:',
  authWaiting: 'Waiting for authorization...',
  authCodeExpired: 'Code expired. Press OK to get a new one.',
  authStartFailed: 'Failed to get activation code. Press OK to try again.',
  authFailed: 'Authentication failed. Press OK to try again.',

  errorLoading: 'Failed to load',
  errorNoItems: 'No items found',
  retry: 'Retry',
  cancel: 'Cancel',
  startupNetworkError: 'Network error. Check your connection and try again.',
  noSeasonsAvailable: 'No seasons available',
  newEpisodesCount: 'new',

  loadingMore: 'Loading more...',
  loadMore: 'Load more',

  quality: 'Video Quality',
  qualityAuto: 'Auto (Best)',
  quality4k: '4K (2160p)',
  quality1080p: 'Full HD (1080p)',
  quality720p: 'HD (720p)',
  quality480p: 'SD (480p)',

  audio: 'Audio',
  subtitles: 'Subtitles',
  subtitlesOff: 'Off',
  original: 'Original',

  player: 'Player',
  playerNative: 'Native (Samsung AVPlay)',
  playerBuiltin: 'Built-in (MSE / hls.js)',
  pause: 'Pause',
  playerLoadingVideo: 'Loading video…',
  playerSettingError: 'Failed to apply setting',
  playerNoStreamUrl: 'No playback link available',
  playerTryingAltFormat: 'Trying another stream format…',
  playerAvplayError: 'AVPlay error',
  playerReconnecting: 'Connection lost. Retry {attempt} of {total}…',
  playerAvplayUnavailable: 'Samsung AVPlay is unavailable. Launch the installed app on the TV.',
  playerLiveSeekUnavailable: 'Seeking is unavailable for live streams',
  playerNoQualityUrl: 'No stream link for the selected quality',
  playerTrackUnavailable: 'This track is unavailable in the current stream',
  playerLoadingSubtitles: 'Loading subtitles…',
  playerNoOptions: 'No options available',
  playerRetryOrBack: 'Press OK to retry or Back to exit.',
  playerRemoteHelp: '← / → · 10 sec   ↑ · settings   OK · pause   Back · exit',
  playerEndsAt: 'Ends at {time}',
  playbackStartFailed: 'Failed to start playback',
  exitPlayer: 'Exit Player',
  liveRefresh: 'Refresh stream',
  liveChannels: 'Channels',
  livePreviousChannel: 'Previous channel',
  liveEngine: 'Engine',
  liveChannelUnavailable: 'Channel stream is unavailable',
  liveSwitchingEngine: 'Switching player engine to {engine}…',
  liveRemoteHelp: 'CH+/CH− · channels   0 · prev   OK · channel list   ↑ · controls   Back · exit',
  liveStalled: 'Live stream stalled. Reconnecting…',
  liveStreamEnded: 'Live stream interrupted. Reconnecting…',

  addToBookmarks: 'Add to Bookmarks',
  removeFromBookmarks: 'Remove from Bookmarks',
  createFolder: 'Create Folder',
  deleteFolder: 'Delete Folder',
  deleteFolderHint: 'Red — Delete Folder',
  newFolderName: 'New Folder',
  confirmDelete: 'Delete this folder?',
  collectionsShuffle: 'Shuffle',
  collectionsPageDown: 'Page down',
  collectionsJumpTop: 'Jump to top',
  collectionsSortAz: 'A–Z',
  bookmarkAdded: 'Added to bookmarks',
  bookmarkRemoved: 'Removed from bookmarks',

  similar: 'Similar',
  seeAll: 'See all',
  trailer: 'Trailer',

  addToWatchlist: 'Want to Watch',
  removeFromWatchlist: 'Remove from Watchlist',

  genre: 'Genre',
  allGenres: 'All Genres',
  allCountries: 'All Countries',
  allTypes: 'All Types',
  type: 'Type',
  sort: 'Sort',
  sortNewest: 'Newest',
  sortRating: 'Rating',
  sortViews: 'Views',
  sortYear: 'Year',
  sortTitle: 'Title',
  year: 'Year',
  allYears: 'All Years',
  filter4k: '4K only',
  allQualities: 'All Qualities',
  filterKp: 'Kinopoisk',
  filterImdb: 'IMDb',
  ratingAny: 'Any',
  ratingFrom6: '6+',
  ratingFrom7: '7+',
  ratingFrom8: '8+',
  filterFinished: 'Status',
  finishedAny: 'All',
  finishedOnly: 'Finished',
  searchField: 'Search in',
  searchFieldAny: 'Anywhere',
  searchFieldTitle: 'Title',
  searchFieldActor: 'Actor',
  searchFieldDirector: 'Director',
  applyRecommendedSettings: 'Apply Recommended Device Settings',
  recommendedSettingsApplied: 'Recommended settings applied',

  showContinueWatching: 'Show Continue Watching on Home',
  pinSideMenu: 'Keep side menu expanded',
  freshMovies: 'Fresh Movies',
  freshSeries: 'Fresh Series',

  playerSettings: 'View & Server',
  displayMode: 'Aspect mode',
  displayModeLetterbox: 'Fit (Letterbox)',
  displayModeFullscreen: 'Full screen',
  displayModeAuto: 'Auto',
  playerHevcHint: 'May stutter or freeze on Samsung TV',
  playerSettingsLoading: 'Loading server settings…',
  playerSettingsLoadError: 'Failed to load server settings (retry)',
  playerSettingsApplying: 'Applying setting and reloading stream…',
  playerDisplayModeNextReload: 'will apply on reload',

  speedtest: 'Server Speedtest',
  speedtestTitle: 'CDN Server Speedtest',
  speedtestTesting: 'Testing…',
  speedtestWaiting: 'Waiting…',
  speedtestError: 'Error',
  speedtestFastest: 'Fastest',
  speedtestHint: 'OK — apply server   Back — close',
  speedtestRetest: 'Run test again',
  speedtestApplied: 'Server updated: {server}',

  subtitleShiftMinus: 'Delay: −0.5 s',
  subtitleShiftPlus: 'Delay: +0.5 s',
  subtitleShiftReset: 'Reset delay ({shift})',
  subtitleSize: 'Size',
  subtitleSizeSmall: 'Small',
  subtitleSizeMedium: 'Medium',
  subtitleSizeLarge: 'Large',
  subtitleSizeXlarge: 'Extra large',
  subtitleBg: 'Background',
  subtitleBgTranslucent: 'Translucent',
  subtitleBgSolid: 'Solid',
  subtitleBgNone: 'None',
  subtitlePos: 'Position',
  subtitlePosBottom: 'Standard',
  subtitlePosLower: 'Lower',
  subtitlePosRaised: 'Raised',

  preferAc3: 'Prefer AC-3 (ac3default=1)',
  apiMirror: 'API Mirror',
  apiMirrorDefault: 'Default',
  apiMirrorActive: 'Active host: {host}',
  apiMirrorPlaceholder: 'https://api.example.com',
  apiMirrorSave: 'Save mirror',
  apiMirrorReset: 'Reset to default (api.service-kp.com)',
  apiMirrorInvalid: 'Enter a valid https:// URL without credentials',
  apiMirrorSaved: 'API mirror updated',
  apiMirrorConfirmWarning: 'Account access and refresh tokens will be sent to {origin}. Trust this custom HTTPS mirror?',
  apiMirrorConfirmAction: 'Trust & save',
  apiBlocked403: 'API host returned a non-JSON HTTP 403 block page. Check your network or configure an API mirror in Settings.',
  tu7000HevcConfirmTitle: 'Samsung TU7000 HEVC/HDR Warning',
  tu7000HevcConfirmWarning: 'Samsung TU7000 may freeze on HEVC Main10 / HDR streams (4K H.264/AVC works without enabling this). Enable anyway?',
  tu7000HevcConfirmAction: 'Enable anyway',
  playerHevcFallbackNotice: 'Skipped HEVC Main10 on this TV — switched to safe AVC stream ({quality})',
  playerHevcBlockedError: 'Only HEVC Main10 streams are available, which can freeze this TV. Disable HEVC/HDR in settings.',
  playerHevcConfirmAgain: 'Samsung TU7000 may freeze on HEVC/HDR — press OK again to confirm',

  liveBrokenLevelFallback: 'Some stream quality is unavailable — switched to fallback stream',

  comments: 'Comments',
  commentsEmpty: 'No comments yet',
  commentsError: 'Failed to load comments',
  commentsHint: '↑ / ↓ — scroll   Back — close',
  voteLike: 'Like',
  voteDislike: 'Dislike',
  voteRecorded: 'Vote recorded',
  voteAlreadyVoted: 'You have already voted',
  voteFailed: 'Failed to submit vote',
  randomEpisode: 'Random episode',
  allSubtitles: 'Any',
  hideAnime: 'Hide anime',
  clearHistory: 'Remove from history',
  clearHistoryConfirm: 'Remove "{title}" from watch history?',
  clearHistoryMedia: 'Remove episode only',
  clearHistoryAll: 'Remove entire title',
  clearSeasonHistory: 'Clear season history',
  clearSeasonHistoryConfirm: 'Clear watch history for Season {season}?',
  unlinkAndLogout: 'Unlink device & logout',
  menuSections: 'Menu sections',
  menuSectionsHint: 'Home, Settings, and Profile are always visible.',
  showActorPortraits: 'Actor portraits',

  enableIntroSkip: 'Skip intros (IntroDB)',
  enableIntroSkipDesc: 'Contacts api.introdb.app with IMDb ID, season, and episode',
  autoSkipIntro: 'Auto-skip intro',
  showEpisodeSchedule: 'Episode schedule (TVMaze)',
  showEpisodeScheduleDesc: 'Contacts api.tvmaze.com with IMDb ID',
  disableExternalMetadata: 'Disable external services & clear cache',
  disableExternalMetadataDesc: 'Turns off TVMaze and IntroDB and clears only their caches',
  externalMetadataDisabled: 'External services disabled and caches cleared',
  skipIntro: 'Skip intro (OK)',
  skipRecap: 'Skip recap (OK)',
  skipOutroNext: 'Next episode (OK)',
  skipOutroCredits: 'Skip credits (OK)',
  introSkipped: 'Intro skipped',
  nextEpisodeSchedule: 'Next episode: S{season}E{episode} — {date} ({when})',
  scheduleToday: 'Today',
  scheduleTomorrow: 'Tomorrow',
  scheduleInDays: 'in {days}d',
  upcomingInSeason: 'Upcoming in Season {season}',
  episodeNotAiredYet: 'Episode airs on {date}',

  playerStageConnecting: 'Connecting to server…',
  playerStagePreparing: 'Preparing stream…',
  playerStageBuffering: 'Buffering {percent}%',
  playerStageResuming: 'Resuming at {time}…',
  playerDeadCdnSwitch: 'Server "{current}" is not responding — switch to "{suggested}" (OK)',
  playerDeadCdnOpenSettings: 'Server "{current}" is not responding — open server settings (OK)',
  playerDeadCdnHint: '5 · Choose another server · Back — exit',
  playerEngineAvplayHint: 'Best format & multi-audio compatibility',
  playerEngineMseHint: 'Faster startup on classic HLS',
  playerResumeRequired: 'Playback paused in background. Press OK to resume.',
  playerResumeBookmarkPreserved: 'Saved position ({time}) preserved.',
  playerSubtitleTimeout: 'Subtitle loading timed out. Try again.',
  settingsSaveFailed: 'Failed to save setting. Please try again.',
  unlinkFailedMessage: 'Could not confirm device unlink on the server. The device may remain linked.',
  retryUnlink: 'Retry unlink',
  signOutLocallyOnly: 'Sign out locally only',
  storageQuotaWarning: 'Storage is full — session will remain active until restart.',
}

const ru: Translations = {
  appName: 'KinoWatch',
  loading: 'Загрузка...',
  loadingContent: 'Загрузка контента...',

  menuHome: 'Главная',
  menuSearch: 'Поиск',
  menuContinue: 'Продолжить',
  menuNewEpisodes: 'Новые эпизоды',
  menuWatching: 'Я смотрю',
  menuBookmarks: 'Закладки',
  menuCollections: 'Подборки',
  menuHistory: 'История',
  menuMovies: 'Фильмы',
  menuSeries: 'Сериалы',
  menuConcerts: 'Концерты',
  menu3D: '3D',
  menuDocs: 'Документальные',
  menuTvShows: 'ТВ-шоу',
  menuLiveTV: 'Прямой эфир',
  menuSettings: 'Настройки',
  menuProfile: 'Профиль',

  categoryMovies: 'Фильмы',
  categorySeries: 'Сериалы',
  categoryConcerts: 'Концерты',
  category3D: '3D',
  categoryDocs: 'Документальные',
  categoryTvShows: 'ТВ-шоу',
  categoryContinueWatching: 'Продолжить просмотр',

  popularMovies: 'Популярные фильмы',
  newMovies: 'Новые фильмы',
  popularSeries: 'Популярные сериалы',
  newSeries: 'Новые сериалы',
  newConcerts: 'Новые концерты',
  new3D: 'Новое 3D',
  newDocs: 'Новые документальные',
  newDocuseries: 'Новые докусериалы',
  newTvShows: 'Новые ТВ-шоу',

  searchPlaceholder: 'Поиск...',
  searchHint: 'Введите запрос',
  searchNoResults: 'Ничего не найдено',
  searchResults: 'Результаты поиска',

  play: 'Смотреть',
  startWatching: 'Начать просмотр',
  allWatched: 'Всё просмотрено',
  seasons: 'Сезоны',
  season: 'Сезон',
  episode: 'Серия',
  episodes: 'Серии',
  videoVersion: 'Версия',
  videoVersions: 'Версии',
  versionUnavailableNotice: 'Выбранная версия больше недоступна. Подтвердите запуск доступной версии.',
  previousEpisode: 'Предыдущая',
  nextEpisode: 'Следующая',
  toggleWatchedHint: 'Зелёная — отметить просмотренным',
  markWatched: 'Отметить просмотр',
  markUnwatched: 'Снять отметку просмотра',
  director: 'Режиссёр',
  cast: 'В ролях',
  country: 'Страна',
  fullInfo: 'Полная информация',
  backToSummary: 'К основному экрану',
  synopsis: 'Описание',
  hourShort: 'ч',
  minuteShort: 'мин',
  secondShort: 'сек',
  typeMovie: 'Фильм',
  typeSeries: 'Сериал',
  typeDocumentary: 'Документальный фильм',
  typeDocuseries: 'Документальный сериал',
  typeTvShow: 'ТВ-шоу',
  typeConcert: 'Концерт',
  type3D: '3D',

  settings: 'Настройки',
  clientSettings: 'Воспроизведение',
  localSettings: 'Приложение',
  support4k: 'Поддержка 4K',
  supportHevc: 'HEVC/H.265',
  supportHdr: 'HDR',
  supportSsl: 'SSL/HTTPS',
  mixedPlaylist: 'Смешанный плейлист',
  server: 'Сервер',
  streaming: 'Тип потока',
  language: 'Язык',
  on: 'Вкл',
  off: 'Выкл',
  notSelected: 'Не выбрано',
  saving: 'Сохранение...',

  profile: 'Профиль',
  subscription: 'Подписка',
  subscriptionActive: 'Активна',
  subscriptionInactive: 'Неактивна',
  expires: 'Истекает',
  daysLeft: 'дней осталось',
  logout: 'Выйти',
  confirmLogout: 'Выйти из аккаунта?',

  authTitle: 'Вход',
  authInstructions: 'Для входа перейдите на:',
  authVisit: 'kino.watch/device',
  authEnterCode: 'Введите код:',
  authWaiting: 'Ожидание авторизации...',
  authCodeExpired: 'Код истёк. Нажмите OK, чтобы получить новый.',
  authStartFailed: 'Не удалось получить код активации. Нажмите OK для повтора.',
  authFailed: 'Ошибка авторизации. Нажмите OK для повтора.',

  errorLoading: 'Ошибка загрузки',
  errorNoItems: 'Ничего не найдено',
  retry: 'Повторить',
  cancel: 'Отмена',
  startupNetworkError: 'Нет подключения к сети. Проверьте соединение и повторите попытку.',
  noSeasonsAvailable: 'Сезоны недоступны',
  newEpisodesCount: 'новых',

  loadingMore: 'Загрузка...',
  loadMore: 'Загрузить ещё',

  quality: 'Качество видео',
  qualityAuto: 'Авто (лучшее)',
  quality4k: '4K (2160p)',
  quality1080p: 'Full HD (1080p)',
  quality720p: 'HD (720p)',
  quality480p: 'SD (480p)',

  audio: 'Озвучка',
  subtitles: 'Субтитры',
  subtitlesOff: 'Выкл',
  original: 'Оригинал',

  player: 'Плеер',
  playerNative: 'Нативный (Samsung AVPlay)',
  playerBuiltin: 'Встроенный (MSE / hls.js)',
  pause: 'Пауза',
  playerLoadingVideo: 'Загрузка видео…',
  playerSettingError: 'Не удалось применить настройку',
  playerNoStreamUrl: 'Нет доступной ссылки для воспроизведения',
  playerTryingAltFormat: 'Проверка другого формата потока…',
  playerAvplayError: 'Ошибка AVPlay',
  playerReconnecting: 'Соединение прервалось. Повтор {attempt} из {total}…',
  playerAvplayUnavailable: 'Samsung AVPlay недоступен. Запустите установленное приложение на телевизоре.',
  playerLiveSeekUnavailable: 'Перемотка прямого эфира недоступна',
  playerNoQualityUrl: 'Нет ссылки для выбранного качества',
  playerTrackUnavailable: 'Эта дорожка недоступна в текущем потоке',
  playerLoadingSubtitles: 'Загрузка субтитров…',
  playerNoOptions: 'Нет доступных вариантов',
  playerRetryOrBack: 'Нажмите OK для повтора или «Назад» для выхода.',
  playerRemoteHelp: '← / → · 10 сек.   ↑ · настройки   OK · пауза   Назад · выход',
  playerEndsAt: 'Закончится в {time}',
  playbackStartFailed: 'Не удалось запустить воспроизведение',
  exitPlayer: 'Выйти из плеера',
  liveRefresh: 'Обновить эфир',
  liveChannels: 'Каналы',
  livePreviousChannel: 'Предыдущий канал',
  liveEngine: 'Движок',
  liveChannelUnavailable: 'Поток канала недоступен',
  liveSwitchingEngine: 'Переключение движка на {engine}…',
  liveRemoteHelp: 'CH+/CH− · каналы   0 · пред.   OK · список   ↑ · управление   Назад · выход',
  liveStalled: 'Эфир завис. Переподключение…',
  liveStreamEnded: 'Трансляция прервалась. Переподключение…',

  addToBookmarks: 'Добавить в закладки',
  removeFromBookmarks: 'Удалить из закладок',
  createFolder: 'Создать папку',
  deleteFolder: 'Удалить папку',
  deleteFolderHint: 'Красная — Удалить папку',
  newFolderName: 'Новая папка',
  confirmDelete: 'Удалить эту папку?',
  collectionsShuffle: 'Перемешать',
  collectionsPageDown: 'Страница вниз',
  collectionsJumpTop: 'В начало',
  collectionsSortAz: 'А–Я',
  bookmarkAdded: 'Добавлено в закладки',
  bookmarkRemoved: 'Удалено из закладок',

  similar: 'Похожее',
  seeAll: 'Смотреть все',
  trailer: 'Трейлер',

  addToWatchlist: 'Буду смотреть',
  removeFromWatchlist: 'Убрать из списка',

  genre: 'Жанр',
  allGenres: 'Все жанры',
  allCountries: 'Все страны',
  allTypes: 'Все типы',
  type: 'Тип',
  sort: 'Сортировка',
  sortNewest: 'Новинки',
  sortRating: 'Рейтинг',
  sortViews: 'Просмотры',
  sortYear: 'Год',
  sortTitle: 'Название',
  year: 'Год',
  allYears: 'Все годы',
  filter4k: 'Только 4K',
  allQualities: 'Любое качество',
  filterKp: 'Кинопоиск',
  filterImdb: 'IMDb',
  ratingAny: 'Любой',
  ratingFrom6: 'от 6',
  ratingFrom7: 'от 7',
  ratingFrom8: 'от 8',
  filterFinished: 'Статус',
  finishedAny: 'Все',
  finishedOnly: 'Завершённые',
  searchField: 'Искать в',
  searchFieldAny: 'Везде',
  searchFieldTitle: 'Название',
  searchFieldActor: 'Актёр',
  searchFieldDirector: 'Режиссёр',
  applyRecommendedSettings: 'Применить рекомендуемые настройки',
  recommendedSettingsApplied: 'Рекомендуемые настройки применены',

  showContinueWatching: 'Показывать «Продолжить просмотр» на главной',
  pinSideMenu: 'Не скрывать боковую панель',
  freshMovies: 'Свежие фильмы',
  freshSeries: 'Свежие сериалы',

  playerSettings: 'Вид и сервер',
  displayMode: 'Масштаб экрана',
  displayModeLetterbox: 'По размеру',
  displayModeFullscreen: 'Во весь экран',
  displayModeAuto: 'Авто',
  playerHevcHint: 'Может тормозить на Samsung TV',
  playerSettingsLoading: 'Загрузка настроек сервера…',
  playerSettingsLoadError: 'Ошибка загрузки настроек (повторить)',
  playerSettingsApplying: 'Применение настройки и перезапуск потока…',
  playerDisplayModeNextReload: 'применится при перезапуске',

  speedtest: 'Тест скорости серверов',
  speedtestTitle: 'Тест скорости CDN-серверов',
  speedtestTesting: 'Проверка…',
  speedtestWaiting: 'Ожидание…',
  speedtestError: 'Ошибка',
  speedtestFastest: 'Быстрейший',
  speedtestHint: 'OK — выбрать сервер   Назад — закрыть',
  speedtestRetest: 'Повторить тест',
  speedtestApplied: 'Выбран сервер: {server}',

  subtitleShiftMinus: 'Сдвиг: −0.5 с',
  subtitleShiftPlus: 'Сдвиг: +0.5 с',
  subtitleShiftReset: 'Сбросить сдвиг ({shift})',
  subtitleSize: 'Размер',
  subtitleSizeSmall: 'Мелкий',
  subtitleSizeMedium: 'Средний',
  subtitleSizeLarge: 'Крупный',
  subtitleSizeXlarge: 'Очень крупный',
  subtitleBg: 'Фон',
  subtitleBgTranslucent: 'Полупрозрачный',
  subtitleBgSolid: 'Сплошной',
  subtitleBgNone: 'Без фона',
  subtitlePos: 'Позиция',
  subtitlePosBottom: 'Стандартная',
  subtitlePosLower: 'Ниже',
  subtitlePosRaised: 'Выше',

  preferAc3: 'Приоритет AC-3 (ac3default=1)',
  apiMirror: 'Зеркало API',
  apiMirrorDefault: 'По умолчанию',
  apiMirrorActive: 'Активный хост: {host}',
  apiMirrorPlaceholder: 'https://api.example.com',
  apiMirrorSave: 'Сохранить зеркало',
  apiMirrorReset: 'Сбросить по умолчанию (api.service-kp.com)',
  apiMirrorInvalid: 'Введите корректный https:// URL без логина и пароля',
  apiMirrorSaved: 'Зеркало API сохранено',
  apiMirrorConfirmWarning: 'Токены аккаунта (access и refresh) будут отправляться на {origin}. Доверять этому HTTPS-зеркалу?',
  apiMirrorConfirmAction: 'Доверять и сохранить',
  apiBlocked403: 'Сервер API вернул страницу блокировки HTTP 403 (не JSON). Проверьте сеть или настройте зеркало API в настройках.',
  tu7000HevcConfirmTitle: 'Предупреждение для Samsung TU7000',
  tu7000HevcConfirmWarning: 'Samsung TU7000 может зависать на потоках HEVC Main10 / HDR (4K H.264/AVC работает и без этой опции). Всё равно включить?',
  tu7000HevcConfirmAction: 'Всё равно включить',
  playerHevcFallbackNotice: 'Поток HEVC Main10 пропущен на этом ТВ — выбран безопасный AVC ({quality})',
  playerHevcBlockedError: 'Доступен только поток HEVC Main10, способный повесить этот ТВ. Отключите HEVC/HDR в настройках.',
  playerHevcConfirmAgain: 'Samsung TU7000 может зависать на HEVC/HDR — нажмите OK ещё раз для подтверждения',

  liveBrokenLevelFallback: 'Часть качества недоступна — переключено на запасной поток',

  comments: 'Комментарии',
  commentsEmpty: 'Комментариев пока нет',
  commentsError: 'Не удалось загрузить комментарии',
  commentsHint: '↑ / ↓ — прокрутка   Назад — закрыть',
  voteLike: 'Нравится',
  voteDislike: 'Не нравится',
  voteRecorded: 'Голос учтён',
  voteAlreadyVoted: 'Вы уже голосовали',
  voteFailed: 'Не удалось отправить голос',
  randomEpisode: 'Случайная серия',
  allSubtitles: 'Любые',
  hideAnime: 'Скрывать аниме',
  clearHistory: 'Удалить из истории',
  clearHistoryConfirm: 'Удалить «{title}» из истории просмотров?',
  clearHistoryMedia: 'Удалить только серию',
  clearHistoryAll: 'Удалить всё из истории',
  clearSeasonHistory: 'Очистить историю сезона',
  clearSeasonHistoryConfirm: 'Очистить историю просмотров для сезона {season}?',
  unlinkAndLogout: 'Отвязать устройство и выйти',
  menuSections: 'Разделы меню',
  menuSectionsHint: 'Главная, Настройки и Профиль всегда отображаются.',
  showActorPortraits: 'Портреты актёров',

  enableIntroSkip: 'Пропуск заставок (IntroDB)',
  enableIntroSkipDesc: 'Отправляет IMDb ID, сезон и номер серии на api.introdb.app',
  autoSkipIntro: 'Автопропуск заставки',
  showEpisodeSchedule: 'Расписание серий (TVMaze)',
  showEpisodeScheduleDesc: 'Отправляет IMDb ID на api.tvmaze.com',
  disableExternalMetadata: 'Отключить внешние сервисы и очистить кэш',
  disableExternalMetadataDesc: 'Отключает TVMaze и IntroDB и очищает только их кэши',
  externalMetadataDisabled: 'Внешние сервисы отключены, кэши очищены',
  skipIntro: 'Пропустить заставку (OK)',
  skipRecap: 'Пропустить повтор (OK)',
  skipOutroNext: 'Следующая серия (OK)',
  skipOutroCredits: 'Пропустить титры (OK)',
  introSkipped: 'Заставка пропущена',
  nextEpisodeSchedule: 'Следующая серия: S{season}E{episode} — {date} ({when})',
  scheduleToday: 'Сегодня',
  scheduleTomorrow: 'Завтра',
  scheduleInDays: 'через {days} дн.',
  upcomingInSeason: 'Скоро в сезоне {season}',
  episodeNotAiredYet: 'Серия ещё не вышла ({date})',

  playerStageConnecting: 'Подключение к серверу…',
  playerStagePreparing: 'Подготовка потока…',
  playerStageBuffering: 'Буферизация {percent}%',
  playerStageResuming: 'Переход к {time}…',
  playerDeadCdnSwitch: 'Сервер «{current}» не отвечает — переключить на «{suggested}» (OK)',
  playerDeadCdnOpenSettings: 'Сервер «{current}» не отвечает — открыть выбор сервера (OK)',
  playerDeadCdnHint: '5 · Выбрать другой сервер · Назад — выход',
  playerEngineAvplayHint: 'Максимальная совместимость форматов и дорожек',
  playerEngineMseHint: 'Быстрый запуск на классическом HLS',
  playerResumeRequired: 'Воспроизведение остановлено в фоне. Нажмите OK для продолжения.',
  playerResumeBookmarkPreserved: 'Сохранённая позиция ({time}) не перезаписана.',
  playerSubtitleTimeout: 'Истекло время загрузки субтитров. Попробуйте снова.',
  settingsSaveFailed: 'Не удалось сохранить настройку. Попробуйте ещё раз.',
  unlinkFailedMessage: 'Не удалось подтвердить отвязку устройства на сервере. Устройство может остаться привязанным.',
  retryUnlink: 'Повторить отвязку',
  signOutLocallyOnly: 'Выйти только локально',
  storageQuotaWarning: 'Хранилище заполнено — сессия сохранится только до перезапуска.',
}

const de: Translations = {
  appName: 'KinoWatch',
  loading: 'Laden...',
  loadingContent: 'Inhalte werden geladen...',

  menuHome: 'Startseite',
  menuSearch: 'Suche',
  menuContinue: 'Fortsetzen',
  menuNewEpisodes: 'Neue Folgen',
  menuWatching: 'Ich schaue',
  menuBookmarks: 'Lesezeichen',
  menuCollections: 'Sammlungen',
  menuHistory: 'Verlauf',
  menuMovies: 'Filme',
  menuSeries: 'Serien',
  menuConcerts: 'Konzerte',
  menu3D: '3D',
  menuDocs: 'Dokus',
  menuTvShows: 'TV-Shows',
  menuLiveTV: 'Live TV',
  menuSettings: 'Einstellungen',
  menuProfile: 'Profil',

  categoryMovies: 'Filme',
  categorySeries: 'Serien',
  categoryConcerts: 'Konzerte',
  category3D: '3D',
  categoryDocs: 'Dokumentationen',
  categoryTvShows: 'TV-Shows',
  categoryContinueWatching: 'Weiterschauen',

  popularMovies: 'Beliebte Filme',
  newMovies: 'Neue Filme',
  popularSeries: 'Beliebte Serien',
  newSeries: 'Neue Serien',
  newConcerts: 'Neue Konzerte',
  new3D: 'Neues 3D',
  newDocs: 'Neue Dokumentationen',
  newDocuseries: 'Neue Doku-Serien',
  newTvShows: 'Neue TV-Shows',

  searchPlaceholder: 'Suchen...',
  searchHint: 'Suchbegriff eingeben',
  searchNoResults: 'Keine Ergebnisse gefunden',
  searchResults: 'Suchergebnisse',

  play: 'Abspielen',
  startWatching: 'Ansehen starten',
  allWatched: 'Alles gesehen',
  seasons: 'Staffeln',
  season: 'Staffel',
  episode: 'Folge',
  episodes: 'Folgen',
  videoVersion: 'Fassung',
  videoVersions: 'Fassungen',
  versionUnavailableNotice: 'Die ausgewählte Fassung ist nicht mehr verfügbar. Bitte Wiedergabe bestätigen.',
  previousEpisode: 'Vorherige',
  nextEpisode: 'Nächste',
  toggleWatchedHint: 'Grün — gesehen / ungesehen',
  markWatched: 'Als gesehen markieren',
  markUnwatched: 'Gesehen-Markierung entfernen',
  director: 'Regisseur',
  cast: 'Besetzung',
  country: 'Land',
  fullInfo: 'Vollständige Informationen',
  backToSummary: 'Zurück zur Übersicht',
  synopsis: 'Handlung',
  hourShort: 'Std.',
  minuteShort: 'Min.',
  secondShort: 'Sek.',
  typeMovie: 'Film',
  typeSeries: 'Serie',
  typeDocumentary: 'Dokumentarfilm',
  typeDocuseries: 'Dokuserie',
  typeTvShow: 'TV-Show',
  typeConcert: 'Konzert',
  type3D: '3D',

  settings: 'Einstellungen',
  clientSettings: 'Streaming',
  localSettings: 'Anwendung',
  support4k: '4K-Unterstützung',
  supportHevc: 'HEVC/H.265',
  supportHdr: 'HDR',
  supportSsl: 'SSL/HTTPS',
  mixedPlaylist: 'Gemischte Playlist',
  server: 'Server',
  streaming: 'Streaming',
  language: 'Sprache',
  on: 'An',
  off: 'Aus',
  notSelected: 'Nicht ausgewählt',
  saving: 'Speichern...',

  profile: 'Profil',
  subscription: 'Abonnement',
  subscriptionActive: 'Aktiv',
  subscriptionInactive: 'Inaktiv',
  expires: 'Läuft ab',
  daysLeft: 'Tage übrig',
  logout: 'Abmelden',
  confirmLogout: 'Möchten Sie sich wirklich abmelden?',

  authTitle: 'Anmelden',
  authInstructions: 'Zum Anmelden besuchen Sie:',
  authVisit: 'kino.watch/device',
  authEnterCode: 'Code eingeben:',
  authWaiting: 'Warte auf Autorisierung...',
  authCodeExpired: 'Code abgelaufen. Drücken Sie OK für einen neuen Code.',
  authStartFailed: 'Aktivierungscode konnte nicht geladen werden. OK zum Wiederholen drücken.',
  authFailed: 'Anmeldung fehlgeschlagen. OK zum Wiederholen drücken.',

  errorLoading: 'Laden fehlgeschlagen',
  errorNoItems: 'Keine Einträge gefunden',
  retry: 'Erneut versuchen',
  cancel: 'Abbrechen',
  startupNetworkError: 'Netzwerkfehler. Prüfen Sie Ihre Verbindung und versuchen Sie es erneut.',
  noSeasonsAvailable: 'Keine Staffeln verfügbar',
  newEpisodesCount: 'neu',

  loadingMore: 'Mehr laden...',
  loadMore: 'Mehr laden',

  quality: 'Videoqualität',
  qualityAuto: 'Auto (Beste)',
  quality4k: '4K (2160p)',
  quality1080p: 'Full HD (1080p)',
  quality720p: 'HD (720p)',
  quality480p: 'SD (480p)',

  audio: 'Audio',
  subtitles: 'Untertitel',
  subtitlesOff: 'Aus',
  original: 'Original',

  player: 'Player',
  playerNative: 'Nativ (Samsung AVPlay)',
  playerBuiltin: 'Eingebaut (MSE / hls.js)',
  pause: 'Pause',
  playerLoadingVideo: 'Video wird geladen…',
  playerSettingError: 'Einstellung konnte nicht angewendet werden',
  playerNoStreamUrl: 'Kein Wiedergabelink verfügbar',
  playerTryingAltFormat: 'Anderes Stream-Format wird geprüft…',
  playerAvplayError: 'AVPlay-Fehler',
  playerReconnecting: 'Verbindung unterbrochen. Versuch {attempt} von {total}…',
  playerAvplayUnavailable: 'Samsung AVPlay ist nicht verfügbar. Starten Sie die installierte App auf dem Fernseher.',
  playerLiveSeekUnavailable: 'Spulen ist im Live-Stream nicht verfügbar',
  playerNoQualityUrl: 'Kein Link für die gewählte Qualität',
  playerTrackUnavailable: 'Diese Tonspur ist im aktuellen Stream nicht verfügbar',
  playerLoadingSubtitles: 'Untertitel werden geladen…',
  playerNoOptions: 'Keine Optionen verfügbar',
  playerRetryOrBack: 'Drücken Sie OK zum Wiederholen oder Zurück zum Beenden.',
  playerRemoteHelp: '← / → · 10 Sek.   ↑ · Einstellungen   OK · Pause   Zurück · Beenden',
  playerEndsAt: 'Endet um {time}',
  playbackStartFailed: 'Wiedergabe konnte nicht gestartet werden',
  exitPlayer: 'Player verlassen',
  liveRefresh: 'Stream aktualisieren',
  liveChannels: 'Sender',
  livePreviousChannel: 'Vorheriger Sender',
  liveEngine: 'Engine',
  liveChannelUnavailable: 'Sender-Stream ist nicht verfügbar',
  liveSwitchingEngine: 'Wechsle Player-Engine zu {engine}…',
  liveRemoteHelp: 'CH+/CH− · Sender   0 · zurück   OK · Senderliste   ↑ · Steuerung   Zurück · Beenden',
  liveStalled: 'Live-Stream hängt. Verbinde neu…',
  liveStreamEnded: 'Live-Stream unterbrochen. Verbinde neu…',

  addToBookmarks: 'Zu Lesezeichen hinzufügen',
  removeFromBookmarks: 'Aus Lesezeichen entfernen',
  createFolder: 'Ordner erstellen',
  deleteFolder: 'Ordner löschen',
  deleteFolderHint: 'Rot — Ordner löschen',
  newFolderName: 'Neuer Ordner',
  confirmDelete: 'Diesen Ordner löschen?',
  collectionsShuffle: 'Mischen',
  collectionsPageDown: 'Seite nach unten',
  collectionsJumpTop: 'Nach oben',
  collectionsSortAz: 'A–Z',
  bookmarkAdded: 'Zu Lesezeichen hinzugefügt',
  bookmarkRemoved: 'Aus Lesezeichen entfernt',

  similar: 'Ähnlich',
  seeAll: 'Alle anzeigen',
  trailer: 'Trailer',

  addToWatchlist: 'Merkliste',
  removeFromWatchlist: 'Von Merkliste entfernen',

  genre: 'Genre',
  allGenres: 'Alle Genres',
  allCountries: 'Alle Länder',
  allTypes: 'Alle Typen',
  type: 'Typ',
  sort: 'Sortierung',
  sortNewest: 'Neueste',
  sortRating: 'Bewertung',
  sortViews: 'Aufrufe',
  sortYear: 'Jahr',
  sortTitle: 'Titel',
  year: 'Jahr',
  allYears: 'Alle Jahre',
  filter4k: 'Nur 4K',
  allQualities: 'Alle Qualitäten',
  filterKp: 'Kinopoisk',
  filterImdb: 'IMDb',
  ratingAny: 'Beliebig',
  ratingFrom6: 'ab 6',
  ratingFrom7: 'ab 7',
  ratingFrom8: 'ab 8',
  filterFinished: 'Status',
  finishedAny: 'Alle',
  finishedOnly: 'Abgeschlossen',
  searchField: 'Suchen in',
  searchFieldAny: 'Überall',
  searchFieldTitle: 'Titel',
  searchFieldActor: 'Schauspieler',
  searchFieldDirector: 'Regisseur',
  applyRecommendedSettings: 'Empfohlene Geräteeinstellungen anwenden',
  recommendedSettingsApplied: 'Empfohlene Einstellungen angewendet',

  showContinueWatching: '„Weiterschauen“ auf Startseite anzeigen',
  pinSideMenu: 'Seitenmenü ausgeklappt lassen',
  freshMovies: 'Frische Filme',
  freshSeries: 'Frische Serien',

  playerSettings: 'Bild & Server',
  displayMode: 'Bildformat',
  displayModeLetterbox: 'Anpassen',
  displayModeFullscreen: 'Vollbild',
  displayModeAuto: 'Auto',
  playerHevcHint: 'Kann auf Samsung TV ruckeln oder hängen',
  playerSettingsLoading: 'Servereinstellungen werden geladen…',
  playerSettingsLoadError: 'Servereinstellungen fehlgeschlagen (erneut)',
  playerSettingsApplying: 'Einstellung wird angewendet und Stream neu geladen…',
  playerDisplayModeNextReload: 'wird beim Neuladen aktiv',

  speedtest: 'Server-Geschwindigkeitstest',
  speedtestTitle: 'CDN-Server-Geschwindigkeitstest',
  speedtestTesting: 'Wird getestet…',
  speedtestWaiting: 'Wartet…',
  speedtestError: 'Fehler',
  speedtestFastest: 'Schnellster',
  speedtestHint: 'OK — Server wählen   Zurück — schließen',
  speedtestRetest: 'Test wiederholen',
  speedtestApplied: 'Server ausgewählt: {server}',

  subtitleShiftMinus: 'Versatz: −0.5 s',
  subtitleShiftPlus: 'Versatz: +0.5 s',
  subtitleShiftReset: 'Versatz zurücksetzen ({shift})',
  subtitleSize: 'Größe',
  subtitleSizeSmall: 'Klein',
  subtitleSizeMedium: 'Mittel',
  subtitleSizeLarge: 'Groß',
  subtitleSizeXlarge: 'Sehr groß',
  subtitleBg: 'Hintergrund',
  subtitleBgTranslucent: 'Halbtransparent',
  subtitleBgSolid: 'Undurchsichtig',
  subtitleBgNone: 'Keiner',
  subtitlePos: 'Position',
  subtitlePosBottom: 'Standard',
  subtitlePosLower: 'Tiefer',
  subtitlePosRaised: 'Höher',

  preferAc3: 'AC-3 bevorzugen (ac3default=1)',
  apiMirror: 'API-Mirror',
  apiMirrorDefault: 'Standard',
  apiMirrorActive: 'Aktiver Host: {host}',
  apiMirrorPlaceholder: 'https://api.example.com',
  apiMirrorSave: 'Mirror speichern',
  apiMirrorReset: 'Auf Standard zurücksetzen (api.service-kp.com)',
  apiMirrorInvalid: 'Gültige https:// URL ohne Zugangsdaten eingeben',
  apiMirrorSaved: 'API-Mirror gespeichert',
  apiMirrorConfirmWarning: 'Konto-Tokens (Access und Refresh) werden an {origin} gesendet. Diesem HTTPS-Mirror vertrauen?',
  apiMirrorConfirmAction: 'Vertrauen & speichern',
  apiBlocked403: 'API-Host hat eine HTTP-403-Sperrseite (kein JSON) zurückgegeben. Prüfen Sie das Netzwerk oder konfigurieren Sie einen API-Mirror.',
  tu7000HevcConfirmTitle: 'Samsung TU7000 HEVC/HDR-Warnung',
  tu7000HevcConfirmWarning: 'Samsung TU7000 kann bei HEVC Main10 / HDR einfrieren (4K H.264/AVC funktioniert auch ohne). Trotzdem aktivieren?',
  tu7000HevcConfirmAction: 'Trotzdem aktivieren',
  playerHevcFallbackNotice: 'HEVC Main10 auf diesem TV übersprungen — sicherer AVC-Stream gewählt ({quality})',
  playerHevcBlockedError: 'Nur HEVC Main10 verfügbar, was diesen TV einfrieren kann. Deaktivieren Sie HEVC/HDR in den Einstellungen.',
  playerHevcConfirmAgain: 'Samsung TU7000 kann bei HEVC/HDR einfrieren — OK erneut drücken zum Bestätigen',

  liveBrokenLevelFallback: 'Einige Qualitätsstufen sind nicht verfügbar — Fallback-Stream aktiv',

  comments: 'Kommentare',
  commentsEmpty: 'Noch keine Kommentare',
  commentsError: 'Kommentare konnten nicht geladen werden',
  commentsHint: '↑ / ↓ — scrollen   Zurück — schließen',
  voteLike: 'Gefällt mir',
  voteDislike: 'Gefällt mir nicht',
  voteRecorded: 'Stimme gespeichert',
  voteAlreadyVoted: 'Sie haben bereits abgestimmt',
  voteFailed: 'Abstimmung fehlgeschlagen',
  randomEpisode: 'Zufällige Folge',
  allSubtitles: 'Alle',
  hideAnime: 'Anime ausblenden',
  clearHistory: 'Aus Verlauf entfernen',
  clearHistoryConfirm: '„{title}“ aus dem Verlauf entfernen?',
  clearHistoryMedia: 'Nur Folge entfernen',
  clearHistoryAll: 'Gesamten Eintrag entfernen',
  clearSeasonHistory: 'Staffel-Verlauf löschen',
  clearSeasonHistoryConfirm: 'Verlauf für Staffel {season} löschen?',
  unlinkAndLogout: 'Gerät trennen & abmelden',
  menuSections: 'Menübereiche',
  menuSectionsHint: 'Startseite, Einstellungen und Profil bleiben immer sichtbar.',
  showActorPortraits: 'Schauspieler-Porträts',

  enableIntroSkip: 'Intros überspringen (IntroDB)',
  enableIntroSkipDesc: 'Sendet IMDb-ID, Staffel und Folge an api.introdb.app',
  autoSkipIntro: 'Intro automatisch überspringen',
  showEpisodeSchedule: 'Folgenplan (TVMaze)',
  showEpisodeScheduleDesc: 'Sendet IMDb-ID an api.tvmaze.com',
  disableExternalMetadata: 'Externe Dienste deaktivieren & Cache leeren',
  disableExternalMetadataDesc: 'Deaktiviert TVMaze und IntroDB und leert nur deren Caches',
  externalMetadataDisabled: 'Externe Dienste deaktiviert und Caches geleert',
  skipIntro: 'Intro überspringen (OK)',
  skipRecap: 'Rückblick überspringen (OK)',
  skipOutroNext: 'Nächste Folge (OK)',
  skipOutroCredits: 'Abspann überspringen (OK)',
  introSkipped: 'Intro übersprungen',
  nextEpisodeSchedule: 'Nächste Folge: S{season}E{episode} — {date} ({when})',
  scheduleToday: 'Heute',
  scheduleTomorrow: 'Morgen',
  scheduleInDays: 'in {days} T.',
  upcomingInSeason: 'Demnächst in Staffel {season}',
  episodeNotAiredYet: 'Folge erscheint am {date}',

  playerStageConnecting: 'Verbinde mit Server…',
  playerStagePreparing: 'Stream wird vorbereitet…',
  playerStageBuffering: 'Puffern {percent}%',
  playerStageResuming: 'Fortsetzen ab {time}…',
  playerDeadCdnSwitch: 'Server „{current}“ antwortet nicht — zu „{suggested}“ wechseln (OK)',
  playerDeadCdnOpenSettings: 'Server „{current}“ antwortet nicht — Serverwahl öffnen (OK)',
  playerDeadCdnHint: '5 · Anderen Server wählen · Zurück — beenden',
  playerEngineAvplayHint: 'Beste Format- & Tonspur-Kompatibilität',
  playerEngineMseHint: 'Schnellerer Start bei klassischem HLS',
  playerResumeRequired: 'Wiedergabe im Hintergrund pausiert. OK zum Fortsetzen drücken.',
  playerResumeBookmarkPreserved: 'Gespeicherte Position ({time}) bleibt erhalten.',
  playerSubtitleTimeout: 'Zeitüberschreitung beim Laden der Untertitel. Erneut versuchen.',
  settingsSaveFailed: 'Einstellung konnte nicht gespeichert werden. Bitte erneut versuchen.',
  unlinkFailedMessage: 'Das Trennen des Geräts konnte auf dem Server nicht bestätigt werden. Das Gerät bleibt möglicherweise verknüpft.',
  retryUnlink: 'Erneut trennen',
  signOutLocallyOnly: 'Nur lokal abmelden',
  storageQuotaWarning: 'Speicher voll — Sitzung bleibt nur bis zum Neustart aktiv.',
}

const uk: Translations = {
  appName: 'KinoWatch',
  loading: 'Завантаження...',
  loadingContent: 'Завантаження вмісту...',

  menuHome: 'Головна',
  menuSearch: 'Пошук',
  menuContinue: 'Продовжити',
  menuNewEpisodes: 'Нові епізоди',
  menuWatching: 'Я дивлюся',
  menuBookmarks: 'Закладки',
  menuCollections: 'Добірки',
  menuHistory: 'Історія',
  menuMovies: 'Фільми',
  menuSeries: 'Серіали',
  menuConcerts: 'Концерти',
  menu3D: '3D',
  menuDocs: 'Документальні',
  menuTvShows: 'ТБ-шоу',
  menuLiveTV: 'Прямий ефір',
  menuSettings: 'Налаштування',
  menuProfile: 'Профіль',

  categoryMovies: 'Фільми',
  categorySeries: 'Серіали',
  categoryConcerts: 'Концерти',
  category3D: '3D',
  categoryDocs: 'Документальні',
  categoryTvShows: 'ТБ-шоу',
  categoryContinueWatching: 'Продовжити перегляд',

  popularMovies: 'Популярні фільми',
  newMovies: 'Нові фільми',
  popularSeries: 'Популярні серіали',
  newSeries: 'Нові серіали',
  newConcerts: 'Нові концерти',
  new3D: 'Нове 3D',
  newDocs: 'Нові документальні',
  newDocuseries: 'Нові докусеріали',
  newTvShows: 'Нові ТБ-шоу',

  searchPlaceholder: 'Пошук...',
  searchHint: 'Введіть запит',
  searchNoResults: 'Нічого не знайдено',
  searchResults: 'Результати пошуку',

  play: 'Дивитися',
  startWatching: 'Почати перегляд',
  allWatched: 'Усе переглянуто',
  seasons: 'Сезони',
  season: 'Сезон',
  episode: 'Серія',
  episodes: 'Серії',
  videoVersion: 'Версія',
  videoVersions: 'Версії',
  versionUnavailableNotice: 'Вибрана версія більше недоступна. Підтвердьте запуск доступної версії.',
  previousEpisode: 'Попередня',
  nextEpisode: 'Наступна',
  toggleWatchedHint: 'Зелена — позначити переглянутим',
  markWatched: 'Позначити перегляд',
  markUnwatched: 'Зняти позначку перегляду',
  director: 'Режисер',
  cast: 'У ролях',
  country: 'Країна',
  fullInfo: 'Повна інформація',
  backToSummary: 'До основного екрана',
  synopsis: 'Опис',
  hourShort: 'год',
  minuteShort: 'хв',
  secondShort: 'сек',
  typeMovie: 'Фільм',
  typeSeries: 'Серіал',
  typeDocumentary: 'Документальний фільм',
  typeDocuseries: 'Документальний серіал',
  typeTvShow: 'ТБ-шоу',
  typeConcert: 'Концерт',
  type3D: '3D',

  settings: 'Налаштування',
  clientSettings: 'Відтворення',
  localSettings: 'Застосунок',
  support4k: 'Підтримка 4K',
  supportHevc: 'HEVC/H.265',
  supportHdr: 'HDR',
  supportSsl: 'SSL/HTTPS',
  mixedPlaylist: 'Змішаний плейлист',
  server: 'Сервер',
  streaming: 'Тип потоку',
  language: 'Мова',
  on: 'Увімк',
  off: 'Вимк',
  notSelected: 'Не вибрано',
  saving: 'Збереження...',

  profile: 'Профіль',
  subscription: 'Підписка',
  subscriptionActive: 'Активна',
  subscriptionInactive: 'Неактивна',
  expires: 'Закінчується',
  daysLeft: 'днів залишилось',
  logout: 'Вийти',
  confirmLogout: 'Вийти з акаунта?',

  authTitle: 'Вхід',
  authInstructions: 'Для входу перейдіть на:',
  authVisit: 'kino.watch/device',
  authEnterCode: 'Введіть код:',
  authWaiting: 'Очікування авторизації...',
  authCodeExpired: 'Код закінчився. Натисніть OK, щоб отримати новий.',
  authStartFailed: 'Не вдалося отримати код активації. Натисніть OK для повтору.',
  authFailed: 'Помилка авторизації. Натисніть OK для повтору.',

  errorLoading: 'Помилка завантаження',
  errorNoItems: 'Нічого не знайдено',
  retry: 'Повторити',
  cancel: 'Скасувати',
  startupNetworkError: 'Немає підключення до мережі. Перевірте зʼєднання та спробуйте ще раз.',
  noSeasonsAvailable: 'Сезони недоступні',
  newEpisodesCount: 'нових',

  loadingMore: 'Завантаження...',
  loadMore: 'Завантажити ще',

  quality: 'Якість відео',
  qualityAuto: 'Авто (найкраща)',
  quality4k: '4K (2160p)',
  quality1080p: 'Full HD (1080p)',
  quality720p: 'HD (720p)',
  quality480p: 'SD (480p)',

  audio: 'Озвучення',
  subtitles: 'Субтитри',
  subtitlesOff: 'Вимк',
  original: 'Оригінал',

  player: 'Плеєр',
  playerNative: 'Нативний (Samsung AVPlay)',
  playerBuiltin: 'Вбудований (MSE / hls.js)',
  pause: 'Пауза',
  playerLoadingVideo: 'Завантаження відео…',
  playerSettingError: 'Не вдалося застосувати налаштування',
  playerNoStreamUrl: 'Немає доступного посилання для відтворення',
  playerTryingAltFormat: 'Перевірка іншого формату потоку…',
  playerAvplayError: 'Помилка AVPlay',
  playerReconnecting: 'Зʼєднання перервалося. Повтор {attempt} із {total}…',
  playerAvplayUnavailable: 'Samsung AVPlay недоступний. Запустіть встановлений застосунок на телевізорі.',
  playerLiveSeekUnavailable: 'Перемотування прямого ефіру недоступне',
  playerNoQualityUrl: 'Немає посилання для вибраної якості',
  playerTrackUnavailable: 'Ця доріжка недоступна в поточному потоці',
  playerLoadingSubtitles: 'Завантаження субтитрів…',
  playerNoOptions: 'Немає доступних варіантів',
  playerRetryOrBack: 'Натисніть OK для повтору або «Назад» для виходу.',
  playerRemoteHelp: '← / → · 10 сек.   ↑ · налаштування   OK · пауза   Назад · вихід',
  playerEndsAt: 'Закінчиться о {time}',
  playbackStartFailed: 'Не вдалося запустити відтворення',
  exitPlayer: 'Вийти з плеєра',
  liveRefresh: 'Оновити ефір',
  liveChannels: 'Канали',
  livePreviousChannel: 'Попередній канал',
  liveEngine: 'Рушій',
  liveChannelUnavailable: 'Потік каналу недоступний',
  liveSwitchingEngine: 'Перемикання рушія на {engine}…',
  liveRemoteHelp: 'CH+/CH− · канали   0 · попер.   OK · список   ↑ · керування   Назад · вихід',
  liveStalled: 'Ефір завис. Перепідключення…',
  liveStreamEnded: 'Трансляцію перервано. Перепідключення…',

  addToBookmarks: 'Додати до закладок',
  removeFromBookmarks: 'Видалити із закладок',
  createFolder: 'Створити теку',
  deleteFolder: 'Видалити теку',
  deleteFolderHint: 'Червона — Видалити теку',
  newFolderName: 'Нова тека',
  confirmDelete: 'Видалити цю теку?',
  collectionsShuffle: 'Перемішати',
  collectionsPageDown: 'Сторінка вниз',
  collectionsJumpTop: 'На початок',
  collectionsSortAz: 'А–Я',
  bookmarkAdded: 'Додано до закладок',
  bookmarkRemoved: 'Видалено із закладок',

  similar: 'Схоже',
  seeAll: 'Дивитися все',
  trailer: 'Трейлер',

  addToWatchlist: 'Буду дивитися',
  removeFromWatchlist: 'Прибрати зі списку',

  genre: 'Жанр',
  allGenres: 'Усі жанри',
  allCountries: 'Усі країни',
  allTypes: 'Усі типи',
  type: 'Тип',
  sort: 'Сортування',
  sortNewest: 'Новинки',
  sortRating: 'Рейтинг',
  sortViews: 'Перегляди',
  sortYear: 'Рік',
  sortTitle: 'Назва',
  year: 'Рік',
  allYears: 'Усі роки',
  filter4k: 'Лише 4K',
  allQualities: 'Будь-яка якість',
  filterKp: 'Кінопошук',
  filterImdb: 'IMDb',
  ratingAny: 'Будь-який',
  ratingFrom6: 'від 6',
  ratingFrom7: 'від 7',
  ratingFrom8: 'від 8',
  filterFinished: 'Статус',
  finishedAny: 'Усі',
  finishedOnly: 'Завершені',
  searchField: 'Шукати в',
  searchFieldAny: 'Скрізь',
  searchFieldTitle: 'Назва',
  searchFieldActor: 'Актор',
  searchFieldDirector: 'Режисер',
  applyRecommendedSettings: 'Застосувати рекомендовані налаштування',
  recommendedSettingsApplied: 'Рекомендовані налаштування застосовано',

  showContinueWatching: 'Показувати «Продовжити перегляд» на головній',
  pinSideMenu: 'Не ховати бічну панель',
  freshMovies: 'Свіжі фільми',
  freshSeries: 'Свіжі серіали',

  playerSettings: 'Вид і сервер',
  displayMode: 'Масштаб екрана',
  displayModeLetterbox: 'За розміром',
  displayModeFullscreen: 'На весь екран',
  displayModeAuto: 'Авто',
  playerHevcHint: 'Може гальмувати на Samsung TV',
  playerSettingsLoading: 'Завантаження налаштувань сервера…',
  playerSettingsLoadError: 'Помилка завантаження налаштувань (повторити)',
  playerSettingsApplying: 'Застосування налаштування та перезапуск потоку…',
  playerDisplayModeNextReload: 'застосується при перезапуску',

  speedtest: 'Тест швидкості серверів',
  speedtestTitle: 'Тест швидкості CDN-серверів',
  speedtestTesting: 'Перевірка…',
  speedtestWaiting: 'Очікування…',
  speedtestError: 'Помилка',
  speedtestFastest: 'Найшвидший',
  speedtestHint: 'OK — вибрати сервер   Назад — закрити',
  speedtestRetest: 'Повторити тест',
  speedtestApplied: 'Вибрано сервер: {server}',

  subtitleShiftMinus: 'Зсув: −0.5 с',
  subtitleShiftPlus: 'Зсув: +0.5 с',
  subtitleShiftReset: 'Скинути зсув ({shift})',
  subtitleSize: 'Розмір',
  subtitleSizeSmall: 'Малий',
  subtitleSizeMedium: 'Середній',
  subtitleSizeLarge: 'Великий',
  subtitleSizeXlarge: 'Дуже великий',
  subtitleBg: 'Фон',
  subtitleBgTranslucent: 'Напівпрозорий',
  subtitleBgSolid: 'Суцільний',
  subtitleBgNone: 'Без фону',
  subtitlePos: 'Позиція',
  subtitlePosBottom: 'Стандартна',
  subtitlePosLower: 'Нижче',
  subtitlePosRaised: 'Вище',

  preferAc3: 'Пріоритет AC-3 (ac3default=1)',
  apiMirror: 'Дзеркало API',
  apiMirrorDefault: 'За замовчуванням',
  apiMirrorActive: 'Активний хост: {host}',
  apiMirrorPlaceholder: 'https://api.example.com',
  apiMirrorSave: 'Зберегти дзеркало',
  apiMirrorReset: 'Скинути за замовчуванням (api.service-kp.com)',
  apiMirrorInvalid: 'Введіть коректний https:// URL без логіна й пароля',
  apiMirrorSaved: 'Дзеркало API збережено',
  apiMirrorConfirmWarning: 'Токени акаунта (access і refresh) надсилатимуться на {origin}. Довіряти цьому HTTPS-дзеркалу?',
  apiMirrorConfirmAction: 'Довіряти й зберегти',
  apiBlocked403: 'Сервер API повернув сторінку блокування HTTP 403 (не JSON). Перевірте мережу або налаштуйте дзеркало API в налаштуваннях.',
  tu7000HevcConfirmTitle: 'Попередження для Samsung TU7000',
  tu7000HevcConfirmWarning: 'Samsung TU7000 може зависати на потоках HEVC Main10 / HDR (4K H.264/AVC працює і без цієї опції). Усе одно увімкнути?',
  tu7000HevcConfirmAction: 'Усе одно увімкнути',
  playerHevcFallbackNotice: 'Потік HEVC Main10 пропущено на цьому ТБ — обрано безпечний AVC ({quality})',
  playerHevcBlockedError: 'Доступний лише потік HEVC Main10, що може підвісити цей ТБ. Вимкніть HEVC/HDR у налаштуваннях.',
  playerHevcConfirmAgain: 'Samsung TU7000 може зависати на HEVC/HDR — натисніть OK ще раз для підтвердження',

  liveBrokenLevelFallback: 'Частина якості недоступна — перемкнено на запасний потік',

  comments: 'Коментарі',
  commentsEmpty: 'Коментарів поки немає',
  commentsError: 'Не вдалося завантажити коментарі',
  commentsHint: '↑ / ↓ — прокрутка   Назад — закрити',
  voteLike: 'Подобається',
  voteDislike: 'Не подобається',
  voteRecorded: 'Голос враховано',
  voteAlreadyVoted: 'Ви вже голосували',
  voteFailed: 'Не вдалося надіслати голос',
  randomEpisode: 'Випадкова серія',
  allSubtitles: 'Будь-які',
  hideAnime: 'Приховувати аніме',
  clearHistory: 'Видалити з історії',
  clearHistoryConfirm: 'Видалити «{title}» з історії переглядів?',
  clearHistoryMedia: 'Видалити лише серію',
  clearHistoryAll: 'Видалити все з історії',
  clearSeasonHistory: 'Очистити історію сезону',
  clearSeasonHistoryConfirm: 'Очистити історію переглядів для сезону {season}?',
  unlinkAndLogout: 'Відвʼязати пристрій і вийти',
  menuSections: 'Розділи меню',
  menuSectionsHint: 'Головна, Налаштування та Профіль завжди відображаються.',
  showActorPortraits: 'Портрети акторів',

  enableIntroSkip: 'Пропуск заставок (IntroDB)',
  enableIntroSkipDesc: 'Надсилає IMDb ID, сезон і номер серії на api.introdb.app',
  autoSkipIntro: 'Автопропуск заставки',
  showEpisodeSchedule: 'Розклад серій (TVMaze)',
  showEpisodeScheduleDesc: 'Надсилає IMDb ID на api.tvmaze.com',
  disableExternalMetadata: 'Вимкнути зовнішні сервіси й очистити кеш',
  disableExternalMetadataDesc: 'Вимикає TVMaze та IntroDB й очищає лише їхні кеші',
  externalMetadataDisabled: 'Зовнішні сервіси вимкнено, кеші очищено',
  skipIntro: 'Пропустити заставку (OK)',
  skipRecap: 'Пропустити повтор (OK)',
  skipOutroNext: 'Наступна серія (OK)',
  skipOutroCredits: 'Пропустити титри (OK)',
  introSkipped: 'Заставку пропущено',
  nextEpisodeSchedule: 'Наступна серія: S{season}E{episode} — {date} ({when})',
  scheduleToday: 'Сьогодні',
  scheduleTomorrow: 'Завтра',
  scheduleInDays: 'через {days} дн.',
  upcomingInSeason: 'Незабаром у сезоні {season}',
  episodeNotAiredYet: 'Серія ще не вийшла ({date})',

  playerStageConnecting: 'Підключення до сервера…',
  playerStagePreparing: 'Підготовка потоку…',
  playerStageBuffering: 'Буферизація {percent}%',
  playerStageResuming: 'Перехід до {time}…',
  playerDeadCdnSwitch: 'Сервер «{current}» не відповідає — перемкнути на «{suggested}» (OK)',
  playerDeadCdnOpenSettings: 'Сервер «{current}» не відповідає — відкрити вибір сервера (OK)',
  playerDeadCdnHint: '5 · Вибрати інший сервер · Назад — вихід',
  playerEngineAvplayHint: 'Максимальна сумісність форматів і доріжок',
  playerEngineMseHint: 'Швидкий запуск на класичному HLS',
  playerResumeRequired: 'Відтворення зупинено у фоні. Натисніть OK для продовження.',
  playerResumeBookmarkPreserved: 'Збережену позицію ({time}) не перезаписано.',
  playerSubtitleTimeout: 'Час завантаження субтитрів вичерпано. Спробуйте ще раз.',
  settingsSaveFailed: 'Не вдалося зберегти налаштування. Спробуйте ще раз.',
  unlinkFailedMessage: 'Не вдалося підтвердити відвʼязку пристрою на сервері. Пристрій може залишитися привʼязаним.',
  retryUnlink: 'Повторити відвʼязку',
  signOutLocallyOnly: 'Вийти лише локально',
  storageQuotaWarning: 'Сховище заповнено — сесія збережеться лише до перезапуску.',
}

export const translations: Record<Language, Translations> = { en, ru, uk, de }

export function getTranslations(lang: Language): Translations {
  return translations[lang] || translations.en
}

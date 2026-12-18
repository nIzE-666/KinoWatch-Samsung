import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { getMediaLinks } from '../api/kinopub'
import {
  filterSafeVideoFiles,
  getAvailableQualities,
  withHlsAudioIndex
} from '../platform/media'
import { canUseVodMseHls } from '../player/mseHls'
import { isHevcMain10UnsafeModel, setScreensaver } from '../platform/tizen'
import { safeHostname } from '../tizen/avplay'
import { withAc3Default } from '../tizen/streamCandidates'
import { playerDiagnostic, probeManifest } from '../tizen/diagnostics'
import { getLocalSettings } from '../storage'
import { useI18n } from '../i18n'
import { PlayerScreen, type PlayerProps } from './PlayerScreen'
import { SamsungPlayerScreen, type HtmlMp4FallbackRequest } from './SamsungPlayerScreen'
import { SamsungLivePlayerScreen } from './SamsungLivePlayerScreen'

/** MP4 seek blocks AVPlay on the tested TV. Prefer HLS in AVPlay; use HTML video for MP4-only streams or after HLS fallback. */
export function SamsungPlaybackScreen(props: PlayerProps) {
  const { t } = useI18n()
  const unsafeHevcModel = typeof isHevcMain10UnsafeModel === 'function' && isHevcMain10UnsafeModel()
  const safeFiles = props.files?.length ? filterSafeVideoFiles(props.files, unsafeHevcModel) : (props.files || [])
  const routingFiles = safeFiles.length > 0 ? safeFiles : (props.files || [])
  const quality = props.initialQuality || getAvailableQualities(routingFiles)[0]
  const selectedFile = routingFiles.find(file => file.quality === quality)
    || (routingFiles.length === 1 ? routingFiles[0] : undefined)
  const requestedType = props.streamingType?.trim().toLowerCase()
  const isConfirmedHlsUrl = (u?: string) => Boolean(u && /\.m3u8(?:\?|$|#)/i.test(u))
  const isExplicitHlsType = requestedType === 'hls' || requestedType === 'hls4' || requestedType === 'hls2'
  // If file metadata exists, ONLY trust its explicit url.http field as an MP4 source.
  // Without file metadata (e.g. trailers), reject explicit HLS types and confirmed .m3u8 URLs
  // so an HLS4 fallback or opaque HLS4 URL is never routed into HTML MP4 playback.
  const mp4 = selectedFile
    ? (selectedFile.url.http || '')
    : (isExplicitHlsType || isConfirmedHlsUrl(props.url) ? '' : (props.url || ''))
  let nativeHlsUrl = ''
  let nativeStreamingType = props.streamingType
  let selectedFromClassicHlsField = false
  if (requestedType === 'http' && mp4) {
    // Explicit HTTP MP4 preference routes directly to HTML <video> without entering AVPlay.
    nativeHlsUrl = ''
  } else if (selectedFile) {
    if (requestedType === 'hls4' && selectedFile.url.hls4) {
      nativeHlsUrl = selectedFile.url.hls4
      nativeStreamingType = 'hls4'
    } else if (requestedType === 'hls2' && selectedFile.url.hls2) {
      nativeHlsUrl = selectedFile.url.hls2
      nativeStreamingType = 'hls2'
    } else if (selectedFile.url.hls) {
      nativeHlsUrl = selectedFile.url.hls
      nativeStreamingType = 'hls'
      selectedFromClassicHlsField = true
    } else if (selectedFile.url.hls4) {
      nativeHlsUrl = selectedFile.url.hls4
      nativeStreamingType = 'hls4'
    } else if (selectedFile.url.hls2) {
      nativeHlsUrl = selectedFile.url.hls2
      nativeStreamingType = 'hls2'
    }
  } else if (isExplicitHlsType || isConfirmedHlsUrl(props.url)) {
    nativeHlsUrl = props.url
    if (requestedType === 'http') {
      nativeStreamingType = undefined
    }
  }
  const [htmlMp4Fallback, setHtmlMp4Fallback] = useState<HtmlMp4FallbackRequest | null>(null)
  const [restart, setRestart] = useState<Partial<PlayerProps> & { count: number }>({ count: 0 })
  const [buffering, setBuffering] = useState(true)
  const attempts = useRef(0)
  const pausedByHiddenRef = useRef(false)
  const latest = useRef(props)
  latest.current = props
  const usingHtmlMp4 = Boolean(htmlMp4Fallback) || !nativeHlsUrl
  const effectiveQuality = restart.initialQuality || htmlMp4Fallback?.quality || quality
  const effectiveFiles = restart.files || htmlMp4Fallback?.files || props.files
  const source = restart.url || htmlMp4Fallback?.url || mp4
  const position = restart.startTime ?? htmlMp4Fallback?.startTime ?? props.startTime ?? 0
  const initialPaused = restart.count > 0
    ? Boolean(restart.initialPaused)
    : Boolean(htmlMp4Fallback?.paused ?? props.initialPaused)

  useEffect(() => {
    attempts.current = 0
    pausedByHiddenRef.current = false
    setHtmlMp4Fallback(null)
    setRestart({ count: 0 })
  }, [props.url, props.mediaId])

  useLayoutEffect(() => {
    if (props.isLive || !source || !usingHtmlMp4) return
    const video = document.querySelector('.player-video') as HTMLVideoElement | null
    if (!video) return
    const isHidden = () => Boolean(document.hidden || document.visibilityState === 'hidden')
    const initiallyReadyPaused = video.paused && video.readyState >= 2
    setBuffering(!initiallyReadyPaused)
    if (initiallyReadyPaused) setScreensaver(true)
    let active = true
    let timer = 0
    let firstTime = false
    let retryAbort: AbortController | null = null
    let retryGen = 0
    playerDiagnostic('html-load', { host: safeHostname(source), kind: 'mp4', resume: position })
    const hls = effectiveFiles?.find(file => file.quality === effectiveQuality)?.url.hls
    if (hls) void probeManifest(hls)
    const metadata = () => playerDiagnostic('html-metadata', { duration: Number.isFinite(video.duration) ? video.duration : 0 })
    const readyWhilePaused = () => {
      if (video.paused) {
        setBuffering(false)
        setScreensaver(true)
      }
    }
    const playing = () => {
      if (!isHidden()) pausedByHiddenRef.current = false
      setBuffering(false)
      setScreensaver(false)
      playerDiagnostic('html-playing', { resume: video.currentTime })
    }
    const pause = () => { setBuffering(false); setScreensaver(true) }
    const waiting = () => { setBuffering(true); playerDiagnostic('html-wait', { resume: video.currentTime }) }
    const time = () => {
      if (!firstTime && video.currentTime > 0) {
        firstTime = true
        playerDiagnostic('html-first-time', { resume: video.currentTime })
      }
    }
    const cancelPendingRetry = () => {
      retryGen += 1
      if (timer) {
        window.clearTimeout(timer)
        timer = 0
      }
      if (retryAbort) {
        retryAbort.abort()
        retryAbort = null
      }
    }
    const error = () => {
      setBuffering(false)
      playerDiagnostic('html-error', { code: video.error?.code || 0 })
      if (video.error?.code !== 2 || isHidden() || attempts.current >= 2 || timer || retryAbort) return
      attempts.current++
      const attemptGen = retryGen
      const resume = video.currentTime > 0 ? video.currentTime : position
      const wasPaused = video.paused || pausedByHiddenRef.current
      const currentSource = video.currentSrc || source
      const currentFiles = effectiveFiles || []
      const selected = currentFiles.find(file => file.url.http === currentSource)?.quality || effectiveQuality
      timer = window.setTimeout(async () => {
        timer = 0
        if (!active || retryGen !== attemptGen || isHidden()) return
        let files = currentFiles
        if (retryAbort) {
          retryAbort.abort()
          retryAbort = null
        }
        const reqAbort = new AbortController()
        retryAbort = reqAbort
        if (latest.current.mediaId) {
          try {
            const links = await getMediaLinks(latest.current.mediaId, { refresh: true, signal: reqAbort.signal })
            if (links.files.length) files = links.files
          } catch { /* retry the existing URL if API is temporarily unavailable */ }
        }
        if (retryAbort === reqAbort) retryAbort = null
        if (!active || reqAbort.signal.aborted || retryGen !== attemptGen || isHidden()) return
        const url = files.find(file => file.quality === selected)?.url.http || currentSource
        playerDiagnostic('html-reconnect', { resume, attempt: attempts.current })
        setRestart(previous => ({
          count: previous.count + 1,
          url,
          startTime: resume,
          files,
          initialQuality: selected,
          initialPaused: wasPaused || video.paused || pausedByHiddenRef.current
        }))
      }, attempts.current * 1500)
    }
    const hidden = () => {
      if (isHidden()) {
        pausedByHiddenRef.current = true
        cancelPendingRetry()
        video.pause()
      }
    }
    const listeners = {
      loadedmetadata: metadata,
      loadeddata: readyWhilePaused,
      canplay: readyWhilePaused,
      seeked: readyWhilePaused,
      playing,
      pause,
      waiting,
      timeupdate: time,
      error
    }
    for (const [name, handler] of Object.entries(listeners)) video.addEventListener(name, handler)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      active = false
      cancelPendingRetry()
      for (const [name, handler] of Object.entries(listeners)) video.removeEventListener(name, handler)
      document.removeEventListener('visibilitychange', hidden)
      setScreensaver(true)
    }
  }, [source, position, restart.count, effectiveFiles, effectiveQuality, usingHtmlMp4, props.isLive])

  if (props.isLive) {
    return (
      <SamsungLivePlayerScreen
        url={props.url}
        title={props.title}
        channelId={props.liveChannelId}
        currentTitle={props.liveCurrentTitle}
        channels={props.liveChannels}
        channelIndex={props.liveChannelIndex}
        onSelectChannel={props.onSelectLiveChannel}
        onBack={props.onBack}
      />
    )
  }

  // Prefer HLS (classic hls -> hls4 -> hls2 -> .m3u8 unless streamingType explicitly requests hls4/hls2)
  // in SamsungPlayerScreen (unified AVPlay + MSE hls.js) before HTML MP4 fallback.
  if (nativeHlsUrl && !htmlMp4Fallback) {
    const localSettings = getLocalSettings()
    const preferAc3 = Boolean(localSettings.preferAc3)
    const effectiveVodEngine = props.vodEngine ?? localSettings.playerType
    // Only rewrite classic HLS master-v1aN audio segment when confirmed classic 'hls' —
    // never mutate explicit 'hls4' or 'hls2' URLs (even if their filename contains master-v1a1.m3u8).
    const isClassicHlsCandidate = selectedFromClassicHlsField || nativeStreamingType === 'hls'
    const withAudio = isClassicHlsCandidate
      ? withHlsAudioIndex(nativeHlsUrl, props.initialAudioIndex || 0)
      : nativeHlsUrl
    // Never append ?ac3default=1 when starting on MSE (Chromium 69 MediaSource rejects AC-3 in SourceBuffer).
    // Only route to MSE when confirmed muxed classic HLS (selectedFile.url.hls or explicit streamingType === 'hls').
    // Never guess muxed classic HLS from filename alone (e.g. /hls4/master-v1a1.m3u8).
    const isConfirmedMuxedClassicHls = selectedFile
      ? selectedFromClassicHlsField
      : (nativeStreamingType === 'hls' && isConfirmedHlsUrl(withAudio))
    const willStartInMse = effectiveVodEngine === 'builtin'
      && isConfirmedMuxedClassicHls
      && canUseVodMseHls(withAudio)
    const resolvedNativeUrl = willStartInMse
      ? withAudio
      : withAc3Default(withAudio, preferAc3)
    return (
      <SamsungPlayerScreen
        {...props}
        url={resolvedNativeUrl}
        initialQuality={quality}
        streamingType={nativeStreamingType}
        vodEngine={effectiveVodEngine}
        onFallbackToHtmlMp4={(request) => {
          attempts.current = 0
          setRestart({ count: 0 })
          setHtmlMp4Fallback(request)
        }}
      />
    )
  }
  if (!source) return <SamsungPlayerScreen {...props} />
  return <>
    <PlayerScreen
      {...props}
      {...restart}
      key={`${source}:${restart.count}`}
      url={source}
      files={effectiveFiles}
      initialQuality={effectiveQuality}
      startTime={position}
      initialPaused={initialPaused}
      preferHttp
    />
    {buffering && <div class="samsung-buffer" role="status"><div class="spinner spinner-md" />{t.playerLoadingVideo}</div>}
  </>
}

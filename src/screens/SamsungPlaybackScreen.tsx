import { useEffect, useRef, useState } from 'preact/hooks'
import { getMediaLinks } from '../api/kinopub'
import { getAvailableQualities, hasHlsAudioSegment, withHlsAudioIndex } from '../platform/media'
import { canUseVodMseHls } from '../player/mseHls'
import { setScreensaver } from '../platform/tizen'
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
  const quality = props.initialQuality || getAvailableQualities(props.files)[0]
  const selectedFile = props.files?.find(file => file.quality === quality)
  const requestedType = props.streamingType?.trim().toLowerCase()
  const mp4 = selectedFile?.url.http
    || (/\.mp4(?:\?|$|#)/i.test(props.url) ? props.url : '')
  let nativeHlsUrl = ''
  let nativeStreamingType = props.streamingType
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
    } else if (selectedFile.url.hls4) {
      nativeHlsUrl = selectedFile.url.hls4
      nativeStreamingType = 'hls4'
    } else if (selectedFile.url.hls2) {
      nativeHlsUrl = selectedFile.url.hls2
      nativeStreamingType = 'hls2'
    }
  } else if (/\.m3u8(?:\?|$|#)/i.test(props.url)) {
    nativeHlsUrl = props.url
  }
  const [htmlMp4Fallback, setHtmlMp4Fallback] = useState<HtmlMp4FallbackRequest | null>(null)
  const [restart, setRestart] = useState<Partial<PlayerProps> & { count: number }>({ count: 0 })
  const [buffering, setBuffering] = useState(true)
  const attempts = useRef(0)
  const latest = useRef(props)
  latest.current = props
  const usingHtmlMp4 = Boolean(htmlMp4Fallback) || !nativeHlsUrl
  const effectiveQuality = restart.initialQuality || htmlMp4Fallback?.quality || quality
  const effectiveFiles = restart.files || htmlMp4Fallback?.files || props.files
  const source = restart.url || htmlMp4Fallback?.url || mp4
  const position = restart.startTime ?? htmlMp4Fallback?.startTime ?? props.startTime ?? 0
  const initialPaused = restart.count > 0 ? false : Boolean(htmlMp4Fallback?.paused ?? props.initialPaused)

  useEffect(() => {
    attempts.current = 0
    setHtmlMp4Fallback(null)
    setRestart({ count: 0 })
  }, [props.url, props.mediaId])

  useEffect(() => {
    if (props.isLive || !source || !usingHtmlMp4) return
    const video = document.querySelector('.player-video') as HTMLVideoElement | null
    if (!video) return
    setBuffering(true)
    let active = true
    let timer = 0
    let firstTime = false
    const abort = new AbortController()
    playerDiagnostic('html-load', { host: safeHostname(source), kind: 'mp4', resume: position })
    const hls = effectiveFiles?.find(file => file.quality === effectiveQuality)?.url.hls
    if (hls) void probeManifest(hls)
    const metadata = () => playerDiagnostic('html-metadata', { duration: Number.isFinite(video.duration) ? video.duration : 0 })
    const playing = () => { setBuffering(false); setScreensaver(false); playerDiagnostic('html-playing', { resume: video.currentTime }) }
    const pause = () => { setBuffering(false); setScreensaver(true) }
    const waiting = () => { setBuffering(true); playerDiagnostic('html-wait', { resume: video.currentTime }) }
    const time = () => {
      if (!firstTime && video.currentTime > 0) {
        firstTime = true
        playerDiagnostic('html-first-time', { resume: video.currentTime })
      }
    }
    const error = () => {
      setBuffering(false)
      playerDiagnostic('html-error', { code: video.error?.code || 0 })
      if (video.error?.code !== 2 || document.hidden || attempts.current >= 2 || timer) return
      attempts.current++
      const resume = video.currentTime > 0 ? video.currentTime : position
      const currentSource = video.currentSrc || source
      const currentFiles = effectiveFiles || []
      const selected = currentFiles.find(file => file.url.http === currentSource)?.quality || effectiveQuality
      timer = window.setTimeout(async () => {
        let files = currentFiles
        if (latest.current.mediaId) {
          try {
            const links = await getMediaLinks(latest.current.mediaId, { refresh: true, signal: abort.signal })
            if (links.files.length) files = links.files
          } catch { /* retry the existing URL if API is temporarily unavailable */ }
        }
        if (!active) return
        const url = files.find(file => file.quality === selected)?.url.http || currentSource
        playerDiagnostic('html-reconnect', { resume, attempt: attempts.current })
        setRestart(previous => ({ count: previous.count + 1, url, startTime: resume, files, initialQuality: selected }))
      }, attempts.current * 1500)
    }
    const hidden = () => { if (document.hidden) video.pause() }
    const listeners = { loadedmetadata: metadata, playing, pause, waiting, timeupdate: time, error }
    for (const [name, handler] of Object.entries(listeners)) video.addEventListener(name, handler)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      active = false
      abort.abort()
      window.clearTimeout(timer)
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
    const withAudio = withHlsAudioIndex(nativeHlsUrl, props.initialAudioIndex || 0)
    // Never append ?ac3default=1 when starting on MSE (Chromium 69 MediaSource rejects AC-3 in SourceBuffer).
    // Only consider MSE when confirmed muxed classic HLS (selectedFile.url.hls or master-v1aN/index-v1-aN).
    const isConfirmedMuxedClassicHls = selectedFile
      ? (nativeStreamingType === 'hls' && Boolean(selectedFile.url.hls))
      : (nativeStreamingType !== 'hls4' && nativeStreamingType !== 'hls2' && hasHlsAudioSegment(withAudio))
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

import { useEffect, useRef, useState } from 'preact/hooks'
import { getMediaLinks } from '../api/kinopub'
import { getAvailableQualities, withHlsAudioIndex } from '../platform/media'
import { canUseVodMseHls } from '../player/mseHls'
import { setScreensaver } from '../platform/tizen'
import { safeHostname } from '../tizen/avplay'
import { withAc3Default } from '../tizen/streamCandidates'
import { playerDiagnostic, probeManifest } from '../tizen/diagnostics'
import { getLocalSettings } from '../storage'
import { useI18n } from '../i18n'
import { PlayerScreen, type PlayerProps } from './PlayerScreen'
import { SamsungPlayerScreen } from './SamsungPlayerScreen'
import { SamsungLivePlayerScreen } from './SamsungLivePlayerScreen'

/** MP4 seek blocks AVPlay on the tested TV. Prefer HLS in AVPlay; use HTML video only for MP4-only streams. */
export function SamsungPlaybackScreen(props: PlayerProps) {
  const { t } = useI18n()
  const quality = props.initialQuality || getAvailableQualities(props.files)[0]
  const selectedFile = props.files?.find(file => file.quality === quality)
  const requestedType = props.streamingType?.trim().toLowerCase()
  let nativeHlsUrl = ''
  let nativeStreamingType = props.streamingType
  if (selectedFile) {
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
  } else if (/\.m3u8(?:\?|$)/i.test(props.url)) {
    nativeHlsUrl = props.url
  }
  const mp4 = selectedFile?.url.http
    || (/\.mp4(?:\?|$)/i.test(props.url) ? props.url : '')
  const [restart, setRestart] = useState<Partial<PlayerProps> & { count: number }>({ count: 0 })
  const [buffering, setBuffering] = useState(true)
  const attempts = useRef(0)
  const latest = useRef(props)
  latest.current = props
  const source = restart.url || mp4
  const position = restart.startTime ?? props.startTime ?? 0

  useEffect(() => {
    attempts.current = 0
    setRestart({ count: 0 })
  }, [props.url, props.mediaId])

  useEffect(() => {
    if (props.isLive || !source || nativeHlsUrl) return
    const video = document.querySelector('.player-video') as HTMLVideoElement | null
    if (!video) return
    setBuffering(true)
    let active = true
    let timer = 0
    let firstTime = false
    const abort = new AbortController()
    playerDiagnostic('html-load', { host: safeHostname(source), kind: 'mp4', resume: position })
    const hls = (restart.files || latest.current.files)?.find(file => file.quality === quality)?.url.hls
    if (hls) void probeManifest(hls)
    const metadata = () => playerDiagnostic('html-metadata', { duration: Number.isFinite(video.duration) ? video.duration : 0 })
    const playing = () => { setBuffering(false); setScreensaver(false); playerDiagnostic('html-playing', { resume: video.currentTime }) }
    const pause = () => setScreensaver(true)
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
      const currentFiles = restart.files || latest.current.files || []
      const selected = currentFiles.find(file => file.url.http === currentSource)?.quality || quality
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
  }, [source, position, restart.count, restart.files, quality, nativeHlsUrl])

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
  if (nativeHlsUrl) {
    const localSettings = getLocalSettings()
    const preferAc3 = Boolean(localSettings.preferAc3)
    const effectiveVodEngine = props.vodEngine ?? localSettings.playerType
    const withAudio = withHlsAudioIndex(nativeHlsUrl, props.initialAudioIndex || 0)
    // Never append ?ac3default=1 when starting on MSE (Chromium 69 MediaSource rejects AC-3 in SourceBuffer).
    const willStartInMse = effectiveVodEngine === 'builtin'
      && nativeStreamingType !== 'hls4'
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
      />
    )
  }
  if (!source) return <SamsungPlayerScreen {...props} />
  return <>
    <PlayerScreen {...props} {...restart} key={`${props.url}:${restart.count}`}
      url={source} startTime={position} preferHttp />
    {buffering && <div class="samsung-buffer" role="status"><div class="spinner spinner-md" />{t.playerLoadingVideo}</div>}
  </>
}

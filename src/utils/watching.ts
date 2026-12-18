export type WatchingInfo = {
  status?: number
  time?: number
  updated?: number
}

/** Kinopub: -1 not started, 0 in progress, 1 finished */
export const WatchingStatus = {
  NotStarted: -1,
  Watching: 0,
  Watched: 1,
} as const

export function getResumeTime(
  watching?: WatchingInfo | null,
  durationSeconds?: number
): number {
  const time = Math.floor(watching?.time ?? 0)
  if (time <= 0) return 0

  // Finished episodes should start from the beginning
  if (watching?.status === WatchingStatus.Watched) return 0

  // Near the end — treat as finished
  if (durationSeconds && durationSeconds > 0 && time >= durationSeconds - 30) {
    return 0
  }

  return time
}

export interface MergeResumeOptions {
  localUpdatedAt?: number
  hasPendingSync?: boolean
}

const MIN_UNIX_SECONDS = 1_000_000_000 // 2001-09-09; excludes boolean/flag values like updated: 1

/** Normalize Unix seconds, Unix ms, or ISO timestamps to epoch milliseconds. */
export function normalizeTimestampMs(raw?: number | string | null): number | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < MIN_UNIX_SECONDS) return null
    return raw < 1e11 ? Math.round(raw * 1000) : Math.round(raw)
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return null
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const num = Number(trimmed)
      if (!Number.isFinite(num) || num < MIN_UNIX_SECONDS) return null
      return num < 1e11 ? Math.round(num * 1000) : Math.round(num)
    }
    const parsed = Date.parse(trimmed)
    return Number.isFinite(parsed) && parsed >= MIN_UNIX_SECONDS * 1000 ? Math.round(parsed) : null
  }
  return null
}

/**
 * Unified freshness rule shared by startup resume and durable markTime retry:
 * - Finished server status always wins.
 * - When both server and local carry timestamps, the newer timestamp wins
 *   (so a fresher server rewind beats an older pending local position).
 * - When timestamps are absent, conservatively prefer server whenever it is
 *   at or ahead of local, keeping local only when local is strictly ahead.
 */
export function shouldPreferServerProgress(
  server: WatchingInfo | null | undefined,
  localTime: number,
  options?: MergeResumeOptions
): boolean {
  if (!server) return false
  if (server.status === WatchingStatus.Watched) return true

  const local = Math.floor(localTime ?? 0)
  const serverTime = Math.floor(server.time ?? 0)
  const serverUpdatedMs = normalizeTimestampMs(server.updated)
  const localUpdatedMs = normalizeTimestampMs(options?.localUpdatedAt)

  if (serverUpdatedMs !== null && localUpdatedMs !== null) {
    if (serverUpdatedMs > localUpdatedMs) return true
    if (localUpdatedMs > serverUpdatedMs) return false
    return serverTime >= local
  }

  return serverTime >= local
}

/** Prefer the fresher of Kinopub progress and a local snapshot (power-off safe). */
export function mergeResumeTime(
  server?: WatchingInfo | null,
  localTime?: number,
  durationSeconds?: number,
  options?: MergeResumeOptions
): number {
  if (server?.status === WatchingStatus.Watched) return 0
  const serverTime = getResumeTime(server, durationSeconds)
  const local = Math.floor(localTime ?? 0)
  if (local <= 0) return serverTime
  if (shouldPreferServerProgress(server, local, options)) {
    return serverTime
  }
  return getResumeTime({ time: local, status: WatchingStatus.Watching }, durationSeconds)
}

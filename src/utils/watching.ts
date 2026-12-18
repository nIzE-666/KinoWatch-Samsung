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

/** Prefer the later of Kinopub progress and a local snapshot (power-off safe). */
export function mergeResumeTime(
  server?: WatchingInfo | null,
  localTime?: number,
  durationSeconds?: number,
  options?: MergeResumeOptions
): number {
  if (server?.status === WatchingStatus.Watched) return 0
  const serverTime = getResumeTime(server, durationSeconds)
  // If server carries an explicit update timestamp newer than the local snapshot
  // and there is no unconfirmed local write pending, trust the newer server state.
  if (
    !options?.hasPendingSync &&
    typeof server?.updated === 'number' &&
    Number.isFinite(server.updated) &&
    server.updated > 0 &&
    typeof options?.localUpdatedAt === 'number' &&
    Number.isFinite(options.localUpdatedAt) &&
    server.updated * 1000 > options.localUpdatedAt
  ) {
    return serverTime
  }
  const local = Math.floor(localTime ?? 0)
  if (local <= serverTime) return serverTime
  return getResumeTime({ time: local, status: WatchingStatus.Watching }, durationSeconds)
}

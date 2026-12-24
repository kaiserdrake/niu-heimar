// Every size, count, time and rate limit of protocol v2 and the plugin package.

const KB = 1024;
const MB = 1024 * KB;

export const PACKAGE_LIMITS = {
  compressedBytes: 25 * MB,
  unpackedBytes: 100 * MB,
  files: 5000,
  pathLength: 240,
  manifestBytes: 64 * KB,
} as const;

export const MANIFEST_LIMITS = {
  idLength: 64,
  nameLength: 64,
  descriptionLength: 280,
  commands: 20,
  aliases: 4,
  imageActions: 10,
  surfaces: 10,
  network: 10,
} as const;

export const LIMITS = {
  /** Whole `params` of one request, not counting Blob contents. */
  requestJsonBytes: 256 * KB,
  blobBytes: 25 * MB,
  payloadDepth: 16,
  payloadNodes: 10_000,

  storageKeyLength: 128,
  storageValueBytes: 192 * KB,
  storageKeys: 200,
  /** Per plugin and domain. Plugin storage shares the browser quota with 9hub. */
  storageTotalBytes: 1 * MB,
  viewStateBytes: 8 * KB,
  /** JSON part of message.send, card surface data and window data. */
  frameDataBytes: 32 * KB,

  notifyLength: 300,
  cardMarkdownBytes: 16 * KB,
  cardImages: 8,
  cardImageBytes: 2 * MB,
  cardMeta: 12,
  cardActions: 3,
  cardsPerSession: 5,
  cardHeightMax: 1200,
  windowsPerSession: 4,
  promptTextBytes: 16 * KB,
  agentMessageBytes: 16 * KB,
  attachmentsPerMessage: 10,
  urlLength: 2048,
  /** Bytes one plugin may upload as attachments per `uploadBudgetMs`. Deleting does not give any back. */
  uploadBudgetBytes: 100 * MB,
  uploadBudgetMs: 60 * 60 * 1000,

  /** Frame requests the host has not answered yet. */
  pendingRequests: 32,
} as const;

export const TIMEOUTS = {
  /** Frame load to `ready`, and `init` to `started`. */
  startMs: 10_000,
  /** command.run, image.run and card.action. */
  requestMs: 30_000,
  /** The window closes anyway when its frame does not answer in time. */
  beforeCloseMs: 5_000,
  pingIntervalMs: 5_000,
  /** No pong for this long: close the channel and offer Restart. */
  pongTimeoutMs: 15_000,
  /** The client reports user activity at most this often. */
  activityIntervalMs: 15_000,
  /** The client reports a changing card height at most this often, always ending on the last one. */
  resizeIntervalMs: 150,
} as const;

/** Token buckets: `burst` requests at once, refilled at `perSecond`. */
export const RATE_LIMITS = {
  /** Applied to every message in addition to its own class. */
  all: { burst: 120, perSecond: 60 },
  default: { burst: 30, perSecond: 10 },
  storage: { burst: 60, perSecond: 20 },
  notify: { burst: 3, perSecond: 0.2 },
  card: { burst: 20, perSecond: 5 },
  window: { burst: 10, perSecond: 2 },
  upload: { burst: 10, perSecond: 1 },
  agent: { burst: 2, perSecond: 0.1 },
  prompt: { burst: 3, perSecond: 0.5 },
  user: { burst: 2, perSecond: 0.5 },
  message: { burst: 30, perSecond: 10 },
  resize: { burst: 30, perSecond: 10 },
  shortcut: { burst: 10, perSecond: 5 },
  activity: { burst: 2, perSecond: 1 / 15 },
} as const;

export type RateClass = keyof typeof RATE_LIMITS;

export const PONG_TIMEOUT_MS  = 15_000;
export const PING_INTERVAL_MS = 10_000;
export const STATUS_TICK_MS   =  5_000;

/** When true, all devices are treated as connected — useful for local UI testing. */
export const FORCE_CONNECTED = process.env.NEXT_PUBLIC_FORCE_CONNECTED === 'true';

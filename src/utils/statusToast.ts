export const INITIAL_STATUS_MESSAGE = "Open an image to begin.";
export const DEFAULT_STATUS_TOAST_DURATION_MS = 5000;
export const EXTENDED_STATUS_TOAST_DURATION_MS = DEFAULT_STATUS_TOAST_DURATION_MS * 10;

export type StatusToastTone = "success" | "warning" | "info";
export type StatusToastTimingMode = "off" | "extended" | "auto";

export const DEFAULT_STATUS_TOAST_TIMING_MODE: StatusToastTimingMode = "off";
export const STATUS_TOAST_TIMING_MODE_STORAGE_KEY = "kroma:notifications:timing-mode:v1";

export type StatusToastStorageLike = Pick<Storage, "getItem" | "setItem">;

function resolveToastStorage(storage?: StatusToastStorageLike | null): StatusToastStorageLike | null {
  if (storage !== undefined) return storage;
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function sanitizeStatusToastTimingMode(value: unknown): StatusToastTimingMode {
  if (value === "off" || value === "extended" || value === "auto") {
    return value;
  }
  return DEFAULT_STATUS_TOAST_TIMING_MODE;
}

export function loadStatusToastTimingMode(storage?: StatusToastStorageLike | null): StatusToastTimingMode {
  const store = resolveToastStorage(storage);
  if (!store) return DEFAULT_STATUS_TOAST_TIMING_MODE;
  try {
    return sanitizeStatusToastTimingMode(store.getItem(STATUS_TOAST_TIMING_MODE_STORAGE_KEY));
  } catch {
    return DEFAULT_STATUS_TOAST_TIMING_MODE;
  }
}

export function saveStatusToastTimingMode(
  mode: StatusToastTimingMode,
  storage?: StatusToastStorageLike | null
): void {
  const store = resolveToastStorage(storage);
  if (!store) return;
  try {
    store.setItem(STATUS_TOAST_TIMING_MODE_STORAGE_KEY, sanitizeStatusToastTimingMode(mode));
  } catch {
    // Ignore storage quota / security errors.
  }
}

export function resolveStatusToastDurationMs(mode: StatusToastTimingMode): number | null {
  if (mode === "off") return null;
  if (mode === "extended") return EXTENDED_STATUS_TOAST_DURATION_MS;
  return DEFAULT_STATUS_TOAST_DURATION_MS;
}

export function getStatusToastTimingModeAnnouncement(mode: StatusToastTimingMode): string {
  if (mode === "off") return "Notifications set to stay open until dismissed.";
  if (mode === "extended") return "Notifications set to auto-dismiss after 50 seconds.";
  return "Notifications set to auto-dismiss after 5 seconds.";
}

export function shouldShowStatusToast(
  message: string,
  showStatusLine: boolean,
  showToast = true
): boolean {
  if (!showToast) return false;
  if (showStatusLine) return false;
  const trimmed = message.trim();
  if (!trimmed) return false;
  if (trimmed === INITIAL_STATUS_MESSAGE) return false;
  return true;
}

const WARNING_PATTERNS: RegExp[] = [
  /\bset a source point first\b/i,
  /\bno more\b.*\bto undo\b/i,
  /\bselect a mask region first\b/i,
  /\bpaint a (?:repair )?mask\b/i,
  /\bno (?:image|object|faces?) (?:found|detected)\b/i,
  /\brecipe changed\b/i,
  /\bexceeds\b.*\blimit\b/i,
  /^please choose\b/i,
  /\bnot supported\b/i,
  /\bwas declined\b/i,
  /\bunavailable\b/i,
  /\bcould not\b/i,
  /\bfailed to\b/i,
];

const SUCCESS_PATTERNS: RegExp[] = [
  /\bcopied\b/i,
  /^cropped to\b/i,
  /^resized\b/i,
  /^rotated\b/i,
  /^flipped\b/i,
  /^committed\b/i,
  /\bcommitted to (?:image|document history|edit history)\b/i,
  /\bapplied\b/i,
  /^saved\b/i,
  /^restored\b/i,
  /^exported\b/i,
  /^downloaded\b/i,
  /^batch complete\b/i,
  /^(?:image )?loaded\b/i,
  /^sampled\b/i,
  /^renamed\b/i,
  /^object mask ready\b/i,
  /^entire image selected\b/i,
  /^added \d+ /i,
];

export function classifyStatusToastTone(message: string): StatusToastTone {
  const trimmed = message.trim();
  if (!trimmed) return "info";
  if (WARNING_PATTERNS.some(pattern => pattern.test(trimmed))) {
    return "warning";
  }
  if (SUCCESS_PATTERNS.some(pattern => pattern.test(trimmed))) {
    return "success";
  }
  return "info";
}

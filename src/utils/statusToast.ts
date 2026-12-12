export const INITIAL_STATUS_MESSAGE = "Open an image to begin.";
export const DEFAULT_STATUS_TOAST_DURATION_MS = 5000;

export type StatusToastTone = "success" | "warning" | "info";

export function shouldShowStatusToast(message: string, showStatusLine: boolean): boolean {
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

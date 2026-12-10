const EDITABLE_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

export const INTERACTIVE_SPACE_SELECTOR = [
  "button",
  "a[href]",
  "summary",
  '[role="button"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="option"]'
].join(", ");

export function isEditableTarget(el: Element | null | undefined): boolean {
  if (!el) return false;
  if (EDITABLE_TAGS.has(el.tagName.toUpperCase())) return true;
  return Boolean((el as HTMLElement).isContentEditable);
}

export function isInteractiveSpaceTarget(el: Element | null | undefined): boolean {
  if (!el) return false;
  if (isEditableTarget(el)) return true;
  return typeof el.closest === "function" && el.closest(INTERACTIVE_SPACE_SELECTOR) !== null;
}

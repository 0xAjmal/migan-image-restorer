export interface NavigatorPlatformLike {
  platform?: string;
  userAgent?: string;
  userAgentData?: {
    platform?: string;
  };
}

function getDefaultNavigatorPlatform(): NavigatorPlatformLike | undefined {
  return typeof navigator !== "undefined" ? (navigator as NavigatorPlatformLike) : undefined;
}

export function isApplePlatform(
  nav: NavigatorPlatformLike | undefined = getDefaultNavigatorPlatform()
): boolean {
  if (!nav) return false;
  const uaPlatform = nav.userAgentData?.platform ?? "";
  const platform = nav.platform ?? "";
  const userAgent = nav.userAgent ?? "";
  return /(mac|iphone|ipad|ipod|ios)/i.test(`${uaPlatform} ${platform} ${userAgent}`);
}

export function getPrimaryModifierLabel(
  nav: NavigatorPlatformLike | undefined = getDefaultNavigatorPlatform()
): "⌘" | "Ctrl" {
  return isApplePlatform(nav) ? "⌘" : "Ctrl";
}

export function formatPrimaryShortcut(
  key: string,
  nav: NavigatorPlatformLike | undefined = getDefaultNavigatorPlatform()
): string {
  return `${getPrimaryModifierLabel(nav)}+${key}`;
}

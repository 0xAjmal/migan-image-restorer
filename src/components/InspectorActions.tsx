import { useEffect, useLayoutEffect, useRef, type HTMLAttributes, type RefObject } from "react";

export const MOBILE_ACTION_BAR_MEDIA_QUERY = "(max-width: 760px)";
export const MOBILE_ACTION_BAR_CSS_VAR = "--mobile-action-bar-height";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

interface MediaQueryListLike {
  matches: boolean;
  addEventListener?: (type: "change", listener: () => void) => void;
  removeEventListener?: (type: "change", listener: () => void) => void;
  addListener?: (listener: () => void) => void;
  removeListener?: (listener: () => void) => void;
}

interface ResizeObserverLike {
  observe(target: Element): void;
  disconnect(): void;
}

export interface MobileActionBarBindOptions {
  rootStyle?: Pick<CSSStyleDeclaration, "setProperty">;
  matchMedia?: (query: string) => MediaQueryListLike;
  createResizeObserver?: (callback: () => void) => ResizeObserverLike | null;
}

let activeActionBarElement: HTMLElement | null = null;

function setActionBarHeightVar(
  rootStyle: Pick<CSSStyleDeclaration, "setProperty">,
  heightPx: number
): void {
  rootStyle.setProperty(MOBILE_ACTION_BAR_CSS_VAR, `${Math.max(0, Math.round(heightPx))}px`);
}

export function bindMobileActionBarOffset(
  element: HTMLElement,
  options: MobileActionBarBindOptions = {}
): () => void {
  const rootStyle = options.rootStyle ?? (typeof document !== "undefined" ? document.documentElement.style : null);
  const matchMediaFn =
    options.matchMedia ??
    (typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? (query: string) => window.matchMedia(query)
      : null);

  if (!rootStyle || !matchMediaFn) {
    return () => {};
  }

  const createResizeObserver =
    options.createResizeObserver ??
    ((callback: () => void) =>
      typeof ResizeObserver === "function" ? new ResizeObserver(() => callback()) : null);

  const mql = matchMediaFn(MOBILE_ACTION_BAR_MEDIA_QUERY);
  let observer: ResizeObserverLike | null = null;

  activeActionBarElement = element;

  const disconnectObserver = () => {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
  };

  const measureAndWrite = () => {
    if (!mql.matches) {
      setActionBarHeightVar(rootStyle, 0);
      return;
    }
    const { height } = element.getBoundingClientRect();
    setActionBarHeightVar(rootStyle, height);
  };

  const syncWithMediaQuery = () => {
    if (mql.matches) {
      measureAndWrite();
      if (!observer) {
        observer = createResizeObserver(measureAndWrite);
        observer?.observe(element);
      }
    } else {
      disconnectObserver();
      setActionBarHeightVar(rootStyle, 0);
    }
  };

  syncWithMediaQuery();

  if (typeof mql.addEventListener === "function") {
    mql.addEventListener("change", syncWithMediaQuery);
  } else if (typeof mql.addListener === "function") {
    mql.addListener(syncWithMediaQuery);
  }

  return () => {
    disconnectObserver();
    if (typeof mql.removeEventListener === "function") {
      mql.removeEventListener("change", syncWithMediaQuery);
    } else if (typeof mql.removeListener === "function") {
      mql.removeListener(syncWithMediaQuery);
    }
    if (activeActionBarElement === element) {
      activeActionBarElement = null;
      setActionBarHeightVar(rootStyle, 0);
    }
  };
}

export function useMobileActionBarOffset(ref: RefObject<HTMLElement | null>): void {
  useIsomorphicLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    return bindMobileActionBarOffset(element);
  }, [ref]);
}

export interface InspectorActionsProps extends HTMLAttributes<HTMLDivElement> {}

export function InspectorActions({ className, children, ...rest }: InspectorActionsProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  useMobileActionBarOffset(ref);

  return (
    <div ref={ref} className={className ? `insp-actions ${className}` : "insp-actions"} {...rest}>
      {children}
    </div>
  );
}

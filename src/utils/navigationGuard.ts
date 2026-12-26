import type { WorkspaceTab } from "../types/document";
import type { RouteCommand } from "./urlCommands";
import type { ActiveWorkspaceDraft, NavigationTarget } from "./workspaceDrafts";

export interface PendingNavigation {
  target: NavigationTarget;
  draft: ActiveWorkspaceDraft;
  routeCommand?: RouteCommand;
  fromHistory?: boolean;
}

export type ResolvedRouteNavigation =
  | { kind: "noop" }
  | { kind: "home"; routeCommand?: RouteCommand }
  | { kind: "workspace"; target: WorkspaceTab; routeCommand: RouteCommand }
  | { kind: "subparams"; routeCommand: RouteCommand };

export function resolveRouteNavigation(
  cmd: RouteCommand | null,
  ctx: {
    hasImage: boolean;
    currentWorkspace: WorkspaceTab;
    search: string;
    hash: string;
  }
): ResolvedRouteNavigation {
  if (!cmd) {
    if (ctx.hasImage && !ctx.search && !ctx.hash) {
      return { kind: "home", routeCommand: { home: true } };
    }
    return { kind: "noop" };
  }

  if (cmd.home) {
    return { kind: "home", routeCommand: cmd };
  }

  if (cmd.workspace && cmd.workspace !== ctx.currentWorkspace) {
    return { kind: "workspace", target: cmd.workspace, routeCommand: cmd };
  }

  if (cmd.tool || cmd.editSection || cmd.colorTab || cmd.enhanceMode) {
    return { kind: "subparams", routeCommand: cmd };
  }

  return { kind: "noop" };
}

export type NavigationDecision =
  | { action: "blocked"; restoreUrl: boolean }
  | { action: "noop" }
  | { action: "confirm"; pending: PendingNavigation }
  | { action: "execute"; target: NavigationTarget; routeCommand?: RouteCommand; fromHistory?: boolean };

export function decideNavigationAction(input: {
  target: NavigationTarget;
  currentWorkspace: WorkspaceTab;
  hasImage: boolean;
  isBusy: boolean;
  activeDraft: ActiveWorkspaceDraft | null;
  routeCommand?: RouteCommand;
  fromHistory?: boolean;
}): NavigationDecision {
  if (input.isBusy) {
    return { action: "blocked", restoreUrl: Boolean(input.fromHistory) };
  }

  if (input.target !== "home" && input.target === input.currentWorkspace) {
    return { action: "noop" };
  }

  if (input.activeDraft && (input.target === "home" ? input.hasImage : true)) {
    return {
      action: "confirm",
      pending: {
        target: input.target,
        draft: input.activeDraft,
        routeCommand: input.routeCommand,
        fromHistory: input.fromHistory
      }
    };
  }

  return {
    action: "execute",
    target: input.target,
    routeCommand: input.routeCommand,
    fromHistory: input.fromHistory
  };
}

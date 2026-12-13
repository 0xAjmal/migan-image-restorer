import { describe, expect, it } from "vitest";
import { decideNavigationAction, resolveRouteNavigation } from "./navigationGuard";
import type { ActiveWorkspaceDraft } from "./workspaceDrafts";

const COLOR_DRAFT: ActiveWorkspaceDraft = {
  kind: "color",
  title: "Unapplied Color & Tone edits",
  description: "You have 2 unapplied Color & Tone adjustments. Apply or discard before leaving.",
  canApply: true
};

describe("resolveRouteNavigation", () => {
  it("resolves explicit home commands to home navigation", () => {
    expect(
      resolveRouteNavigation(
        { home: true, workspace: "restore" },
        { hasImage: true, currentWorkspace: "edit", search: "?go=home", hash: "" }
      )
    ).toEqual({
      kind: "home",
      routeCommand: { home: true, workspace: "restore" }
    });
  });

  it("resolves bare root URL on popstate to home when a document is open", () => {
    expect(
      resolveRouteNavigation(null, {
        hasImage: true,
        currentWorkspace: "edit",
        search: "",
        hash: ""
      })
    ).toEqual({
      kind: "home",
      routeCommand: { home: true }
    });
  });

  it("returns noop for bare root URL when no document is open", () => {
    expect(
      resolveRouteNavigation(null, {
        hasImage: false,
        currentWorkspace: "restore",
        search: "",
        hash: ""
      })
    ).toEqual({ kind: "noop" });
  });

  it("resolves workspace change with deferred sub-parameters", () => {
    const cmd = { workspace: "edit" as const, editSection: "color" as const, colorTab: "curves" as const };
    expect(
      resolveRouteNavigation(cmd, {
        hasImage: true,
        currentWorkspace: "restore",
        search: "?workspace=edit&section=color&color=curves",
        hash: ""
      })
    ).toEqual({
      kind: "workspace",
      target: "edit",
      routeCommand: cmd
    });
  });

  it("resolves same-workspace route with sub-parameters without triggering workspace switch", () => {
    const cmd = { workspace: "enhance" as const, enhanceMode: "span4x" as const };
    expect(
      resolveRouteNavigation(cmd, {
        hasImage: true,
        currentWorkspace: "enhance",
        search: "?workspace=enhance&enhance=span4x",
        hash: ""
      })
    ).toEqual({
      kind: "subparams",
      routeCommand: cmd
    });
  });

  it("returns noop when route targets current workspace with no sub-parameters", () => {
    expect(
      resolveRouteNavigation(
        { workspace: "cutout" },
        { hasImage: true, currentWorkspace: "cutout", search: "?workspace=cutout", hash: "" }
      )
    ).toEqual({ kind: "noop" });
  });
});

describe("decideNavigationAction", () => {
  it("blocks navigation while busy and requests URL restore for history events", () => {
    expect(
      decideNavigationAction({
        target: "home",
        currentWorkspace: "edit",
        hasImage: true,
        isBusy: true,
        activeDraft: COLOR_DRAFT,
        fromHistory: false
      })
    ).toEqual({ action: "blocked", restoreUrl: false });

    expect(
      decideNavigationAction({
        target: "restore",
        currentWorkspace: "edit",
        hasImage: true,
        isBusy: true,
        activeDraft: null,
        fromHistory: true
      })
    ).toEqual({ action: "blocked", restoreUrl: true });
  });

  it("returns noop when targeting the current workspace", () => {
    expect(
      decideNavigationAction({
        target: "edit",
        currentWorkspace: "edit",
        hasImage: true,
        isBusy: false,
        activeDraft: COLOR_DRAFT
      })
    ).toEqual({ action: "noop" });
  });

  it("opens confirmation modal for home navigation when a draft is active", () => {
    const decision = decideNavigationAction({
      target: "home",
      currentWorkspace: "edit",
      hasImage: true,
      isBusy: false,
      activeDraft: COLOR_DRAFT,
      fromHistory: true,
      routeCommand: { home: true }
    });
    expect(decision).toEqual({
      action: "confirm",
      pending: {
        target: "home",
        draft: COLOR_DRAFT,
        fromHistory: true,
        routeCommand: { home: true }
      }
    });
  });

  it("opens confirmation modal for workspace switch and preserves deferred routeCommand", () => {
    const routeCommand = { workspace: "enhance" as const, enhanceMode: "denoise" as const };
    const decision = decideNavigationAction({
      target: "enhance",
      currentWorkspace: "edit",
      hasImage: true,
      isBusy: false,
      activeDraft: COLOR_DRAFT,
      routeCommand,
      fromHistory: true
    });
    expect(decision).toEqual({
      action: "confirm",
      pending: {
        target: "enhance",
        draft: COLOR_DRAFT,
        routeCommand,
        fromHistory: true
      }
    });
  });

  it("executes home or workspace navigation immediately when no draft is active", () => {
    expect(
      decideNavigationAction({
        target: "home",
        currentWorkspace: "edit",
        hasImage: true,
        isBusy: false,
        activeDraft: null
      })
    ).toEqual({
      action: "execute",
      target: "home",
      routeCommand: undefined,
      fromHistory: undefined
    });

    const routeCommand = { workspace: "restore" as const, tool: "heal" as const };
    expect(
      decideNavigationAction({
        target: "restore",
        currentWorkspace: "edit",
        hasImage: true,
        isBusy: false,
        activeDraft: null,
        routeCommand,
        fromHistory: true
      })
    ).toEqual({
      action: "execute",
      target: "restore",
      routeCommand,
      fromHistory: true
    });
  });
});

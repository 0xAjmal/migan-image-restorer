import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WORKSPACE_TAB_LABELS } from "../utils/workspaceDrafts";
import {
  GENERATE_HANDOFF_ACTIONS,
  GenerateHandoffDock,
  GenerateWorkspace
} from "./GenerateWorkspace";

describe("GENERATE_HANDOFF_ACTIONS", () => {
  it("exposes all five workspace handoff targets mapped to WORKSPACE_TAB_LABELS", () => {
    expect(GENERATE_HANDOFF_ACTIONS.map(action => action.label)).toEqual([
      "Upscale",
      "Outpaint",
      "Cutout",
      "Edit",
      "Restore"
    ]);
    expect(GENERATE_HANDOFF_ACTIONS.map(action => action.tab)).toEqual([
      "enhance",
      "expand",
      "cutout",
      "edit",
      "restore"
    ]);
    for (const action of GENERATE_HANDOFF_ACTIONS) {
      expect(action.workspaceLabel).toBe(WORKSPACE_TAB_LABELS[action.tab]);
    }
    expect(GENERATE_HANDOFF_ACTIONS[0].accent).toBe(true);
  });
});

describe("GenerateHandoffDock", () => {
  it("renders all five handoff buttons plus Copy and Download PNG in an accessible toolbar", () => {
    const html = renderToStaticMarkup(
      <GenerateHandoffDock
        onHandoff={() => {}}
        onCopy={() => {}}
        onDownload={() => {}}
        copyState="idle"
        copyError={null}
      />
    );

    expect(html).toContain('role="toolbar"');
    expect(html).toContain('aria-label="Post-generation actions"');
    expect(html).toContain(">Upscale</button>");
    expect(html).toContain(">Outpaint</button>");
    expect(html).toContain(">Cutout</button>");
    expect(html).toContain(">Edit</button>");
    expect(html).toContain(">Restore</button>");
    expect(html).toContain(">Copy</button>");
    expect(html).toContain(">Download PNG</button>");
    expect(html).toContain("generate-handoff-btn--accent");
    expect(html).toContain("generate-handoff-divider");
    expect(html).not.toContain('role="status"');
    expect(html).not.toContain('role="alert"');
  });

  it("renders inline confirmation when copyState is copied", () => {
    const html = renderToStaticMarkup(
      <GenerateHandoffDock
        onHandoff={() => {}}
        onCopy={() => {}}
        onDownload={() => {}}
        copyState="copied"
        copyError={null}
      />
    );

    expect(html).toContain(">Copied</button>");
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain("Copied PNG to clipboard.");
  });

  it("renders inline fallback alert when clipboard copy fails while keeping Download PNG enabled", () => {
    const fallbackError =
      "Clipboard image copy is unavailable in this browser. Use Export to save a file.";
    const html = renderToStaticMarkup(
      <GenerateHandoffDock
        onHandoff={() => {}}
        onCopy={() => {}}
        onDownload={() => {}}
        copyState="idle"
        copyError={fallbackError}
      />
    );

    expect(html).toContain('role="alert"');
    expect(html).toContain(fallbackError);
    expect(html).toContain(">Copy</button>");
    expect(html).toContain(">Download PNG</button>");
  });
});

describe("GenerateWorkspace initial layout", () => {
  it("keeps inspector actions focused on Generate 512x512 without duplicate Open in Editor or Download PNG buttons", () => {
    const html = renderToStaticMarkup(
      <GenerateWorkspace
        defaultEngine="wasm"
        onHandoffToWorkspace={() => {}}
      />
    );

    expect(html).toContain("Generate 512×512");
    expect(html).not.toContain("Open in Editor");
    expect(html).not.toContain("Download PNG");
    expect(html).not.toContain('role="toolbar"');
  });
});

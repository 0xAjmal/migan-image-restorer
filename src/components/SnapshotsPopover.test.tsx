import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ProjectSnapshot } from "../types/document";
import {
  formatSnapshotBudgetLabel,
  resolveSnapshotsEscapeAction,
  SnapshotsPopover,
  sortSnapshotsReverseChrono
} from "./SnapshotsPopover";

function makeSnapshot(overrides: Partial<ProjectSnapshot> & { id: string; name: string }): ProjectSnapshot {
  return {
    createdAt: 1_700_000_000_000,
    pinned: false,
    width: 960,
    height: 837,
    imageBlob: new Blob([new Uint8Array(1024 * 1024)], { type: "image/png" }),
    ...overrides
  };
}

describe("SnapshotsPopover", () => {
  it("formats checkpoint count and storage budget cleanly", () => {
    expect(formatSnapshotBudgetLabel(3, 8.4 * 1024 * 1024, 50 * 1024 * 1024)).toBe(
      "3 checkpoints · 8.4 MB of 50 MB local budget"
    );
    expect(formatSnapshotBudgetLabel(1, 0, 50 * 1024 * 1024)).toBe(
      "1 checkpoint · 0 MB of 50 MB local budget"
    );
  });

  it("sorts snapshots in reverse chronological order without mutating input", () => {
    const a = makeSnapshot({ id: "a", name: "Older", createdAt: 100 });
    const b = makeSnapshot({ id: "b", name: "Newer", createdAt: 300 });
    const c = makeSnapshot({ id: "c", name: "Middle", createdAt: 200 });
    const input = [a, b, c];
    const sorted = sortSnapshotsReverseChrono(input);
    expect(sorted.map(s => s.id)).toEqual(["b", "c", "a"]);
    expect(input.map(s => s.id)).toEqual(["a", "b", "c"]);
  });

  it("resolves Escape priority from create form -> rename -> close popover", () => {
    expect(resolveSnapshotsEscapeAction({ creating: true, renamingId: null })).toBe("cancel-create");
    expect(resolveSnapshotsEscapeAction({ creating: true, renamingId: "s1" })).toBe("cancel-create");
    expect(resolveSnapshotsEscapeAction({ creating: false, renamingId: "s1" })).toBe("cancel-rename");
    expect(resolveSnapshotsEscapeAction({ creating: false, renamingId: null })).toBe("close-popover");
  });

  it("delegates outside-click and Escape dismissal to usePopoverDismiss", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/components/SnapshotsPopover.tsx"),
      "utf8"
    );

    expect(source).toContain('from "../utils/usePopoverDismiss"');
    expect(source).toContain("usePopoverDismiss(");
    expect(source).not.toContain('addEventListener("mousedown"');
    expect(source).not.toContain('addEventListener("keydown"');
  });

  it("renders count badge, budget bar, pinned badge, and comparison highlights when open", () => {
    const snapshots: ProjectSnapshot[] = [
      makeSnapshot({ id: "s1", name: "Original import", createdAt: 1_700_000_001_000, pinned: true }),
      makeSnapshot({ id: "s2", name: "Clean sign removal", createdAt: 1_700_000_002_000, pinned: true }),
      makeSnapshot({ id: "s3", name: "Warm neon grade", createdAt: 1_700_000_003_000, pinned: false })
    ];

    const html = renderToStaticMarkup(
      <SnapshotsPopover
        snapshots={snapshots}
        totalUsedBytes={8.4 * 1024 * 1024}
        budgetBytes={50 * 1024 * 1024}
        disabled={false}
        hasDocument={true}
        defaultCheckpointName="Checkpoint 4"
        activeCompareBeforeId="s2"
        activeCompareAfterId={null}
        open={true}
        onOpenChange={() => {}}
        onCreateSnapshot={() => {}}
        onRenameSnapshot={() => {}}
        onTogglePinSnapshot={() => {}}
        onCompareSnapshot={() => {}}
        onRestoreSnapshot={() => {}}
        onDeleteSnapshot={() => {}}
      />
    );

    expect(html).toContain("Snapshots (3)");
    expect(html).toContain("Project Snapshots");
    expect(html).toContain('role="dialog"');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain('class="snapshots-popover-close"');
    expect(html).toContain('aria-label="Close project snapshots popover"');
    expect(html).toContain("+ Save checkpoint");
    expect(html).toContain("3 checkpoints · 8.4 MB of 50 MB local budget");
    expect(html).toContain("Pinned checkpoints are protected from trimming");
    expect(html).toContain("Clean sign removal");
    expect(html).toContain("snapshot-pinned-badge");
    expect(html).toContain("snapshot-row compare-primary");
  });

  it("renders a plain-language live-preview notice and Apply & save option when uncommitted previews are active", () => {
    const htmlWithApply = renderToStaticMarkup(
      <SnapshotsPopover
        snapshots={[]}
        totalUsedBytes={0}
        budgetBytes={50 * 1024 * 1024}
        disabled={false}
        hasDocument={true}
        defaultCheckpointName="Checkpoint 1"
        activeCompareBeforeId={null}
        activeCompareAfterId={null}
        hasUncommittedPreview={true}
        uncommittedPreviewLabel="Color & Tone, Local Mask"
        canApplyBeforeSave={true}
        defaultCreating={true}
        open={true}
        onOpenChange={() => {}}
        onCreateSnapshot={() => {}}
        onRenameSnapshot={() => {}}
        onTogglePinSnapshot={() => {}}
        onCompareSnapshot={() => {}}
        onRestoreSnapshot={() => {}}
        onDeleteSnapshot={() => {}}
      />
    );

    expect(htmlWithApply).toContain("snapshots-preview-notice");
    expect(htmlWithApply).toContain("Checkpoints save the committed canvas.");
    expect(htmlWithApply).toContain("Color &amp; Tone, Local Mask");
    expect(htmlWithApply).toContain("excluded unless applied first");
    expect(htmlWithApply).toContain("Save base");
    expect(htmlWithApply).toContain("Apply &amp; save");

    const htmlMaskOnly = renderToStaticMarkup(
      <SnapshotsPopover
        snapshots={[]}
        totalUsedBytes={0}
        budgetBytes={50 * 1024 * 1024}
        disabled={false}
        hasDocument={true}
        defaultCheckpointName="Checkpoint 1"
        activeCompareBeforeId={null}
        activeCompareAfterId={null}
        hasUncommittedPreview={true}
        uncommittedPreviewLabel="Local Mask"
        canApplyBeforeSave={false}
        defaultCreating={true}
        open={true}
        onOpenChange={() => {}}
        onCreateSnapshot={() => {}}
        onRenameSnapshot={() => {}}
        onTogglePinSnapshot={() => {}}
        onCompareSnapshot={() => {}}
        onRestoreSnapshot={() => {}}
        onDeleteSnapshot={() => {}}
      />
    );

    expect(htmlMaskOnly).toContain("snapshots-preview-notice");
    expect(htmlMaskOnly).toContain("Local Mask");
    expect(htmlMaskOnly).not.toContain("Apply &amp; save");
    expect(htmlMaskOnly).not.toContain("Save base");
  });
});

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DraftSwitchModal } from "./DraftSwitchModal";
import type { ActiveWorkspaceDraft } from "../utils/workspaceDrafts";

const COLOR_DRAFT: ActiveWorkspaceDraft = {
  kind: "color",
  title: "Unapplied Color & Tone edits",
  description: "You have 2 unapplied Color & Tone adjustments. Apply or discard before leaving.",
  canApply: true
};

const OUTPAINT_DRAFT: ActiveWorkspaceDraft = {
  kind: "outpaint",
  title: "Unsaved Outpaint borders",
  description: "Your expanded canvas borders have not been generated yet.",
  canApply: false
};

describe("DraftSwitchModal", () => {
  it("renders Homepage destination and leave button copy for home navigation", () => {
    const html = renderToStaticMarkup(
      <DraftSwitchModal
        draft={COLOR_DRAFT}
        currentTab="edit"
        targetTab="home"
        onStay={() => {}}
        onDiscardAndSwitch={() => {}}
        onApplyAndSwitch={() => {}}
      />
    );

    expect(html).toContain("Unapplied Color &amp; Tone edits");
    expect(html).toContain("Leaving <strong>Edit</strong> for <strong>Homepage</strong>.");
    expect(html).toContain("Stay on Edit");
    expect(html).toContain("Discard &amp; leave");
    expect(html).toContain("Apply &amp; leave");
  });

  it("renders workspace switch copy when switching between tabs", () => {
    const html = renderToStaticMarkup(
      <DraftSwitchModal
        draft={COLOR_DRAFT}
        currentTab="edit"
        targetTab="restore"
        onStay={() => {}}
        onDiscardAndSwitch={() => {}}
        onApplyAndSwitch={() => {}}
      />
    );

    expect(html).toContain("Switching from <strong>Edit</strong> to <strong>Restore</strong>.");
    expect(html).toContain("Stay on Edit");
    expect(html).toContain("Discard &amp; switch");
    expect(html).toContain("Apply &amp; switch");
  });

  it("omits Apply action when draft is not committable", () => {
    const html = renderToStaticMarkup(
      <DraftSwitchModal
        draft={OUTPAINT_DRAFT}
        currentTab="expand"
        targetTab="home"
        onStay={() => {}}
        onDiscardAndSwitch={() => {}}
        onApplyAndSwitch={() => {}}
      />
    );

    expect(html).toContain("Discard &amp; leave");
    expect(html).not.toContain("Apply &amp; leave");
  });
});

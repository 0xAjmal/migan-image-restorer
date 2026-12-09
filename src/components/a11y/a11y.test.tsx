import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Disclosure } from "./Disclosure";
import { ProgressBar } from "./ProgressBar";
import { shouldAnnounceProgress, StatusRegion } from "./StatusRegion";
import { getNextTabIndex, Tab, TabList, TabPanel } from "./Tabs";
import { ToggleButton } from "./ToggleButton";

describe("Tabs primitives", () => {
  it("renders role=tablist, role=tab with aria-selected, aria-controls, roving tabIndex, and linked tabpanels", () => {
    const html = renderToStaticMarkup(
      <>
        <TabList label="Workspaces" className="nav-tabs">
          <Tab id="tab-restore" controls="panel-restore" selected={true} onSelect={() => {}} className="nav-tab active">
            Restore
          </Tab>
          <Tab id="tab-edit" controls="panel-edit" selected={false} onSelect={() => {}} className="nav-tab">
            Edit
          </Tab>
        </TabList>
        <TabPanel id="panel-restore" labelledBy="tab-restore" active={true}>
          Restore content
        </TabPanel>
        <TabPanel id="panel-edit" labelledBy="tab-edit" active={false}>
          Edit content
        </TabPanel>
      </>
    );

    expect(html).toContain('role="tablist"');
    expect(html).toContain('aria-label="Workspaces"');
    expect(html).toContain('aria-orientation="horizontal"');

    expect(html).toContain('id="tab-restore"');
    expect(html).toContain('role="tab"');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('aria-controls="panel-restore"');
    expect(html).toContain('tabindex="0"');

    expect(html).toContain('id="tab-edit"');
    expect(html).toContain('aria-selected="false"');
    expect(html).toContain('aria-controls="panel-edit"');
    expect(html).toContain('tabindex="-1"');

    expect(html).toContain('role="tabpanel" id="panel-restore" aria-labelledby="tab-restore"');
    expect(html).toContain("Restore content");
    expect(html).toContain('role="tabpanel" id="panel-edit" aria-labelledby="tab-edit" hidden=""');
    expect(html).not.toContain("Edit content");
  });

  it("computes next tab index for ArrowRight, ArrowLeft, Home, End, and vertical arrows", () => {
    expect(getNextTabIndex("ArrowRight", 0, 4)).toBe(1);
    expect(getNextTabIndex("ArrowRight", 3, 4)).toBe(0);
    expect(getNextTabIndex("ArrowLeft", 0, 4)).toBe(3);
    expect(getNextTabIndex("ArrowLeft", 2, 4)).toBe(1);
    expect(getNextTabIndex("Home", 2, 4)).toBe(0);
    expect(getNextTabIndex("End", 1, 4)).toBe(3);
    expect(getNextTabIndex("Enter", 1, 4)).toBeNull();
    expect(getNextTabIndex("ArrowRight", 0, 0)).toBeNull();

    expect(getNextTabIndex("ArrowDown", 0, 3, "vertical")).toBe(1);
    expect(getNextTabIndex("ArrowUp", 0, 3, "vertical")).toBe(2);
    expect(getNextTabIndex("ArrowRight", 0, 3, "vertical")).toBeNull();
  });

  it("moves focus and activates target tab on keyboard navigation", () => {
    const tab0 = { focus: vi.fn(), click: vi.fn() } as unknown as HTMLButtonElement;
    const tab1 = { focus: vi.fn(), click: vi.fn() } as unknown as HTMLButtonElement;
    const tab2 = { focus: vi.fn(), click: vi.fn() } as unknown as HTMLButtonElement;

    const element = TabList({ label: "Workspaces", children: null });
    const onKeyDown = element.props.onKeyDown as (e: unknown) => void;

    const preventDefault = vi.fn();
    onKeyDown({
      key: "ArrowRight",
      target: tab0,
      currentTarget: {
        querySelectorAll: () => [tab0, tab1, tab2]
      },
      preventDefault
    });

    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(tab1.focus).toHaveBeenCalledTimes(1);
    expect(tab1.click).toHaveBeenCalledTimes(1);

    const preventEnd = vi.fn();
    onKeyDown({
      key: "End",
      target: tab0,
      currentTarget: {
        querySelectorAll: () => [tab0, tab1, tab2]
      },
      preventDefault: preventEnd
    });

    expect(preventEnd).toHaveBeenCalledTimes(1);
    expect(tab2.focus).toHaveBeenCalledTimes(1);
    expect(tab2.click).toHaveBeenCalledTimes(1);
  });
});

describe("ToggleButton primitive", () => {
  it("renders native button with aria-pressed and optional accessible label", () => {
    const pressedHtml = renderToStaticMarkup(
      <ToggleButton pressed={true} label="Show mask" className="subtle small-btn">
        Hide
      </ToggleButton>
    );
    expect(pressedHtml).toContain('type="button"');
    expect(pressedHtml).toContain('aria-pressed="true"');
    expect(pressedHtml).toContain('aria-label="Show mask"');
    expect(pressedHtml).toContain(">Hide<");

    const unpressedHtml = renderToStaticMarkup(
      <ToggleButton pressed={false} className="tool-btn">
        Brush
      </ToggleButton>
    );
    expect(unpressedHtml).toContain('aria-pressed="false"');
    expect(unpressedHtml).not.toContain("aria-label=");
    expect(unpressedHtml).toContain(">Brush<");
  });
});

describe("Disclosure primitive", () => {
  it("renders native button with aria-expanded, aria-controls, and optional label", () => {
    const collapsedHtml = renderToStaticMarkup(
      <Disclosure expanded={false} controls="shortcuts-panel" label="Keyboard shortcuts" onToggle={() => {}}>
        ?
      </Disclosure>
    );
    expect(collapsedHtml).toContain('type="button"');
    expect(collapsedHtml).toContain('aria-expanded="false"');
    expect(collapsedHtml).toContain('aria-controls="shortcuts-panel"');
    expect(collapsedHtml).toContain('aria-label="Keyboard shortcuts"');

    const expandedHtml = renderToStaticMarkup(
      <Disclosure expanded={true} controls="brush-options-panel" onToggle={() => {}}>
        Hide brush &amp; edge options
      </Disclosure>
    );
    expect(expandedHtml).toContain('aria-expanded="true"');
    expect(expandedHtml).toContain('aria-controls="brush-options-panel"');
  });
});

describe("ProgressBar primitive", () => {
  it("exposes role=progressbar with min, max, clamped valuenow, valuetext, and aria-label", () => {
    const html = renderToStaticMarkup(
      <ProgressBar value={42} label="Processing progress" />
    );
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-label="Processing progress"');
    expect(html).toContain('aria-valuemin="0"');
    expect(html).toContain('aria-valuemax="100"');
    expect(html).toContain('aria-valuenow="42"');
    expect(html).toContain('aria-valuetext="42%"');
    expect(html).toContain('class="progress-track"');
    expect(html).toContain('width:42%');

    const clampedHigh = renderToStaticMarkup(
      <ProgressBar value={145} label="Processing progress" valueText="Complete" />
    );
    expect(clampedHigh).toContain('aria-valuenow="100"');
    expect(clampedHigh).toContain('aria-valuetext="Complete"');

    const clampedLow = renderToStaticMarkup(
      <ProgressBar value={-10} label="Processing progress" />
    );
    expect(clampedLow).toContain('aria-valuenow="0"');
  });
});

describe("StatusRegion primitive and progress throttling", () => {
  it("keeps both polite status and assertive alert containers mounted in dual-channel mode", () => {
    const html = renderToStaticMarkup(
      <StatusRegion politeMessage="Restored 1 region." assertiveMessage="" visuallyHidden />
    );
    expect(html).toContain('role="status" aria-live="polite" aria-atomic="true" class="sr-only">Restored 1 region.</div>');
    expect(html).toContain('role="alert" aria-live="assertive" aria-atomic="true" class="sr-only"></div>');

    const errHtml = renderToStaticMarkup(
      <StatusRegion politeMessage="" assertiveMessage="Inference failed." visuallyHidden />
    );
    expect(errHtml).toContain('role="status" aria-live="polite" aria-atomic="true" class="sr-only"></div>');
    expect(errHtml).toContain('role="alert" aria-live="assertive" aria-atomic="true" class="sr-only">Inference failed.</div>');
  });

  it("wraps children in a persistent polite or assertive live region in wrapper mode", () => {
    const politeHtml = renderToStaticMarkup(
      <StatusRegion politeness="polite" className="est-meta">
        <span>Output: 800 × 600 px</span>
      </StatusRegion>
    );
    expect(politeHtml).toContain('role="status" aria-live="polite" aria-atomic="true" class="est-meta"');
    expect(politeHtml).toContain("Output: 800 × 600 px");

    const assertiveHtml = renderToStaticMarkup(
      <StatusRegion politeness="assertive" className="alert-box">
        Error occurred
      </StatusRegion>
    );
    expect(assertiveHtml).toContain('role="alert" aria-live="assertive" aria-atomic="true" class="alert-box"');
  });

  it("throttles high-frequency progress ticks while preserving milestones, intervals, resets, and completion", () => {
    // First update always announces
    expect(shouldAnnounceProgress({ progress: 2, lastProgress: null, now: 1000, lastAnnouncedAt: 0 })).toBe(true);
    // Small fast tick is throttled
    expect(shouldAnnounceProgress({ progress: 10, lastProgress: 2, now: 1200, lastAnnouncedAt: 1000 })).toBe(false);
    // 25% step announces
    expect(shouldAnnounceProgress({ progress: 27, lastProgress: 2, now: 1300, lastAnnouncedAt: 1000 })).toBe(true);
    // Time interval >= 2000ms announces even for small step
    expect(shouldAnnounceProgress({ progress: 30, lastProgress: 27, now: 3500, lastAnnouncedAt: 1300 })).toBe(true);
    // Reaching 100% always announces
    expect(shouldAnnounceProgress({ progress: 100, lastProgress: 92, now: 3600, lastAnnouncedAt: 3500 })).toBe(true);
    // Duplicate 100% tick within interval is throttled
    expect(shouldAnnounceProgress({ progress: 100, lastProgress: 100, now: 3700, lastAnnouncedAt: 3600 })).toBe(false);
    // Restarting a new progress sequence at lower value announces immediately
    expect(shouldAnnounceProgress({ progress: 5, lastProgress: 100, now: 3800, lastAnnouncedAt: 3600 })).toBe(true);
  });
});

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "../types/document";
import {
  ProjectsDrawer,
  handleProjectsDrawerKeyDown,
  type ProjectsDrawerKeyEventLike
} from "./ProjectsDrawer";

const SAMPLE_PROJECT: SessionSummary = {
  id: "proj-1",
  fileName: "portrait.png",
  width: 1024,
  height: 768,
  savedAt: Date.now() - 60_000,
  maskActionCount: 2,
  editCount: 3,
  workspace: "restore",
  estimatedBytes: 120_000
};

function makeKeyEvent(key: string): ProjectsDrawerKeyEventLike & {
  preventDefault: ReturnType<typeof vi.fn<() => void>>;
  stopPropagation: ReturnType<typeof vi.fn<() => void>>;
} {
  return {
    key,
    shiftKey: false,
    preventDefault: vi.fn<() => void>(),
    stopPropagation: vi.fn<() => void>()
  };
}

describe("ProjectsDrawer", () => {
  it("renders the persistent in-drawer Undo banner inside the modal dialog with Undo and Dismiss controls", () => {
    const html = renderToStaticMarkup(
      <ProjectsDrawer
        open={true}
        projects={[SAMPLE_PROJECT]}
        activeProjectId={null}
        totalBytes={120_000}
        budgetBytes={100 * 1024 * 1024}
        busyProjectId={null}
        importing={false}
        disabled={false}
        deletedProjectName="archived-photo.jpg"
        onUndoDeleteProject={() => {}}
        onDismissDeleteUndo={() => {}}
        onClose={() => {}}
        onOpenProject={() => {}}
        onExportProject={() => {}}
        onDeleteProject={() => {}}
        onImportClick={() => {}}
      />
    );

    const dialogStart = html.indexOf('id="projects-drawer"');
    const bannerStart = html.indexOf('class="projects-undo-banner"');
    const dialogEnd = html.lastIndexOf("</aside>");

    expect(dialogStart).toBeGreaterThan(-1);
    expect(bannerStart).toBeGreaterThan(dialogStart);
    expect(bannerStart).toBeLessThan(dialogEnd);

    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain("Deleted <strong>archived-photo.jpg</strong>");
    expect(html).toContain('class="undo-toast-btn">Undo</button>');
    expect(html).toContain('class="undo-toast-dismiss-btn">Dismiss</button>');
    expect(html).not.toContain("undo-toast-progress");
  });

  it("omits the in-drawer Undo banner when no deleted project is pending undo", () => {
    const html = renderToStaticMarkup(
      <ProjectsDrawer
        open={true}
        projects={[SAMPLE_PROJECT]}
        activeProjectId={null}
        totalBytes={120_000}
        budgetBytes={100 * 1024 * 1024}
        busyProjectId={null}
        importing={false}
        disabled={false}
        deletedProjectName={null}
        onUndoDeleteProject={() => {}}
        onDismissDeleteUndo={() => {}}
        onClose={() => {}}
        onOpenProject={() => {}}
        onExportProject={() => {}}
        onDeleteProject={() => {}}
        onImportClick={() => {}}
      />
    );

    expect(html).not.toContain("projects-undo-banner");
  });

  it("cancels an active delete confirmation on Escape before closing the drawer", () => {
    const onCancelDelete = vi.fn<(projectId: string) => void>();
    const onClose = vi.fn<() => void>();
    const event = makeKeyEvent("Escape");

    handleProjectsDrawerKeyDown(event, {
      confirmingDeleteId: "proj-1",
      onCancelDelete,
      onClose,
      container: null
    });

    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(event.stopPropagation).toHaveBeenCalledTimes(1);
    expect(onCancelDelete).toHaveBeenCalledWith("proj-1");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes the drawer on Escape when no delete confirmation is active", () => {
    const onCancelDelete = vi.fn<(projectId: string) => void>();
    const onClose = vi.fn<() => void>();
    const event = makeKeyEvent("Escape");

    handleProjectsDrawerKeyDown(event, {
      confirmingDeleteId: null,
      onCancelDelete,
      onClose,
      container: null
    });

    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(event.stopPropagation).toHaveBeenCalledTimes(1);
    expect(onCancelDelete).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("does not schedule an auto-cancel timeout for delete confirmation", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/components/ProjectsDrawer.tsx"),
      "utf8"
    );
    expect(source).not.toMatch(/setTimeout\s*\([^)]*setConfirmingDeleteId/);
  });

  it("renders checkpoint count toggle on project cards that have saved snapshots", () => {
    const projectWithSnapshots: SessionSummary = {
      ...SAMPLE_PROJECT,
      snapshotCount: 2,
      pinnedSnapshotCount: 1,
      snapshots: [
        {
          id: "snap-1",
          name: "Clean sign removal",
          createdAt: Date.now() - 120_000,
          pinned: true,
          width: 1024,
          height: 768,
          estimatedBytes: 40_000
        },
        {
          id: "snap-2",
          name: "Warm grade",
          createdAt: Date.now() - 60_000,
          pinned: false,
          width: 1024,
          height: 768,
          estimatedBytes: 42_000
        }
      ]
    };

    const html = renderToStaticMarkup(
      <ProjectsDrawer
        open={true}
        projects={[projectWithSnapshots]}
        activeProjectId={null}
        totalBytes={202_000}
        budgetBytes={50 * 1024 * 1024}
        busyProjectId={null}
        importing={false}
        disabled={false}
        onClose={() => {}}
        onOpenProject={() => {}}
        onOpenProjectSnapshot={() => {}}
        onExportProject={() => {}}
        onDeleteProject={() => {}}
        onImportClick={() => {}}
      />
    );

    expect(html).toContain("project-snapshots-toggle");
    expect(html).toContain("2 checkpoints");
  });
});

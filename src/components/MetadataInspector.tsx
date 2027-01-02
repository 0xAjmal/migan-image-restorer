import { useEffect, useRef, useState } from "react";
import type { ExportFormat } from "../utils/exportImage";
import {
  getExportFormatCapabilities,
  isEmbeddedMetadataSupported
} from "../utils/exportValidation";
import type { ExtractedMetadata, MetadataPolicy } from "../utils/imageMetadata";

interface MetadataInspectorProps {
  metadata: ExtractedMetadata | null;
  policy?: MetadataPolicy;
  dpi?: number;
  format?: ExportFormat;
  collapsible?: boolean;
  defaultOpen?: boolean;
  autoFocusClose?: boolean;
  onClose?: () => void;
  className?: string;
}

function formatPrintResolutionValue(
  dpi: number,
  format: ExportFormat | undefined,
  policy: MetadataPolicy | undefined,
  hasExif: boolean
): string {
  if (!format) return `${dpi} DPI`;
  const { printDpiHeader } = getExportFormatCapabilities(format);
  if (printDpiHeader === "jfif") return `${dpi} DPI (JFIF)`;
  if (printDpiHeader === "phys") return `${dpi} DPI (pHYs)`;
  if (printDpiHeader === "exif_optional") {
    return policy !== "strip_all" && hasExif ? `${dpi} DPI (EXIF)` : `${dpi} DPI (no native header)`;
  }
  return `${dpi} DPI (no DPI header)`;
}

export function MetadataInspector({
  metadata,
  policy,
  dpi,
  format,
  collapsible = true,
  defaultOpen = true,
  autoFocusClose = false,
  onClose,
  className
}: MetadataInspectorProps) {
  const [open, setOpen] = useState(defaultOpen);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!collapsible && autoFocusClose) {
      closeBtnRef.current?.focus();
    }
  }, [collapsible, autoFocusClose]);
  const summary = metadata?.summary;
  const hasAnyTags = Boolean(
    summary &&
      (summary.camera ||
        summary.dateTaken ||
        summary.colorProfile ||
        summary.attribution ||
        summary.hasGps ||
        summary.hasExif ||
        summary.hasIptc ||
        summary.hasIcc ||
        summary.hasXmp)
  );

  const embeddedMetadataSupported = format ? isEmbeddedMetadataSupported(format) : true;
  let locationText = "No GPS data";
  let locationTone: "muted" | "warn" = "muted";
  if (summary?.hasGps) {
    locationTone = "warn";
    if (!embeddedMetadataSupported || policy === "strip_gps" || policy === "strip_all") {
      locationText = "GPS detected (will be stripped)";
    } else if (policy === "preserve_all") {
      locationText = "GPS detected (will be preserved)";
    } else {
      locationText = "GPS coordinates detected";
    }
  }

  return (
    <div className={`metadata-inspector${className ? ` ${className}` : ""}`}>
      {collapsible ? (
        <button
          type="button"
          className="metadata-inspector-head"
          aria-expanded={open}
          onClick={() => setOpen(v => !v)}
        >
          <span className="metadata-inspector-title">Metadata Inspector</span>
          <span className="metadata-inspector-chevron" aria-hidden="true">
            {open ? "▴" : "▾"}
          </span>
        </button>
      ) : (
        <div className="metadata-inspector-head static">
          <span className="metadata-inspector-title">Metadata Inspector</span>
          {onClose && (
            <button
              ref={closeBtnRef}
              type="button"
              className="subtle small-btn"
              onClick={onClose}
              aria-label="Close metadata inspector"
            >
              ✕
            </button>
          )}
        </div>
      )}

      {(!collapsible || open) && (
        <div className="metadata-inspector-body">
          <div className="metadata-inspector-row">
            <span className="metadata-inspector-label">Camera</span>
            <span className="metadata-inspector-value" title={summary?.camera || undefined}>
              {summary?.camera || "Not recorded"}
            </span>
          </div>
          <div className="metadata-inspector-row">
            <span className="metadata-inspector-label">Date Taken</span>
            <span className="metadata-inspector-value" title={summary?.dateTaken || undefined}>
              {summary?.dateTaken || "Not recorded"}
            </span>
          </div>
          <div className="metadata-inspector-row">
            <span className="metadata-inspector-label">Color Profile</span>
            <span className="metadata-inspector-value" title={summary?.colorProfile || undefined}>
              {summary?.colorProfile || "sRGB (default)"}
            </span>
          </div>
          <div className="metadata-inspector-row">
            <span className="metadata-inspector-label">Attribution</span>
            <span className="metadata-inspector-value" title={summary?.attribution || undefined}>
              {summary?.attribution || "None"}
            </span>
          </div>
          <div className="metadata-inspector-row">
            <span className="metadata-inspector-label">Location</span>
            <span
              className={`metadata-inspector-value${
                locationTone === "warn" ? " metadata-gps-warn" : " metadata-muted"
              }`}
            >
              {locationText}
            </span>
          </div>
          {dpi !== undefined && (
            <div className="metadata-inspector-row">
              <span className="metadata-inspector-label">Print Resolution</span>
              <span className="metadata-inspector-value metadata-accent">
                {formatPrintResolutionValue(dpi, format, policy, Boolean(summary?.hasExif))}
              </span>
            </div>
          )}

          {!hasAnyTags && (
            <div className="metadata-inspector-note">
              No embedded EXIF, IPTC, or ICC metadata found in source image.
            </div>
          )}
          {metadata?.malformed && (
            <div className="metadata-inspector-note warn">
              Some source metadata headers were malformed; export will fall back safely if needed.
            </div>
          )}
          {metadata?.truncated && (
            <div className="metadata-inspector-note">
              Metadata payload was compacted to fit the 256 KB project storage budget.
            </div>
          )}
        </div>
      )}
    </div>
  );
}

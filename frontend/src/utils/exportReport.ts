/**
 * Turns the hidden light-theme report layout into a PNG or a single-page PDF.
 * Libraries are imported lazily so they never weigh down the main bundle.
 */

export type ReportFormat = "png" | "pdf";

const PIXEL_RATIO = 2;

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "workout";
}

export function reportFileName(exerciseName: string, completedAt: number, ext: ReportFormat): string {
  const d = new Date(completedAt);
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return `knyt-${slug(exerciseName)}-report-${stamp}.${ext}`;
}

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

async function renderPng(node: HTMLElement): Promise<{ dataUrl: string; width: number; height: number }> {
  const { toPng } = await import("html-to-image");
  // Make sure web fonts are ready so the capture doesn't fall back to defaults.
  try { await (document as any).fonts?.ready; } catch { /* ignore */ }
  const width = node.offsetWidth;
  const height = node.offsetHeight;
  const opts = { pixelRatio: PIXEL_RATIO, cacheBust: true, backgroundColor: "#f4f8fc", width, height };
  // First pass warms up fonts/images inside the clone; the second is the real shot.
  await toPng(node, opts).catch(() => undefined);
  const dataUrl = await toPng(node, opts);
  return { dataUrl, width, height };
}

export async function exportReport(node: HTMLElement, format: ReportFormat, filename: string): Promise<void> {
  const { dataUrl, width, height } = await renderPng(node);

  if (format === "png") {
    const blob = await (await fetch(dataUrl)).blob();
    saveBlob(blob, filename);
    return;
  }

  const { jsPDF } = await import("jspdf");
  // One tall page that exactly matches the on-screen layout (no awkward page breaks).
  const pdf = new jsPDF({
    orientation: width > height ? "landscape" : "portrait",
    unit: "px",
    format: [width, height],
    hotfixes: ["px_scaling"],
    compress: true,
  });
  pdf.addImage(dataUrl, "PNG", 0, 0, width, height, undefined, "FAST");
  pdf.setProperties({ title: filename.replace(/\.pdf$/, ""), creator: "KNYT.FIT" });
  pdf.save(filename);
}

import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_EXPORT_DIR = join(homedir(), ".no-mans-folly-mcp", "exports");

/**
 * Returns the path of the saved file. This never overwrites existing files.
 */
export function saveExportedSvg(dir: string, sheetName: string, svg: string, now = new Date()): string {
  mkdirSync(dir, { recursive: true });
  const base = `${escapeName(sheetName)}-${now.toISOString().replace(/\D/g, "").slice(0, 14)}`;
  for (let i = 0; ; i++) {
    const path = join(dir, `${base}${i ? `-${i}` : ""}.svg`);
    try {
      writeFileSync(path, svg, { flag: "wx" });
      return path;
    } catch (e: any) {
      if (e?.code !== "EEXIST") throw e;
    }
  }
}

// Sheet names can contain any characters, but only letters and numbers of any language are safe for file names.
function escapeName(name: string): string {
  const escaped = name.replace(/[^\p{L}\p{M}\p{N}_-]+/gu, "_");
  return Array.from(escaped).slice(0, 50).join("") || "sheet";
}

import type { AssetSearchIndex } from "../utils/assetSearch";
import { uint8ArrayToString } from "../utils/yjs";

export const DEFAULT_ASSETS_URL = "https://assets.no-mans-folly.com/";
export const ICON_SETS = ["aws", "gcp"] as const;
export type IconSet = (typeof ICON_SETS)[number];

const INDEX_LIFETIME = 60 * 60 * 1000;
const FETCH_TIMEOUT = 8000;
const FAILURE_LIFETIME = 60 * 1000;
const SET_WORDS: { [word: string]: IconSet } = { aws: "aws", amazon: "aws", gcp: "gcp", google: "gcp" };
// Words that people often add, but names of icons don't always have.
const OPTIONAL_WORDS = new Set([...Object.keys(SET_WORDS), "cloud", "service", "services", "icon", "logo"]);

type IconIndex = { [name: string]: IconIndex | string };

export type Icon = {
  /** Unique among all sets. e.g. "aws/AWS-Lambda" */
  name: string;
  set: IconSet;
  assetId: string;
  path: string;
  nameWords: string[];
  /** Other names split into words */
  aka: string[][];
  /** Related terms split into words */
  tags: string[][];
  directoryWords: string[];
  /** Icons for whole services rather than their details */
  primary: boolean;
  /** Set true when a preceding icon has the same name. Sheets can have this icon, but it can't be found by name. */
  duplicated?: boolean;
};

export type IconFile = { data: string; type: string };

type Option = {
  baseUrl?: string;
  fetch?: typeof fetch;
  now?: () => number;
};

/**
 * Provides the same icons as the ones in the shape library of the app.
 * Everything is fetched on demand, so that new icons are available without releasing this package.
 */
export function newIconLibrary(option: Option = {}) {
  const baseUrl = (option.baseUrl ?? DEFAULT_ASSETS_URL).replace(/\/*$/, "/");
  const fetchFn = option.fetch ?? fetch;
  const now = option.now ?? Date.now;

  const loaded = new Map<IconSet, { icons: Icon[]; at: number }>();
  const failedAt = new Map<IconSet, number>();
  const loading = new Map<IconSet, Promise<Icon[]>>();
  // IDs change when files are updated, but sheets can still have old ones.
  const iconsByAssetId = new Map<string, Icon>();
  const files = new Map<string, Promise<IconFile>>();

  async function request(path: string): Promise<Response> {
    const url = baseUrl + path.split("/").map(encodeURIComponent).join("/");
    try {
      return await fetchFn(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT) });
    } catch (e: any) {
      throw new Error(`Couldn't get icons from ${baseUrl}. Check the network: ${e?.cause?.message ?? e?.message}`, {
        cause: e,
      });
    }
  }

  async function fetchIcons(set: IconSet): Promise<Icon[]> {
    const [indexRes, searchIndex] = await Promise.all([
      request(`shapes/${set}/index.json`),
      // Icons are still available by their name without "aka" and "tags".
      request(`shapes/${set}/search.json`)
        .then<AssetSearchIndex>((res) => (res.ok ? res.json() : {}))
        .catch(() => ({})),
    ]);
    if (!indexRes.ok) throw new Error(`Couldn't get the list of icons from ${baseUrl}: ${indexRes.status}`);
    return parseIconIndex(set, await indexRes.json(), searchIndex);
  }

  async function loadSet(set: IconSet): Promise<Icon[]> {
    const current = loaded.get(set);
    if (current && now() - current.at < INDEX_LIFETIME) return current.icons;

    let promise = loading.get(set);
    if (!promise) {
      promise = fetchIcons(set)
        .then((icons) => {
          loaded.set(set, { icons, at: now() });
          icons.forEach((icon) => iconsByAssetId.set(icon.assetId, icon));
          return icons;
        })
        .catch((e) => {
          failedAt.set(set, now());
          if (current) return current.icons;
          throw e;
        })
        .finally(() => loading.delete(set));
      loading.set(set, promise);
    }
    return promise;
  }

  async function loadIcons(sets: readonly IconSet[] = ICON_SETS): Promise<Icon[]> {
    return (await Promise.all(sets.map(loadSet))).flat();
  }

  async function search(query: string, set?: IconSet, limit = 10): Promise<IconSearchResult> {
    return searchIcons(await loadIcons(set ? [set] : undefined), query, limit);
  }

  /**
   * Returns the icon having the exact name, and makes sure that its file is available.
   */
  async function getIcon(name: string): Promise<Icon> {
    const set = ICON_SETS.find((s) => name.toLowerCase().startsWith(`${s}/`));
    const icons = await loadIcons(set ? [set] : undefined);
    const icon = icons.find((i) => !i.duplicated && i.name.toLowerCase() === name.toLowerCase());
    if (!icon) {
      const candidates = searchIcons(icons, set ? name.slice(set.length + 1) : name, 5).icons.map((i) => i.name);
      const hint = candidates.length > 0 ? `Similar ones: ${candidates.join(", ")}` : "Use find_icons to find its name";
      throw new Error(`Icon not found: ${name}. ${hint}`);
    }
    await loadFile(icon);
    return icon;
  }

  function loadFile(icon: Icon): Promise<IconFile> {
    let file = files.get(icon.assetId);
    if (!file) {
      file = request(icon.path).then(async (res) => {
        const text = res.ok ? await res.text() : "";
        if (!text.includes("<svg")) throw new Error(`Couldn't get the file of the icon: ${icon.name} (${res.status})`);
        return { data: uint8ArrayToString(new TextEncoder().encode(text)), type: "image/svg+xml" };
      });
      file.catch(() => files.delete(icon.assetId));
      files.set(icon.assetId, file);
    }
    return file;
  }

  /**
   * Returns undefined when the asset isn't an icon. e.g. images added by the user
   */
  async function getFileByAssetId(assetId: string): Promise<IconFile | undefined> {
    if (!isIconAssetId(assetId)) return;
    if (!iconsByAssetId.has(assetId)) await loadIcons();
    const icon = iconsByAssetId.get(assetId);
    return icon ? loadFile(icon) : undefined;
  }

  /**
   * Returns names of icons among the assets. Other assets are ignored.
   */
  async function getNames(assetIds: string[]): Promise<Map<string, string>> {
    const ids = assetIds.filter(isIconAssetId);
    if (ids.some((id) => !iconsByAssetId.has(id))) {
      // Sheets are readable without names of icons.
      // Avoid waiting for the network every time while it's unavailable.
      const sets = ICON_SETS.filter((set) => now() - (failedAt.get(set) ?? -Infinity) >= FAILURE_LIFETIME);
      await Promise.all(sets.map((set) => loadSet(set).catch(() => undefined)));
    }
    return new Map(
      ids.flatMap((id) => {
        const icon = iconsByAssetId.get(id);
        return icon ? [[id, icon.name]] : [];
      }),
    );
  }

  return { search, getIcon, getFileByAssetId, getNames };
}
export type IconLibrary = ReturnType<typeof newIconLibrary>;

/**
 * IDs are generated by "build.ts" of "no-mans-folly-assets".
 */
export function isIconAssetId(assetId: string): boolean {
  return /^s[\w-]{12}\.svg$/.test(assetId);
}

export function parseIconIndex(set: IconSet, index: IconIndex, searchIndex: AssetSearchIndex = {}): Icon[] {
  const icons: Icon[] = [];
  const primaryByName = new Map<string, boolean>();
  function step(node: IconIndex, directories: string[]) {
    Object.entries(node).forEach(([key, value]) => {
      if (typeof value !== "string") {
        step(value, [...directories, key]);
        return;
      }
      if (!key.endsWith(".svg")) return;

      const primary = set !== "aws" || key.startsWith("Arch_");
      let name = `${set}/${getIconName(key)}`;
      if (primaryByName.get(name) === !primary) name += primary ? "_Service" : "_Resource";
      // Some services belong to two or more categories with the same icon.
      const duplicated = primaryByName.has(name) || undefined;
      primaryByName.set(name, primary);
      icons.push({
        name,
        set,
        assetId: value,
        path: ["shapes", set, ...directories, key].join("/"),
        nameWords: toWords(getIconName(key)),
        aka: (searchIndex[key]?.aka ?? []).map(toWords),
        tags: (searchIndex[key]?.tags ?? []).map(toWords),
        directoryWords: directories.flatMap(toWords),
        primary,
        duplicated,
      });
    });
  }
  step(index, []);
  return icons;
}

/**
 * e.g. "Res_Amazon-EC2_Instance_48.svg" => "Amazon-EC2_Instance"
 * AWS has two colors for some icons. The one for light backgrounds takes the plain name.
 */
function getIconName(fileName: string): string {
  return fileName
    .replace(/\.svg$/, "")
    .replace(/^Arch-Category_(.+)$/, "$1_Category")
    .replace(/^(Arch|Res)_/, "")
    .replace(/_\d+(?=$|_Dark$|_Light$|_Category$)/, "")
    .replace(/_Light$/, "");
}

function toWords(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((s) => s);
}

export type IconSearchResult = {
  icons: Icon[];
  /** Set true when no icon matches all words */
  partial?: boolean;
};

/**
 * When no icon matches all words, ones matching the most words are returned.
 */
export function searchIcons(icons: Icon[], query: string, limit: number): IconSearchResult {
  const words = Array.from(new Set(toWords(query)));
  const sets = new Set(words.flatMap((w) => (Object.hasOwn(SET_WORDS, w) ? [SET_WORDS[w]] : [])));
  const required = words.filter((w) => !OPTIONAL_WORDS.has(w));
  const keys = required.length > 0 ? required : words;
  if (keys.length === 0) return { icons: [] };

  // e.g. "big query" for "bigquery", "cloud front" for "cloudfront"
  const joinedWords = [keys, words.filter((w) => !Object.hasOwn(SET_WORDS, w))]
    .filter((list) => list.length > 1)
    .map((list) => list.join(""));
  const phrase = keys.join(" ");

  const hits = icons.flatMap((icon) => {
    if (icon.duplicated || (sets.size > 0 && !sets.has(icon.set))) return [];

    const scores = keys.map((w) => getWordScore(icon, w));
    const terms = [...icon.aka, ...icon.tags];
    const isPhrase = terms.some((n) => n.length > 1 && n.join(" ") === phrase);
    const isJoined = joinedWords.some((w) => icon.nameWords.includes(w) || terms.some((n) => n.join("") === w));
    const isMatched = isPhrase || isJoined;
    const count = isMatched ? keys.length : scores.filter((s) => s > 0).length;
    if (count === 0) return [];

    const score = scores.reduce((a, b) => a + b, 0) / keys.length + (isMatched ? 5 : 0);
    const exact = icon.nameWords.every((w) => words.includes(w) || Object.hasOwn(SET_WORDS, w)) ? 2 : 0;
    // Other names represent the whole name.
    const isWhole = isPhrase || keys.some((w) => hasTerm(icon.aka, w));
    const extra = isWhole ? 0 : icon.nameWords.filter((w) => !words.includes(w) && !OPTIONAL_WORDS.has(w)).length;
    const dark = icon.name.endsWith("_Dark") && !words.includes("dark") ? 1 : 0;
    return [{ icon, count, score: score + exact + (icon.primary ? 1 : 0) - extra * 0.3 - dark }];
  });
  const maxCount = Math.max(...hits.map((h) => h.count));
  return {
    icons: hits
      .filter((h) => h.count === maxCount)
      .sort((a, b) => b.score - a.score || a.icon.name.localeCompare(b.icon.name))
      .slice(0, limit)
      .map((h) => h.icon),
    partial: hits.length > 0 && maxCount < keys.length ? true : undefined,
  };
}

function hasTerm(terms: string[][], word: string): boolean {
  return terms.some((t) => t.length === 1 && t[0] === word);
}

function getWordScore(icon: Icon, word: string): number {
  // e.g. "s3"
  if (hasTerm(icon.aka, word)) return 5;
  if (icon.nameWords.includes(word)) return 4;
  if (hasTerm(icon.tags, word)) return 4;
  const words = [...icon.nameWords, ...icon.aka.flat(), ...icon.tags.flat()];
  // e.g. "function" and "functions"
  if (words.some((w) => isSimilar(w, word) || (isSimilar(word, w) && word.length - w.length <= 2))) return 3;
  if (icon.directoryWords.includes(word)) return 1;
  return word.length >= 4 && words.some((w) => w.includes(word)) ? 1 : 0;
}

function isSimilar(word: string, prefix: string): boolean {
  return word === prefix || (prefix.length >= 3 && word.startsWith(prefix));
}

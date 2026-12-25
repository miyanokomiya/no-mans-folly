/**
 * Content of "search.json" in each directory of assets. Keys are file names.
 */
export type AssetSearchIndex = {
  [fileName: string]: {
    /** Other names for the same thing. e.g. "sqs" */
    aka?: string[];
    /** Related words. e.g. "queue" */
    tags?: string[];
  };
};

/**
 * Returns the text that keywords are searched in. Keywords are supposed to be in lowercase.
 */
export function getAssetSearchText(pathTag: string, words?: AssetSearchIndex[string]): string {
  return [pathTag, ...(words?.aka ?? []), ...(words?.tags ?? [])].join(" ").toLowerCase();
}

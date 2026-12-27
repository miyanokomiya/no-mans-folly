import { createContext } from "react";

/** IDs of sheets that AI clients changed and the user hasn't opened since then. */
export const AiChangedSheetsContext = createContext<ReadonlySet<string>>(new Set());

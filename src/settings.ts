import { isAbsolute } from "node:path";

export type ReadSettings = {
  /** Limit on the whole reply, including the listing and truncation notes. */
  maxReadChars: number;
  /** Where `read` saves every file it fetches; null to return text only. */
  saveDir: string | null;
};

const DEFAULT_MAX_READ_CHARS = 20_000;

/** The `read` tool's plugin options, or why they're invalid. */
export const readSettings = (options: Readonly<Record<string, unknown>>): ReadSettings | string => {
  const maxReadChars = options["maxReadChars"] ?? DEFAULT_MAX_READ_CHARS;
  const saveDir = options["saveDir"] ?? null;
  if (typeof maxReadChars !== "number" || !Number.isSafeInteger(maxReadChars) || maxReadChars < 1) {
    return "maxReadChars must be a positive whole number";
  }
  if (saveDir !== null && (typeof saveDir !== "string" || !isAbsolute(saveDir))) {
    return "saveDir must be an absolute path";
  }
  return { maxReadChars, saveDir };
};

import type { Artifact, ArtifactFile } from "claude-artifacts-sdk";

import { saveFiles } from "./save.js";
import type { ReadSettings } from "./settings.js";

const LIST_LIMIT = 50;

const listed = <T>(items: T[], describe: (item: T) => string): string[] => {
  const lines = items.slice(0, LIST_LIMIT).map(describe);
  if (items.length > LIST_LIMIT) {
    lines.push(`…and ${items.length - LIST_LIMIT} more`);
  }
  return lines;
};

const kib = (bytes: number | null): string =>
  bytes === null ? "" : `${Math.ceil(bytes / 1024)} KiB`;

const fileText = (artifact: Artifact, path: string, file: ArtifactFile | undefined): string => {
  if (file === undefined) {
    const skipped = artifact.skipped.find((entry) => entry.path === path);
    return skipped === undefined
      ? `${path} isn't one of its files.`
      : `${path} wasn't read (${skipped.reason}).`;
  }
  return file.encoding === "utf8"
    ? file.text
    : `${path} is binary (${file.contentType ?? "unknown type"}, ${kib(file.bytes.byteLength)}).`;
};

const capped = (text: string, max: number, note: string): string => {
  if (text.length <= max) {
    return text;
  }
  const suffix = note.length <= max ? note : "…".slice(0, max);
  return text.slice(0, max - suffix.length).replace(/[\uD800-\uDBFF]$/, "") + suffix;
};

export const readReply = async (
  artifact: Artifact,
  path: string,
  { maxReadChars: max, saveDir }: ReadSettings,
): Promise<string> => {
  const saved = saveDir === null ? null : await saveFiles(saveDir, artifact);
  const lines = [
    `"${artifact.title ?? "Untitled"}", version ${artifact.version}; ${artifact.audience ?? "unknown"} audience, your role ${artifact.role ?? "unknown"}`,
    artifact.url,
    `Files (${artifact.manifest.length}):`,
    ...listed(artifact.manifest, (entry) => {
      const where = saved?.get(entry.path);
      return `- ${entry.path}  ${entry.contentType ?? "?"}  ${kib(entry.size)}${where === undefined ? "" : `  saved: ${where}`}`.trimEnd();
    }),
  ];
  if (saved !== null && artifact.skipped.length > 0) {
    lines.push(
      "Not read:",
      ...listed(artifact.skipped, (entry) => `- ${entry.path}: ${entry.reason}`),
    );
  }
  const file = artifact.files.find((entry) => entry.path === path);
  const title = `\n\n--- ${path}${file === undefined ? "" : ` (${file.from})`} ---\n`;
  const text = fileText(artifact, path, file);
  const listing = lines.join("\n");
  if (listing.length + title.length + text.length <= max) {
    return listing + title + text;
  }
  const head = capped(listing, Math.floor(max / 2), "\n[listing cut]") + title;
  const where = saved?.get(path);
  const note = `\n[cut: ${text.length} characters total${where === undefined ? "" : `; the whole file is ${where}`}]`;
  return head.length >= max
    ? capped(head + text.slice(0, 1), max, "\n[reply cut]")
    : head + capped(text, max - head.length, note);
};

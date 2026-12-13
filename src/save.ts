import { constants } from "node:fs";
import { mkdir, open, rename, rm } from "node:fs/promises";
import { join } from "node:path";

import type { ArtifactFile } from "claude-artifacts-sdk";

const NAME_MAX = 128;

/** A flat file name for an artifact's file: no directories, so no traversal, and unique per artifact. */
export const savedName = (uuid: string, index: number, path: string): string =>
  `artifact-${uuid}-${index}-${path.replaceAll(/[^\w.-]/g, "_")}`.slice(0, NAME_MAX);

const bytesOf = (file: ArtifactFile): Uint8Array =>
  file.encoding === "utf8" ? new TextEncoder().encode(file.text) : file.bytes;

// Written to a fresh file that refuses to follow a link, then renamed over the
// name, which replaces a symlink there instead of writing through it.
const writeNew = async (dir: string, name: string, bytes: Uint8Array): Promise<string> => {
  const target = join(dir, name);
  const temp = join(dir, `.${name}.${crypto.randomUUID()}.tmp`);
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;
  const handle = await open(temp, flags, 0o644);
  try {
    await handle.writeFile(bytes);
  } finally {
    await handle.close();
  }
  try {
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
  return target;
};

/** Saves each file under `dir`; returns where each one landed, in order. */
export const saveFiles = async (
  dir: string,
  uuid: string,
  files: readonly ArtifactFile[],
): Promise<string[]> => {
  await mkdir(dir, { recursive: true });
  const saved: string[] = [];
  for (const [index, file] of files.entries()) {
    saved.push(await writeNew(dir, savedName(uuid, index, file.path), bytesOf(file)));
  }
  return saved;
};

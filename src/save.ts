import { constants } from "node:fs";
import { mkdir, open, realpath, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";

import type { ArtifactFile } from "claude-artifacts-sdk";

const NAME_MAX = 200;
const { O_CREAT, O_DIRECTORY, O_EXCL, O_NOFOLLOW, O_RDONLY, O_WRONLY } = constants;

/**
 * A flat file name for one file of one read: no directories, so no traversal, and
 * the version and read ID keep two reads, even of the same version, apart.
 */
export const savedName = (
  uuid: string,
  version: string,
  readId: string,
  index: number,
  path: string,
): string =>
  `artifact-${uuid}-${version}-${readId}-${index}-${path.replaceAll(/[^\w.-]/g, "_")}`.slice(
    0,
    NAME_MAX,
  );

const bytesOf = (file: ArtifactFile): Uint8Array =>
  file.encoding === "utf8" ? new TextEncoder().encode(file.text) : file.bytes;

const codeOf = (error: unknown): string | null =>
  error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : null;

// The save directory is opened once without following a link, and every file is
// written through that open directory (`/proc/self/fd`), so swapping the
// directory for a link mid-read reaches nothing outside it. Where there's no
// /proc, the path is used only while it still resolves to the opened directory.
const pinDirectory = async (dir: string): Promise<{ base: string; close: () => Promise<void> }> => {
  await mkdir(dir, { recursive: true });
  const handle = await open(dir, O_RDONLY | O_DIRECTORY | O_NOFOLLOW).catch((error: unknown) => {
    throw new Error(
      codeOf(error) === "ELOOP" || codeOf(error) === "ENOTDIR"
        ? `saveDir ${dir} must be a real directory, not a symlink or a file`
        : `can't open saveDir ${dir}`,
    );
  });
  const opened = await handle.stat();
  const proc = `/proc/self/fd/${handle.fd}`;
  const viaProc = await stat(proc).then(
    (info) => info.ino === opened.ino && info.dev === opened.dev,
    () => false,
  );
  if (!viaProc) {
    const now = await stat(await realpath(dir));
    if (now.ino !== opened.ino || now.dev !== opened.dev) {
      await handle.close();
      throw new Error(`saveDir ${dir} changed while it was opened`);
    }
  }
  return { base: viaProc ? proc : dir, close: () => handle.close() };
};

// A fresh temp file that refuses to follow a link, renamed into place once
// complete, so a reader never sees a half-written file.
const writeNew = async (base: string, name: string, bytes: Uint8Array): Promise<void> => {
  const temp = join(base, `.${name.slice(0, 150)}.${crypto.randomUUID()}.tmp`);
  const handle = await open(temp, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o644);
  try {
    await handle.writeFile(bytes);
  } finally {
    await handle.close();
  }
  try {
    await rename(temp, join(base, name));
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
};

/** Saves each file of one read under `dir`; returns where each one landed, in order. */
export const saveFiles = async (
  dir: string,
  artifact: { uuid: string; version: string },
  files: readonly ArtifactFile[],
): Promise<string[]> => {
  const readId = crypto.randomUUID().slice(0, 8);
  const pinned = await pinDirectory(dir);
  try {
    const saved: string[] = [];
    for (const [index, file] of files.entries()) {
      const name = savedName(artifact.uuid, artifact.version, readId, index, file.path);
      await writeNew(pinned.base, name, bytesOf(file));
      saved.push(join(dir, name));
    }
    return saved;
  } finally {
    await pinned.close();
  }
};

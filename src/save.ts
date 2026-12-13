import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";

import type { Artifact, ArtifactFile } from "claude-artifacts-sdk";

const NAME_MAX = 200;
const TEMP_NAME = /^\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tmp$/;
const TEMP_MAX_AGE_MS = 60 * 60 * 1000;
const { O_CREAT, O_DIRECTORY, O_EXCL, O_NOFOLLOW, O_NONBLOCK, O_RDONLY, O_WRONLY } = constants;

// Version IDs can contain hyphens but not dots. Keep the index before the lossy path.
export const savedName = (uuid: string, version: string, index: number, path: string): string =>
  `artifact-${uuid}-${version}.${index}-${path.replaceAll(/[^\w.-]/g, "_")}`.slice(0, NAME_MAX);

const bytesOf = (file: ArtifactFile): Uint8Array =>
  file.encoding === "utf8" ? new TextEncoder().encode(file.text) : file.bytes;

const codeOf = (error: unknown): string | null =>
  error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : null;

// The save directory is opened once without following a link, and every file is
// written through that open directory (`/proc/self/fd`), so swapping the
// directory for a link mid-read reaches nothing outside it. Where there's no
// /proc, the path is used only while it still resolves to the opened directory.
const pinDirectory = async (
  saveDir: string,
): Promise<{ base: string; close: () => Promise<void> }> => {
  // A trailing slash or /. would make O_NOFOLLOW check the wrong component.
  const dir = join(saveDir, ".");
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

const removeStaleTemps = async (base: string): Promise<void> => {
  const cutoff = Date.now() - TEMP_MAX_AGE_MS;
  for (const name of await readdir(base)) {
    if (!TEMP_NAME.test(name)) {
      continue;
    }
    const path = join(base, name);
    const info = await lstat(path, { throwIfNoEntry: false });
    if (info?.isFile() && info.mtimeMs < cutoff) {
      await rm(path, { force: true });
    }
  }
};

const matches = async (path: string, bytes: Uint8Array): Promise<boolean> => {
  try {
    const handle = await open(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    try {
      const info = await handle.stat();
      return info.isFile() && info.size === bytes.length && (await handle.readFile()).equals(bytes);
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (codeOf(error) === "ENOENT" || codeOf(error) === "ELOOP") {
      return false;
    }
    throw error;
  }
};

const save = async (base: string, name: string, bytes: Uint8Array): Promise<void> => {
  const target = join(base, name);
  if (await matches(target, bytes)) {
    return;
  }
  const temp = join(base, `.${crypto.randomUUID()}.tmp`);
  const handle = await open(temp, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o644);
  try {
    try {
      await handle.writeFile(bytes);
    } finally {
      await handle.close();
    }
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
};

/** Saves each file of one read under `dir`; returns where each one landed, in order. */
export const saveFiles = async (dir: string, artifact: Artifact): Promise<string[]> => {
  const pinned = await pinDirectory(dir);
  try {
    await removeStaleTemps(pinned.base);
    const saved: string[] = [];
    // The SDK returns files in manifest order, omitting failed downloads.
    for (const [index, entry] of artifact.manifest.entries()) {
      const file = artifact.files[saved.length];
      if (file?.path !== entry.path) {
        continue;
      }
      const name = savedName(artifact.uuid, artifact.version, index, file.path);
      await save(pinned.base, name, bytesOf(file));
      saved.push(join(dir, name));
    }
    return saved;
  } finally {
    await pinned.close();
  }
};

import { constants } from "node:fs";
import { lstat, open, stat } from "node:fs/promises";
import { join } from "node:path";

// Keep the handle open while descendants are accessed through /proc/self/fd.
// Without procfs, check the path still names the directory we opened.
export const withDirectory = async <T>(
  path: string,
  run: (base: string) => Promise<T>,
): Promise<T> => {
  // A trailing slash or /. would make O_NOFOLLOW check the wrong component.
  const dir = join(path, ".");
  await using handle = await open(
    dir,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  const opened = await handle.stat();
  const proc = `/proc/self/fd/${handle.fd}`;
  const pinned = await stat(proc, { throwIfNoEntry: false });
  if (pinned?.dev === opened.dev && pinned.ino === opened.ino) {
    return await run(proc);
  }
  const current = await lstat(dir);
  if (current.dev !== opened.dev || current.ino !== opened.ino) {
    throw new Error(`${dir} changed while it was opened`);
  }
  return await run(dir);
};

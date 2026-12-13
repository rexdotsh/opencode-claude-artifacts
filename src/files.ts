import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { basename, join, posix } from "node:path";

import { contentTypeForPath, type PublishFile } from "claude-artifacts-sdk";

import { withDirectory } from "./directory.js";

type Selection = {
  files: (PublishFile & { content: Uint8Array })[];
  skipped: string[];
};

const HTML = /\.html?$/i;
const TITLE_RE = /<title\b[^>]*>([\s\S]*?)<\/title>/i;

const titleOf = (page: Uint8Array, fallback: string): string => {
  const head = new TextDecoder().decode(page.subarray(0, 8192));
  const title = TITLE_RE.exec(head)?.[1]?.replaceAll(/\s+/g, " ").trim() ?? "";
  return title === "" ? fallback : title.slice(0, 200);
};

const readLocal = async (path: string): Promise<Uint8Array> => {
  // A symlink can replace a directory entry after readdir.
  await using file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  return await file.readFile();
};

const walk = (dir: string, subdir: string, out: Selection): Promise<void> =>
  withDirectory(dir, async (base) => {
    const entries = await readdir(base, { withFileTypes: true });
    for (const entry of entries.toSorted((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") {
        continue;
      }
      const path = posix.join(subdir, entry.name);
      const child = join(base, entry.name);
      if (entry.isSymbolicLink()) {
        out.skipped.push(`${path} (a symlink; copy the file in instead)`);
      } else if (entry.isDirectory()) {
        await walk(child, path, out);
      } else if (entry.isFile()) {
        const contentType = contentTypeForPath(path);
        if (contentType === null) {
          out.skipped.push(`${path} (no content type for its extension)`);
        } else {
          out.files.push({ path, content: await readLocal(child), contentType });
        }
      }
    }
  });

export const localFiles = async (
  path: string,
): Promise<(Selection & { title: string }) | string> => {
  const stat = await lstat(path, { throwIfNoEntry: false });
  if (stat === undefined) {
    return `${path} doesn't exist`;
  }
  if (stat.isFile()) {
    if (!HTML.test(path)) {
      return `${path} isn't an .html file; publish an HTML page or a directory with an index.html`;
    }
    const page = await readLocal(path);
    return {
      files: [{ path: "index.html", content: page }],
      skipped: [],
      title: titleOf(page, basename(path).replace(HTML, "")),
    };
  }
  if (!stat.isDirectory()) {
    return `${path} is neither a file nor a directory`;
  }
  const out: Selection = { files: [], skipped: [] };
  await walk(path, "", out);
  const page = out.files.find((file) => file.path === "index.html");
  if (page === undefined) {
    return `${path} has no index.html`;
  }
  return { ...out, title: titleOf(page.content, basename(path)) };
};

import { isAbsolute, resolve } from "node:path";

import {
  type Artifact,
  deleteArtifact,
  type Failure,
  listArtifacts,
  listVersions,
  publishArtifact,
  readArtifact,
  type Result,
  shareArtifact,
  type Sharing,
} from "claude-artifacts-sdk";
import { Schema } from "effect";

import { localFiles } from "./files.js";
import { saveFiles } from "./save.js";
import type { ReadSettings } from "./settings.js";
import type { TokenLoader } from "./token.js";

export const DELETE_ACTION = "claude_artifact_delete";
const PUBLISH_ACTION = "claude_artifact_publish";
const NOT_SHARED =
  "New artifacts are private, and the API can't share them more widely: share one with your organization or people from its Share menu on claude.ai.";

const url = Schema.String.annotate({
  description:
    "The artifact's claude.ai link (claude.ai/artifact/<id> or claude.ai/code/artifact/<uuid>) or its UUID",
});

export const inputs = {
  read: Schema.Struct({
    url,
    path: Schema.optional(
      Schema.String.annotate({
        description: "A published file to read, e.g. app.js; defaults to index.html",
      }),
    ),
  }),
  publish: Schema.Struct({
    path: Schema.String.annotate({
      description:
        "An .html file, or a directory with an index.html and the files it uses; relative to the project",
    }),
    url: Schema.optional(
      url.annotate({ description: "An artifact of yours to update instead of creating one" }),
    ),
    title: Schema.optional(
      Schema.String.annotate({ description: "Defaults to the page's <title>, else the file name" }),
    ),
    mode: Schema.optional(
      Schema.Literals(["patch", "replace"]).annotate({
        description:
          "On an update: patch (default) keeps published files left out, replace makes these files the whole artifact",
      }),
    ),
  }),
  list: Schema.Struct({
    scope: Schema.optional(
      Schema.Literals(["mine", "shared", "all"]).annotate({
        description: "mine (default), shared with you, or all",
      }),
    ),
    pageToken: Schema.optional(
      Schema.String.annotate({ description: "The next-page token an earlier listing ended with" }),
    ),
  }),
  url: Schema.Struct({ url }),
  unshare: Schema.Struct({
    url,
    remove: Schema.optional(
      Schema.Array(Schema.String).annotate({
        description: "Account UUIDs to stop sharing with; omit to make it private",
      }),
    ),
  }),
};

export class ToolFailure extends Error {}

export type Tools = {
  read: (input: typeof inputs.read.Type, signal: AbortSignal) => Promise<string>;
  publish: (
    input: typeof inputs.publish.Type,
    signal: AbortSignal,
    assert: Assert,
  ) => Promise<string>;
  list: (input: typeof inputs.list.Type, signal: AbortSignal) => Promise<string>;
  versions: (input: typeof inputs.url.Type, signal: AbortSignal) => Promise<string>;
  unshare: (input: typeof inputs.unshare.Type, signal: AbortSignal) => Promise<string>;
  delete: (input: typeof inputs.url.Type, signal: AbortSignal, assert: Assert) => Promise<string>;
};

/** Asks OpenCode's permission rules (and the user, on `ask`) before an action. */
export type Assert = (
  action: string,
  resource: string,
  metadata: Record<string, string>,
) => Promise<void>;

const LISTED = 50;

/** At most LISTED lines, then how many more there are. */
const listed = (lines: readonly string[]): string[] =>
  lines.length <= LISTED
    ? [...lines]
    : [...lines.slice(0, LISTED), `…and ${lines.length - LISTED} more`];

const NOTE_ROOM = 400;

/**
 * The read's reply within `max` characters: the file's text gets what the
 * header and listing leave, and whatever is cut says so.
 */
const bounded = (
  max: number,
  parts: { head: string; title: string; text: string; savedAt: string | undefined },
): string => {
  const head =
    parts.head.length <= max / 2
      ? parts.head
      : `${parts.head.slice(0, Math.floor(max / 2))}\n[listing cut]\n`;
  const room = Math.max(0, max - head.length - parts.title.length - NOTE_ROOM);
  const text =
    parts.text.length <= room
      ? parts.text
      : `${parts.text.slice(0, room)}\n[cut: the first ${room} of ${parts.text.length} characters${parts.savedAt === undefined ? "" : `; the whole file is ${parts.savedAt}`}]`;
  const reply = `${head}\n${parts.title}\n${text}`;
  return reply.length <= max
    ? reply
    : `${reply.slice(0, Math.max(0, max - 30))}\n[reply cut]`.slice(0, max);
};

const kib = (bytes: number | null): string =>
  bytes === null ? "" : `${Math.ceil(bytes / 1024)} KiB`;

const describeSharing = (sharing: Sharing): string =>
  sharing.audience === "owner"
    ? "Private: only you can open it."
    : `Shared with ${sharing.audience === "users" ? "named people" : sharing.audience}${sharing.people.length > 0 ? ` (${sharing.people.join(", ")})` : ""}.`;

const header = (artifact: Artifact): string =>
  [
    `"${artifact.title ?? "Untitled"}", version ${artifact.version}; ${artifact.audience ?? "unknown"} audience, your role ${artifact.role ?? "unknown"}`,
    artifact.url,
  ].join("\n");

export const createTools = (
  tokens: TokenLoader,
  directory: string,
  settings: ReadSettings,
): Tools => {
  // Every call gets the token once and turns a failure into the error the model sees.
  const call = async <T>(run: (token: string) => Promise<Result<T>>): Promise<{ ok: true } & T> => {
    const result = await run(await tokens.get());
    if (result.ok) {
      return result;
    }
    if (result.reason === "unauthorized") {
      tokens.forget();
      throw new ToolFailure(
        "Your Claude artifacts token has expired or was revoked; run `bunx opencode-claude-artifacts login` (or update the secret your tokenCommand reads).",
      );
    }
    throw new ToolFailure(failureText(result));
  };

  return {
    read: async ({ url: id, path = "index.html" }, signal) => {
      // With a save directory every file is fetched and saved; otherwise only the one asked for.
      const { artifact } = await call((token) =>
        readArtifact(token, id, {
          signal,
          ...(settings.saveDir === null && { select: (file) => file.path === path }),
        }),
      );
      const saved =
        settings.saveDir === null
          ? []
          : await saveFiles(settings.saveDir, artifact, artifact.files);
      const savedAt = new Map(artifact.files.map((file, index) => [file.path, saved[index]]));
      const listing = artifact.manifest.map((file) => {
        const where = savedAt.get(file.path);
        return `- ${file.path}  ${file.contentType ?? "?"}  ${kib(file.size)}${where === undefined ? "" : `  saved: ${where}`}`.trimEnd();
      });
      const notRead =
        settings.saveDir === null
          ? []
          : artifact.skipped.map((file) => `- ${file.path}: ${file.reason}`);
      const file = artifact.files.find((candidate) => candidate.path === path);
      const skipped = artifact.skipped.find((candidate) => candidate.path === path);
      return bounded(settings.maxReadChars, {
        head: [
          header(artifact),
          `Files (${listing.length}):`,
          ...listed(listing),
          ...(notRead.length === 0 ? [] : ["Not read:", ...listed(notRead)]),
          "",
        ].join("\n"),
        title: `--- ${path}${file === undefined ? "" : ` (${file.from})`} ---`,
        text:
          file === undefined
            ? skipped === undefined
              ? `${path} isn't one of its files.`
              : `${path} wasn't read (${skipped.reason}).`
            : file.encoding === "utf8"
              ? file.text
              : `${path} is binary (${file.contentType ?? "unknown type"}, ${kib(file.bytes.byteLength)}).`,
        savedAt: savedAt.get(path),
      });
    },

    publish: async ({ path, url: id, title, mode }, signal, assert) => {
      const absolute = isAbsolute(path) ? path : resolve(directory, path);
      await assert(PUBLISH_ACTION, absolute, id === undefined ? {} : { url: id });
      const local = await localFiles(absolute);
      if (typeof local === "string") {
        throw new ToolFailure(local);
      }
      const { published } = await call((token) =>
        publishArtifact(
          token,
          {
            ...(id !== undefined && { id }),
            ...(mode !== undefined && { mode }),
            title: title ?? local.title,
            files: local.files,
          },
          { signal },
        ),
      );
      return [
        `${id === undefined ? "Published" : "Updated"} ${published.url} (version ${published.version ?? "?"}), ${local.files.length} file(s).`,
        ...(local.skipped.length > 0
          ? ["Left out:", ...local.skipped.map((file) => `- ${file}`)]
          : []),
        ...(id === undefined ? [NOT_SHARED] : []),
      ].join("\n");
    },

    list: async ({ scope, pageToken }, signal) => {
      const { artifacts, nextPageToken } = await call((token) =>
        listArtifacts(token, {
          signal,
          limit: 50,
          ...(scope !== undefined && { scope }),
          ...(pageToken !== undefined && { pageToken }),
        }),
      );
      const rows = artifacts.map(
        (artifact) =>
          `- ${artifact.title ?? "Untitled"}  ${artifact.url}  ${artifact.updatedAt?.slice(0, 10) ?? ""}  ${artifact.audience ?? ""}${artifact.rel === "shared" ? " (shared with you)" : ""}`,
      );
      return [
        rows.length === 0 ? "No artifacts." : rows.join("\n"),
        ...(nextPageToken === null ? [] : [`More: pass pageToken "${nextPageToken}".`]),
      ].join("\n");
    },

    versions: async ({ url: id }, signal) => {
      const { versions } = await call((token) => listVersions(token, id, { signal }));
      return versions
        .map((version) =>
          `${version.live ? "*" : " "} ${version.id}  ${version.createdAt ?? ""}  ${version.title ?? ""}${version.note === null ? "" : `  (${version.note})`}`.trimEnd(),
        )
        .join("\n");
    },

    unshare: async ({ url: id, remove }, signal) => {
      const { sharing, changed } = await call((token) =>
        shareArtifact(token, id, remove === undefined ? { audience: "private" } : { remove }, {
          signal,
        }),
      );
      return `${changed ? "Done." : "Nothing to change."} ${describeSharing(sharing)}`;
    },

    delete: async ({ url: id }, signal, assert) => {
      const { artifact } = await call((token) =>
        readArtifact(token, id, { signal, select: () => false }),
      );
      await assert(DELETE_ACTION, artifact.uuid, {
        url: artifact.url,
        title: artifact.title ?? "Untitled",
      });
      await call((token) => deleteArtifact(token, artifact.url, { signal }));
      return `Deleted "${artifact.title ?? "Untitled"}" (${artifact.url}).`;
    },
  };
};

const failureText = (failure: Failure): string => {
  if (failure.reason === "not_found" || failure.reason === "link_only") {
    return `That artifact can't be read with this account: ${failure.message}.`;
  }
  if (failure.reason === "rate_limited" && failure.retryAfterSeconds !== null) {
    return `${failure.message}; retry in ${failure.retryAfterSeconds}s.`;
  }
  return `${failure.message}.`;
};

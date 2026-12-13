import { resolve } from "node:path";

import {
  deleteArtifact,
  type Failure,
  listArtifacts,
  listVersions,
  parseArtifactRef,
  publishArtifact,
  readArtifact,
  type Result,
  shareArtifact,
  type Sharing,
} from "claude-artifacts-sdk";
import { Schema } from "effect";

import { localFiles } from "./files.js";
import { readReply } from "./read-reply.js";
import type { ReadSettings } from "./settings.js";
import { LOGIN_COMMAND, type TokenLoader } from "./token.js";

export const DELETE_ACTION = "claude_artifact_delete";
export const PUBLISH_ACTION = "claude_artifact_publish";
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

const describeSharing = (sharing: Sharing): string =>
  sharing.audience === "owner"
    ? "Private: only you can open it."
    : `Shared with ${sharing.audience === "users" ? "named people" : sharing.audience}${sharing.people.length > 0 ? ` (${sharing.people.join(", ")})` : ""}.`;

export const createTools = (
  tokens: TokenLoader,
  directory: string,
  settings: ReadSettings,
): Tools => {
  const call = async <T>(run: (token: string) => Promise<Result<T>>): Promise<{ ok: true } & T> => {
    const result = await run(await tokens.get());
    if (result.ok) {
      return result;
    }
    if (result.reason === "unauthorized") {
      tokens.forget();
      throw new ToolFailure(
        `Claude rejected the token. Run \`${LOGIN_COMMAND}\` or update CLAUDE_ARTIFACTS_TOKEN or tokenCommand.`,
      );
    }
    throw new ToolFailure(failureText(result));
  };

  return {
    read: async ({ url: id, path = "index.html" }, signal) => {
      const { artifact } = await call((token) =>
        readArtifact(token, id, {
          signal,
          ...(settings.saveDir === null && { select: (file) => file.path === path }),
        }),
      );
      return readReply(artifact, path, settings);
    },

    publish: async ({ path, url: id, title, mode }, signal, assert) => {
      const target = id === undefined ? "new" : parseArtifactRef(id)?.uuid;
      if (target === undefined) {
        throw new ToolFailure("not a claude.ai artifact link or id");
      }
      const absolute = resolve(directory, path);
      const local = await localFiles(absolute);
      if (typeof local === "string") {
        throw new ToolFailure(local);
      }
      const publishMode = mode ?? (target === "new" ? "replace" : "patch");
      const publishTitle = title ?? local.title;
      const details = { target, mode: publishMode, path: absolute, title: publishTitle };
      // A saved resource is a wildcard pattern. URLSearchParams escapes '?' but leaves '*' intact.
      const resource = new URLSearchParams(details).toString().replaceAll("*", "%2A");
      await assert(PUBLISH_ACTION, resource, details);
      const { published } = await call((token) =>
        publishArtifact(
          token,
          {
            ...(target !== "new" && { id: target }),
            mode: publishMode,
            title: publishTitle,
            files: local.files,
          },
          { signal },
        ),
      );
      return [
        `${target === "new" ? "Published" : "Updated"} ${published.url} (version ${published.version ?? "?"}), ${local.files.length} file(s).`,
        ...(local.skipped.length > 0
          ? ["Left out:", ...local.skipped.map((file) => `- ${file}`)]
          : []),
        ...(target === "new" ? [NOT_SHARED] : []),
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
      await call((token) => deleteArtifact(token, artifact.uuid, { signal }));
      return `Deleted "${artifact.title ?? "Untitled"}" (${artifact.url}).`;
    },
  };
};

const failureText = (failure: Failure): string => {
  if (failure.reason === "rate_limited" && failure.retryAfterSeconds !== null) {
    return `${failure.message}; retry in ${failure.retryAfterSeconds}s.`;
  }
  return failure.message;
};

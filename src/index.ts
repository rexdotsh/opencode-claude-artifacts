import { Plugin } from "@opencode/plugin";

import { readSettings } from "./settings.js";
import { createTokenLoader, tokenSource } from "./token.js";
import { type Assert, createTools, DELETE_ACTION, inputs, PUBLISH_ACTION } from "./tools.js";

const NAMESPACE = "claude_artifacts";

type ToolCall = { sessionID: string; agent: string; messageID: string; id: string };

export default Plugin.define({
  id: "claude-artifacts",
  setup: async (ctx) => {
    const source = tokenSource(ctx.options);
    if (typeof source === "string") {
      throw new Error(`claude-artifacts plugin: ${source}`);
    }
    const settings = readSettings(ctx.options);
    if (typeof settings === "string") {
      throw new Error(`claude-artifacts plugin: ${settings}`);
    }
    const tools = createTools(createTokenLoader(source), ctx.location.directory, settings);
    const assertFor =
      (context: ToolCall): Assert =>
      (action, resource, metadata) =>
        ctx.permission.assert({
          sessionID: context.sessionID,
          agent: context.agent,
          source: { type: "tool", messageID: context.messageID, id: context.id },
          action,
          resources: [resource],
          ...(action === PUBLISH_ACTION && { save: [resource] }),
          metadata,
        });

    // OpenCode allows any action no rule names; deleting always asks unless a rule denies it.
    await ctx.permission.hook("evaluate", (event) => {
      if (event.action === DELETE_ACTION && event.effect === "allow") {
        event.effect = "ask";
      }
    });

    await ctx.tool.transform((editor) => {
      editor.namespace({
        name: NAMESPACE,
        description: "Read, publish and manage Claude artifacts (claude.ai/artifact links).",
      });
      const options = { namespace: NAMESPACE };
      editor.add({
        name: "read",
        description: `Read a Claude artifact (a claude.ai/artifact link): its title, version, file list and one file's source, index.html by default, up to ${settings.maxReadChars} characters${settings.saveDir === null ? "" : `; every file is also saved in full under ${settings.saveDir}`}. Use it for every claude.ai artifact link instead of fetching the page.`,
        input: inputs.read,
        options,
        execute: async (input, context) => ({ content: await tools.read(input, context.signal) }),
      });
      editor.add({
        name: "publish",
        description:
          "Publish a local HTML page, or a directory with an index.html and its assets, as a Claude artifact, or update one of yours. A new artifact is private: sharing it with the organization or people is done in its Share menu on claude.ai, not here.",
        input: inputs.publish,
        options,
        execute: async (input, context) => ({
          content: await tools.publish(input, context.signal, assertFor(context)),
        }),
      });
      editor.add({
        name: "list",
        description:
          "List Claude artifacts: yours (default), ones shared with you, or both, newest viewed first, 50 a page.",
        input: inputs.list,
        options,
        execute: async (input, context) => ({ content: await tools.list(input, context.signal) }),
      });
      editor.add({
        name: "versions",
        description: "List an artifact's published versions, newest first. Only its owner can.",
        input: inputs.url,
        options,
        execute: async (input, context) => ({
          content: await tools.versions(input, context.signal),
        }),
      });
      editor.add({
        name: "unshare",
        description:
          "Narrow who can open one of your artifacts: make it private, or stop sharing it with given accounts. Widening access isn't possible through the API.",
        input: inputs.unshare,
        options,
        execute: async (input, context) => ({
          content: await tools.unshare(input, context.signal),
        }),
      });
      editor.add({
        name: "delete",
        description:
          "Delete one of your artifacts for everyone; there is no undo. The user is always asked to approve it first.",
        input: inputs.url,
        options,
        execute: async (input, context) => ({
          content: await tools.delete(input, context.signal, assertFor(context)),
        }),
      });
    });
  },
});

/**
 * Secret Guard for OpenCode (v2 plugin API, Effect flavour)
 *
 * The rules live in ~/.config/secret-guard/guard.ts, shared with the Pi adapter;
 * this file wires them into each place OpenCode lets a plugin see what is about
 * to run or reach the model:
 *
 * 1. tool execute.before: risky shell commands ask first, through OpenCode's own
 *    permission prompt (action `secret-guard`). With nobody present to answer, an
 *    ask is denied; `--auto` approves it. A whole-file `write` over an existing
 *    secret file is refused outright, as in Pi: writing back a masked read would
 *    replace the real values with the mask.
 *
 * 2. tool execute.after: every tool's result is masked before the model sees it.
 *
 * 3. session prompt: secrets typed or pasted into a prompt are masked before it is
 *    admitted, so they never reach the stored session either.
 *
 * 4. session context/compaction/generate/title: the assembled model request is
 *    masked one last time. This is the only layer that sees a user's `!command`
 *    output and background-shell notices, and it is the last one for the Claude
 *    Agent provider, whose HTTP request is made by the `claude` subprocess.
 *
 * The Claude Agent provider runs Claude Code with its own tools and hooks off and
 * OpenCode's tools served over MCP, so every hook above applies to it unchanged.
 */

import { Plugin, Tool } from "@opencode/plugin/effect";
import { Effect, Option, Schema } from "effect"; // OpenCode's own copy, at runtime
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { commandLines, expandHome, isSecretPath, maskDeep, maskText, riskyBash, usesOp, type Verdict } from "../../../secret-guard/guard.ts";
import { loadKnown } from "../../../secret-guard/known.ts";

const ACTION = "secret-guard";

/** A tool call as the model made it. */
type ToolCall = { readonly tool: string; readonly input: unknown };

// One field at a time: a broken `workdir` must not hide the command next to it.
const decodeCommand = Schema.decodeUnknownOption(Schema.Struct({ command: Schema.String }));
const decodeWorkdir = Schema.decodeUnknownOption(Schema.Struct({ workdir: Schema.String }));
const decodePatch = Schema.decodeUnknownOption(Schema.Struct({ patchText: Schema.String }));
const decodePath = Schema.decodeUnknownOption(Schema.Struct({ path: Schema.String }));

const commandOf = ({ input }: ToolCall): string => Option.match(decodeCommand(input), { onNone: () => "", onSome: ({ command }) => command });

class RequestNotChecked extends Schema.TaggedError<RequestNotChecked>()("RequestNotChecked", { cause: Schema.Defect() }) {}

// Both patch dialects name their files in headers: `*** Update File: x` and `+++ b/x`.
const PATCH_PATH = /^(?:\*\*\* (?:Add|Update|Delete) File: |\*\*\* Move to: |(?:\+\+\+|---) (?:[ab]\/)?)(.+)$/gm;
const patchPaths = (text: string): string[] => [...text.matchAll(PATCH_PATH)].map((m) => (m[1] ?? "").trim()).filter((p) => p !== "/dev/null");

/** What is risky about a tool call, and the command or path to show for it. */
type Risk = { readonly verdict: Verdict; readonly detail: string };

function fileRisk({ tool, input }: ToolCall, cwd: string): Risk | undefined {
	const paths =
		tool === "patch"
			? Option.match(decodePatch(input), { onNone: () => [], onSome: ({ patchText }) => patchPaths(patchText) })
			: Option.match(decodePath(input), { onNone: () => [], onSome: (file) => [file.path] });
	const path = paths.find((p) => isSecretPath(p, cwd));
	if (!path) return undefined;
	const exists = existsSync(resolve(cwd, expandHome(path)));
	if (tool === "write" && exists) {
		return {
			detail: path,
			verdict: { action: "block", reason: `rewrites the whole secret file ${path}; it may hold masked values, so writing it back could destroy the real ones. Use a targeted edit, or ask the user` },
		};
	}
	return { detail: path, verdict: { action: "ask", reason: `${exists ? "edits" : "creates"} the secret file ${path}` } };
}

function riskOf(call: ToolCall, root: string): Risk | undefined {
	if (call.tool === "shell") {
		const command = commandOf(call);
		const workdir = Option.match(decodeWorkdir(call.input), { onNone: () => ".", onSome: (input) => input.workdir });
		const verdict = riskyBash(command, resolve(root, workdir));
		return verdict && { verdict, detail: command };
	}
	return call.tool === "write" || call.tool === "edit" || call.tool === "patch" ? fileRisk(call, root) : undefined;
}

/** Why it asks, and in a longer command which lines to look at. */
function explain({ verdict, detail }: Risk): string {
	const lines = commandLines(detail, verdict.findings);
	const risky = lines.length > 1 ? lines.filter((l) => l.risky).map((l) => `\nline ${l.number}: ${l.text}`) : [];
	return `secret-guard: this ${verdict.reason}${risky.join("")}`;
}

export default Plugin.define({
	id: "dotfiles.secret-guard",
	effect: Effect.fn("secretGuard")(function* (ctx) {
		const root = ctx.location.directory;
		const known = yield* Effect.sync(() => loadKnown());

		// A Tool.Error rejects this one call; the model sees the message. A check that breaks rejects it too.
		yield* ctx.tool.hook(
			"execute.before",
			Effect.fnUntraced(function* (event) {
				const risk = yield* Effect.try({
					try: () => riskOf(event, root),
					catch: (error) => new Tool.Error({ message: `BLOCKED: secret-guard could not check this call: ${String(error)}`, error }),
				});
				if (!risk) return;
				if (risk.verdict.action === "block") return yield* new Tool.Error({ message: `BLOCKED by secret-guard: this ${risk.verdict.reason}.` });
				// No `save`, so "always" stores nothing and the next risky call asks again.
				yield* ctx.permission.assert({
					sessionID: event.sessionID,
					agent: event.agent,
					source: { type: "tool", messageID: event.messageID, id: event.id },
					action: ACTION,
					resources: [risk.detail],
					metadata: { reason: explain(risk) },
				});
			}),
		);

		// A `*` allow rule (or no rule) would otherwise let the assert above pass silently.
		// An explicit deny never reaches this hook, so it still wins.
		yield* ctx.permission.hook("evaluate", (event) =>
			Effect.sync(() => {
				if (event.action !== ACTION) return;
				if (event.effect === "allow") event.effect = "ask";
				event.message = String(event.metadata?.reason ?? "secret-guard: this command may expose a secret");
			}),
		);

		yield* ctx.tool.hook("execute.after", (event) =>
			Effect.sync(() => {
				if (event.status !== "completed") return;
				const op = event.tool === "shell" && usesOp(commandOf(event));
				const masked = maskDeep({ content: event.result.content, output: event.result.output }, { known, op });
				if (masked.count > 0) event.result = { ...event.result, ...masked.value };
			}),
		);

		yield* ctx.session.hook("prompt", (event) =>
			Effect.sync(() => {
				const masked = maskText(event.prompt.text, { known });
				if (masked.count > 0) event.prompt.text = masked.text;
			}),
		);

		// Fails open, as Pi does: a bug here must not stop every request. A hit means an
		// earlier layer missed something, and the stored session may still hold the value.
		const lastCheck = <S, M>(event: { system: S[]; messages: M[] }): Effect.Effect<void> =>
			Effect.try({
				try: () => maskDeep({ system: event.system, messages: event.messages }, { known }),
				catch: (cause) => new RequestNotChecked({ cause }),
			}).pipe(
				Effect.flatMap((masked) => {
					if (masked.count === 0) return Effect.void;
					event.system = masked.value.system;
					event.messages = masked.value.messages;
					return Effect.logWarning(`secret-guard masked ${masked.count} secret(s) in an outgoing request that no earlier check caught`);
				}),
				Effect.catchTag("RequestNotChecked", ({ cause }) => Effect.logError("secret-guard could not check the outgoing request:", cause)),
			);
		yield* ctx.session.hook("context", lastCheck);
		yield* ctx.session.hook("compaction", lastCheck);
		yield* ctx.session.hook("generate", lastCheck);
		yield* ctx.session.hook("title", lastCheck);
	}),
});

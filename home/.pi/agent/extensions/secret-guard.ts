/**
 * Secret Guard for Pi
 *
 * Catches an agent leaking or clobbering secrets, and the destructive accidents
 * that tend to come with them. The rules live in ~/.config/secret-guard/guard.ts,
 * shared with the Claude Code adapter; this file wires them into each
 * place Pi lets an extension see what is about to reach the model:
 *
 * 1. tool_call: risky commands (printing a secret, dumping the environment,
 *    reading another terminal's screen, destroying work) ask first, and are blocked
 *    when there is no UI. In a Rex pane the question also opens in a floating window; the
 *    first answer counts. A whole-file `write` over an existing secret file is
 *    blocked outright: the agent may have read it masked, and writing that back
 *    would replace real values with the mask.
 *
 * 2. tool_result: every tool's output is masked before the model sees it.
 *
 * 3. user_bash: the user's own `!command` output is masked the same way, since it
 *    goes to the model too. `!!command` never reaches the model, so it is left alone.
 *
 * 4. input: secrets typed or pasted into a prompt are masked before it is sent.
 *
 * 5. before_provider_request: the whole outgoing request is masked one last time,
 *    whatever path a secret took into it. A hit here means an earlier layer missed
 *    something; the session file on disk may still hold the value.
 *
 * Masking is by known token format and by real value (learned with
 * `bun ~/.config/secret-guard/learn.ts`, plus this process's secret env vars).
 */

import { createLocalBashOperations, type BashOperations, type ExtensionAPI, type ExtensionContext, type ToolCallEvent } from "@earendil-works/pi-coding-agent";
import { Effect, Option, Schema } from "effect";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
	commandLines,
	createLineMasker,
	excerpt,
	expandHome,
	isSecretPath,
	maskDeep,
	maskText,
	riskyBash,
	usesOp,
	type Verdict,
} from "../../../.config/secret-guard/guard.ts";
import { loadKnown, type KnownValues } from "../../../.config/secret-guard/known.ts";
import { askInRex, type Answer } from "../../../.config/secret-guard/rex.ts";

// Tool inputs come from the model, so a field may be missing or something other than text.
const decodeCommand = Schema.decodeUnknownOption(Schema.Struct({ command: Schema.String }));
const decodePath = Schema.decodeUnknownOption(Schema.Struct({ path: Schema.String }));

/** A tool call that must not run. The message is what the model is told. */
class ToolCallBlocked extends Schema.TaggedError<ToolCallBlocked>()("ToolCallBlocked", { message: Schema.String }) {}

class RequestNotChecked extends Schema.TaggedError<RequestNotChecked>()("RequestNotChecked", { cause: Schema.Defect() }) {
	override get message(): string {
		return this.cause instanceof Error ? this.cause.message : String(this.cause);
	}
}

/** Runs the user's command locally, masking its output as it streams. */
function maskedOperations(known: KnownValues, onMasked: (count: number) => void): BashOperations {
	const local = createLocalBashOperations();
	return {
		exec: (command, cwd, options) =>
			Effect.suspend(() => {
				const masker = createLineMasker({ known, op: usesOp(command) });
				const decoder = new TextDecoder();
				const emit = (text: string) => {
					if (text) options.onData(Buffer.from(text));
				};
				// oxlint-disable-next-line effecttsgo/unknown-in-effect-catch, effecttsgo/any-unknown-in-error-context -- Pi tells an abort from a timeout by the error itself, so it goes through as it is
				return Effect.tryPromise({
					try: () =>
						local.exec(command, cwd, {
							...options,
							onData: (data) => emit(masker.push(decoder.decode(data, { stream: true }))),
						}),
					catch: (error) => error,
				}).pipe(
					Effect.ensuring(
						Effect.sync(() => {
							emit(masker.push(decoder.decode()) + masker.flush());
							if (masker.count > 0) onMasked(masker.count);
						}),
					),
				);
			}).pipe(Effect.runPromise),
	};
}

const ALLOW = "Allow once";
const BLOCK = "Block";
const SHOW = "Show the whole command";

/** Asks in the terminal and, in a Rex pane, in a floating window too. Both start on Block, so a stray Enter approves nothing. */
const ask = (ctx: ExtensionContext, verdict: Verdict, detail: string): Effect.Effect<Answer> => {
	const { theme } = ctx.ui;
	const lines = commandLines(detail, verdict.findings);
	const reasons = [...new Set(verdict.findings?.map((f) => f.reason) ?? [verdict.reason])];
	const short = excerpt(lines);
	const width = String(lines.length).length;

	const prompt = (shown: typeof short) =>
		[
			// Pi reports the first line as what it waits for, and Rex can put that in a macOS notification.
			theme.fg("warning", `secret-guard: allow this? It ${reasons[0]}`),
			"\x1b[22m", // the prompt is bold by default
			...reasons.slice(1).map((reason) => theme.fg("warning", `  • it also ${reason}`)),
			...(reasons.length > 1 ? [""] : []),
			...shown.map((line) => {
				if ("skipped" in line) return theme.fg("warning", `    ⋯ ${line.skipped} more line${line.skipped === 1 ? "" : "s"} not shown`);
				const text = `${String(line.number).padStart(width)} │ ${line.text}`;
				return line.risky ? theme.fg("warning", `  ▶ ${text}`) : theme.fg("muted", `    ${text}`);
			}),
		].join("\n");

	const choose = (shown: typeof short, options: string[]) =>
		Effect.promise((answered) => {
			const signal = ctx.signal ? AbortSignal.any([answered, ctx.signal]) : answered;
			return ctx.ui.select(prompt(shown), options, { signal, blockedKind: "permission" });
		});
	const inTerminal = Effect.gen(function* () {
		const hidden = short.some((line) => "skipped" in line);
		const first = yield* choose(short, hidden ? [BLOCK, ALLOW, SHOW] : [BLOCK, ALLOW]);
		const choice = first === SHOW ? yield* choose(lines, [BLOCK, ALLOW]) : first;
		return choice === ALLOW ? ("allow" as const) : ("block" as const);
	});
	// The first answer interrupts the other prompt, which closes it.
	return Effect.raceFirst(inTerminal, askInRex({ agent: "pi", cwd: ctx.cwd, reasons, lines }));
};

type Risk = { readonly verdict: Verdict; readonly detail: string };

/** What is risky about a tool call, and the command or path to show for it. */
function riskOf(event: ToolCallEvent, cwd: string): Risk | undefined {
	if (event.toolName === "write" || event.toolName === "edit") {
		const path = Option.match(decodePath(event.input), { onNone: () => "", onSome: (input) => input.path });
		if (!path || !isSecretPath(path, cwd)) return undefined;
		const exists = existsSync(resolve(cwd, expandHome(path)));
		return {
			detail: path,
			verdict:
				event.toolName === "write" && exists
					? { action: "block", reason: `rewrites the whole secret file ${path}; it may hold masked values, so writing it back could destroy the real ones. Use a targeted edit, or ask the user` }
					: { action: "ask", reason: `${event.toolName === "edit" ? "edits" : "creates"} the secret file ${path}` },
		};
	}
	const input = event.toolName === "bash" ? decodeCommand(event.input) : Option.none();
	if (Option.isNone(input)) return undefined;
	const { command } = input.value;
	const verdict = riskyBash(command, cwd);
	return verdict && { verdict, detail: command };
}

/** Succeeds when the tool call may run. */
const checkToolCall = Effect.fn("checkToolCall")(function* (event: ToolCallEvent, ctx: ExtensionContext) {
	const risk = yield* Effect.sync(() => riskOf(event, ctx.cwd));
	if (!risk) return;
	const { verdict, detail } = risk;
	if (verdict.action === "block") return yield* new ToolCallBlocked({ message: `BLOCKED by secret-guard: this ${verdict.reason}.` });
	if (!ctx.hasUI) return yield* new ToolCallBlocked({ message: `BLOCKED by secret-guard (no UI to confirm): this ${verdict.reason}.` });
	if ((yield* ask(ctx, verdict, detail)) === "block") {
		return yield* new ToolCallBlocked({ message: `BLOCKED by the user via secret-guard: this ${verdict.reason}. Ask the user how to proceed.` });
	}
});

/** Wire the guard into every place Pi shows an extension what is about to run or reach the model. */
export default function secretGuard(pi: ExtensionAPI): void {
	const known = loadKnown();
	const warn = (ctx: ExtensionContext, message: string) =>
		Effect.sync(() => {
			if (ctx.hasUI) ctx.ui.notify(message, "warning");
		});

	// A defect rejects, and Pi blocks a call whose handler failed.
	pi.on("tool_call", (event, ctx) =>
		checkToolCall(event, ctx).pipe(
			Effect.match({
				onSuccess: () => undefined,
				onFailure: ({ message }) => ({ block: true, reason: message }),
			}),
			Effect.runPromise,
		),
	);

	pi.on("tool_result", (event, ctx) =>
		Effect.gen(function* () {
			const op = event.toolName === "bash" && Option.exists(decodeCommand(event.input), ({ command }) => usesOp(command));
			const content = maskDeep(event.content, { known, op });
			const structured = "structuredContent" in event ? maskDeep(event.structuredContent, { known, op }) : undefined;
			const count = content.count + (structured?.count ?? 0);
			if (count === 0) return undefined;

			yield* warn(ctx, `secret-guard masked ${count} secret(s) in ${event.toolName} output`);
			return structured === undefined ? { content: content.value } : { content: content.value, structuredContent: structured.value };
		}).pipe(Effect.runPromise),
	);

	pi.on("user_bash", (event, ctx) => {
		if (event.excludeFromContext) return undefined;
		return {
			operations: maskedOperations(known, (count) =>
				Effect.runSync(warn(ctx, `secret-guard masked ${count} secret(s) in your command's output before the model saw it`)),
			),
		};
	});

	pi.on("input", (event, ctx) =>
		Effect.gen(function* () {
			const masked = maskText(event.text, { known });
			if (masked.count === 0) return { action: "continue" as const };
			yield* warn(ctx, `secret-guard masked ${masked.count} secret(s) in your message before sending it`);
			return { action: "transform" as const, text: masked.text, images: event.images };
		}).pipe(Effect.runPromise),
	);

	// Pi sends the request unmasked if this fails, so say so: it is the last check.
	pi.on("before_provider_request", (event, ctx) =>
		Effect.try({ try: () => maskDeep(event.payload, { known }), catch: (cause) => new RequestNotChecked({ cause }) }).pipe(
			Effect.flatMap((masked) =>
				masked.count === 0
					? Effect.undefined
					: warn(ctx, `secret-guard masked ${masked.count} secret(s) in the outgoing request that no earlier check caught`).pipe(Effect.as(masked.value)),
			),
			Effect.catchTag("RequestNotChecked", (error) =>
				Effect.sync(() => {
					if (ctx.hasUI) ctx.ui.notify(`secret-guard could not check the outgoing request: ${error.message}`, "error");
				}),
			),
			Effect.runPromise,
		),
	);
}

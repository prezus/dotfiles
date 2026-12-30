/**
 * Asks for an approval in a floating Rex window (window.ts), for an agent running in a Rex pane.
 */

import { Effect, Fiber, Schema } from "effect";
import { spawn } from "node:child_process";
import { accessSync, constants, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Answer, Request } from "./window.ts";

export type { Answer };

// Takes the keyboard only from the agent's own pane: never while you type in another one.
const OPEN = `local a = rex.args
for _, window in ipairs(rex.call("session.view", { session_id = rex.session_id }).windows) do
	for _, layer in ipairs(window.layers) do
		for _, block in ipairs(layer.blocks or {}) do
			if block.block_id == a.block then
				local made = rex.call("session.new_layer", {
					session_id = rex.session_id,
					window_id = window.window_id,
					bounds = a.bounds,
					focus = window.focused_block_id == a.block
						and rex.call("session.view", { session_id = rex.session_id }).active_window_id == window.window_id,
					layout = { block = { flavor = "com.superlogical.terminal.shell", label = "secret-guard", options = {
						shell = "none", command = a.command, cwd = a.cwd, exit = { on_completion = true, quick_exit_threshold_ms = 0 },
					} } },
				})
				return { layer = made.layer_id, block = made.block_ids[1] }
			end
		end
	end
end`;
const CLOSE = `rex.call("session.close_layer", { session_id = rex.session_id, layer_id = rex.args.layer })`;

/** What OPEN returns, once Rex has made the window. */
const RexWindow = Schema.Struct({ layer: Schema.String, block: Schema.String });
type RexWindow = typeof RexWindow.Type;
const decodeWindow = Schema.decodeEffect(Schema.fromJsonString(RexWindow));
const decodeAnswer = Schema.decodeUnknownEffect(Schema.Literals(["allow", "block"]));

/** What OPEN and CLOSE read from `rex.args`. */
const RexArgs = Schema.Union([
	Schema.Struct({ block: Schema.String, command: Schema.Array(Schema.String), cwd: Schema.String, bounds: Schema.Array(Schema.Number) }),
	Schema.Struct({ layer: Schema.String }),
]);
const encodeRexArgs = Schema.encodeEffect(Schema.fromJsonString(RexArgs));

/** The request as window.ts reads it back. */
const encodeRequest = Schema.encodeEffect(
	Schema.fromJsonString(
		Schema.Struct({
			agent: Schema.String,
			cwd: Schema.String,
			reasons: Schema.Array(Schema.String),
			lines: Schema.Array(Schema.Struct({ number: Schema.Number, text: Schema.String, risky: Schema.Boolean })),
		}),
	),
);

/** The window could not be opened, or closed without an answer. */
class RexPromptFailed extends Schema.TaggedError<RexPromptFailed>()("RexPromptFailed", {
	step: Schema.Literals(["prepare", "open", "answer"]),
	cause: Schema.Defect(),
}) {}

const failedAt = (step: RexPromptFailed["step"]) => (cause: unknown) => new RexPromptFailed({ step, cause });

/** Runs Lua in Rex and gives what it prints. Not stopped by interruption: a half-made window could never be closed. */
const rexDo = (rex: string, code: string, args: typeof RexArgs.Type): Effect.Effect<string, RexPromptFailed> =>
	encodeRexArgs(args).pipe(
		Effect.mapError(failedAt("prepare")),
		Effect.flatMap((input) =>
			Effect.callback<string, RexPromptFailed>((resume) => {
				const child = spawn(rex, ["do", "--autostart=false", "--json", "-e", code, "--args", "-"], { stdio: ["pipe", "pipe", "ignore"] });
				let out = "";
				child.stdout.on("data", (data) => (out += data));
				child.on("error", (cause) => resume(Effect.fail(failedAt("open")(cause))));
				child.on("close", () => resume(Effect.succeed(out)));
				child.stdin.on("error", () => {});
				child.stdin.end(input);
			}),
		),
		Effect.uninterruptible,
	);

/** Waits until the window's program has ended, however it ended. */
const windowClosed = (rex: string, window: RexWindow): Effect.Effect<void> =>
	Effect.callback<void>((resume, signal) => {
		const child = spawn(rex, ["wait", window.block], { signal, stdio: "ignore" });
		child.on("error", () => resume(Effect.void));
		child.on("close", () => resume(Effect.void));
	});

function findBun(): string | undefined {
	return (process.env.PATH ?? "")
		.split(delimiter)
		.map((dir) => join(dir, "bun"))
		.find((path) => {
			try {
				accessSync(path, constants.X_OK);
				return true;
			} catch {
				return false;
			}
		});
}

/** Centered, and as tall as the command needs, going by the size of the agent's own pane. */
function bounds({ lines, reasons }: Request): [number, number, number, number] {
	const width = 0.7;
	const columns = Math.max(20, (process.stdout.columns ?? 120) * width - 12);
	const rows = lines.reduce((sum, line) => sum + Math.max(1, Math.ceil(line.text.length / columns)), 0) + reasons.length + 12;
	const height = Math.min(0.85, Math.max(0.35, rows / (process.stdout.rows ?? 40)));
	return [(1 - width) / 2, (1 - height) / 2, width, height];
}

/** Opens the window, waits for it, and reads the answer it left. Interrupting closes the window. */
const askInWindow = Effect.fn("askInWindow")(function* (request: Request, rex: string, bun: string, block: string) {
	const dir = yield* Effect.acquireRelease(
		Effect.try({ try: () => mkdtempSync(join(tmpdir(), "secret-guard-ask-")), catch: failedAt("prepare") }),
		(path) => Effect.sync(() => rmSync(path, { recursive: true, force: true })),
	);
	const json = yield* encodeRequest(request).pipe(Effect.mapError(failedAt("prepare")));
	yield* Effect.try({ try: () => writeFileSync(join(dir, "request.json"), json, { mode: 0o600 }), catch: failedAt("prepare") });
	const command = [bun, fileURLToPath(new URL("./window.ts", import.meta.url)), dir];
	yield* Effect.uninterruptibleMask((restore) =>
		rexDo(rex, OPEN, { block, command, cwd: request.cwd, bounds: bounds(request) }).pipe(
			Effect.flatMap((out) => decodeWindow(out).pipe(Effect.mapError(failedAt("open")))),
			Effect.flatMap((window) =>
				restore(windowClosed(rex, window)).pipe(Effect.onInterrupt(() => Effect.ignore(rexDo(rex, CLOSE, { layer: window.layer })))),
			),
		),
	);
	const answer = yield* Effect.try({ try: () => readFileSync(join(dir, "answer"), "utf8"), catch: failedAt("answer") });
	return yield* decodeAnswer(answer).pipe(Effect.mapError(failedAt("answer")));
}, Effect.scoped);

/**
 * Interrupting this returns at once and leaves `effect` to clean up on its own. The user
 * has already answered elsewhere by then, and a slow Rex must not hold up the agent.
 */
const cleanUpInBackground = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, E> =>
	Effect.uninterruptibleMask((restore) =>
		Effect.forkDetach(effect).pipe(
			Effect.flatMap((fiber) => restore(Fiber.join(fiber)).pipe(Effect.onInterrupt(() => Effect.forkDetach(Fiber.interrupt(fiber))))),
		),
	);

/**
 * Asks in a floating Rex window; meant to be raced against the terminal prompt. Completes only
 * with an answer: without Rex, or when the window is closed unanswered, the terminal prompt
 * stays the way to answer. Interrupt it to close the window.
 */
export const askInRex = (request: Request): Effect.Effect<Answer> =>
	Effect.suspend(() => {
		const { REX_BLOCK: block, REX_BIN_DIR: bin } = process.env;
		const bun = findBun();
		if (!block || !bin || !bun) return Effect.never;
		return cleanUpInBackground(askInWindow(request, join(bin, "rex"), bun, block)).pipe(Effect.catchTag("RexPromptFailed", () => Effect.never));
	});

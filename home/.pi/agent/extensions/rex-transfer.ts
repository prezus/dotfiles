/**
 * Rex transfer: the pi half of "Transfer pi Session to Host…".
 *
 * The Rex half lives in home/.config/rex/transfer_pi_session/ (see its
 * README.md). Rex can't see inside pi, so this extension does three small things:
 *
 * 1. Writes a sidecar file per Rex pane saying which pi session runs there
 *    (~/.local/state/pi-rex/blocks/<block uuid>.json), and removes it on quit.
 *    Keep the path and fields in sync with transfer_pi_session/pi_sidecar.lua.
 * 2. Registers /transfer [host], which runs the Rex action for this pane.
 * 3. On the target, shows the resumed agent the note Rex passes in
 *    PI_REX_TRANSFER_NOTE (where the session came from, how paths changed).
 *
 * Outside Rex (no REX_BLOCK) it does nothing.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { DateTime, Effect, Schema } from "effect";
import { runCommand } from "../lib/command.ts";

/** Set by transfer_pi_session/ports/pi_agent.lua when it starts pi on the target. */
const TRANSFER_NOTE_ENV = "PI_REX_TRANSFER_NOTE";
const TRANSFER_NOTE_MESSAGE_TYPE = "rex-transfer";
const REX_ACTION_NAME = "transfer_pi_session";

const PiRexSidecar = Schema.Struct({
	agent: Schema.Literal("pi"),
	session_id: Schema.String,
	/** Absent for an ephemeral session, which can't be transferred. */
	session_file: Schema.optional(Schema.String),
	cwd: Schema.String,
	/** The pi process; Rex checks it is the pane's foreground process. */
	pid: Schema.Number,
	rex_block: Schema.String,
	rex_session: Schema.optional(Schema.String),
	updated_at: Schema.String,
});
type PiRexSidecar = typeof PiRexSidecar.Type;

const encodeSidecar = Schema.encodeEffect(Schema.fromJsonString(PiRexSidecar, { space: 2 }));
const decodeOwner = Schema.decodeEffect(Schema.fromJsonString(Schema.Struct({ pid: Schema.Number })));

class SidecarFailed extends Schema.TaggedError<SidecarFailed>()("SidecarFailed", {
	operation: Schema.Literals(["write", "remove"]),
	path: Schema.String,
	cause: Schema.Defect(),
}) {
	override get message(): string {
		return `can't ${this.operation} the sidecar: ${String(this.cause)}`;
	}
}

function sidecarPath(rexBlock: string): string {
	const stateHome = process.env.XDG_STATE_HOME || join(homedir(), ".local", "state");
	return join(stateHome, "pi-rex", "blocks", `${rexBlock.replace(/^block:/, "")}.json`);
}

/** Written atomically, so Rex never reads half a file. */
const writeSidecar = Effect.fn("writeSidecar")(function* (path: string, sidecar: PiRexSidecar) {
	const failed = (cause: unknown) => new SidecarFailed({ operation: "write", path, cause });
	const json = yield* encodeSidecar(sidecar).pipe(Effect.mapError(failed));
	yield* Effect.try({
		try: () => {
			mkdirSync(dirname(path), { recursive: true });
			const tmp = `${path}.${process.pid}.tmp`;
			writeFileSync(tmp, `${json}\n`);
			renameSync(tmp, path);
		},
		catch: failed,
	});
});

/** Removes the pane's sidecar, but only if this process wrote it. */
const removeSidecar = Effect.fn("removeSidecar")(function* (path: string) {
	const failed = (cause: unknown) => new SidecarFailed({ operation: "remove", path, cause });
	const text = yield* Effect.try({ try: () => readFileSync(path, "utf8"), catch: failed });
	const owner = yield* decodeOwner(text).pipe(Effect.mapError(failed));
	if (owner.pid === process.pid) yield* Effect.try({ try: () => rmSync(path, { force: true }), catch: failed });
});

function rexCliPath(): string {
	const binDir = process.env.REX_BIN_DIR;
	return binDir ? join(binDir, "rex") : "rex";
}

/** Record the pane's session for Rex, and offer `/transfer`. */
export default function rexTransfer(pi: ExtensionAPI): void {
	const rexBlock = process.env.REX_BLOCK;
	if (!rexBlock) {
		return;
	}
	const sidecar = sidecarPath(rexBlock);

	const recordSession = (ctx: ExtensionContext): Effect.Effect<void> =>
		DateTime.now.pipe(
			Effect.flatMap((now) => writeSidecar(sidecar, {
				agent: "pi",
				session_id: ctx.sessionManager.getSessionId(),
				session_file: ctx.sessionManager.getSessionFile() ?? undefined,
				cwd: ctx.cwd,
				pid: process.pid,
				rex_block: rexBlock,
				rex_session: process.env.REX_SESSION,
				updated_at: DateTime.formatIso(now),
			})),
			Effect.catchTag("SidecarFailed", (error) => Effect.sync(() => ctx.ui.notify(`rex-transfer: ${error.message}`, "warning"))),
		);

	// Only the first session of a pi that Rex started for a transfer gets the note.
	const showTransferNote = () => {
		const note = process.env[TRANSFER_NOTE_ENV];
		if (note) {
			delete process.env[TRANSFER_NOTE_ENV];
			pi.sendMessage({ customType: TRANSFER_NOTE_MESSAGE_TYPE, content: note, display: true });
		}
	};

	pi.on("session_start", async (_event, ctx) => {
		await Effect.runPromise(recordSession(ctx));
		showTransferNote();
	});

	pi.on("session_shutdown", async (event) => {
		// On new/resume/fork the next session_start rewrites the sidecar.
		if (event.reason === "quit") {
			// Already gone or unreadable: nothing to remove.
			await Effect.runPromise(Effect.ignore(removeSidecar(sidecar)));
		}
	});

	const transfer = Effect.fn("transfer")(function* (args: string, ctx: ExtensionContext) {
		yield* recordSession(ctx);
		const host = args.trim();
		// Without a host, Rex asks in its command palette and `rex do` waits for the answer.
		yield* runCommand(pi, rexCliPath(), ["do", REX_ACTION_NAME, `block_id=${rexBlock}`, ...(host ? [`host=${host}`] : [])]).pipe(
			Effect.catchTag("CommandFailed", (error) =>
				Effect.sync(() => ctx.ui.notify(`Transfer didn't start: ${error.output || `rex exited with ${error.code}`}`, "error")),
			),
		);
	});

	pi.registerCommand("transfer", {
		description: "Transfer this session to another Rex host: /transfer [host]",
		handler: (args, ctx) => Effect.runPromise(Effect.promise(() => ctx.waitForIdle()).pipe(Effect.andThen(transfer(args, ctx)))),
	});
}

/**
 * Runs programs through Pi as Effects. Shared by the extensions beside this folder;
 * Pi and omp load `extensions/` only, so nothing here is taken for an extension.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Effect, Schema } from "effect";

/** A program that could not start, was stopped, or exited with a code other than 0. */
export class CommandFailed extends Schema.TaggedError<CommandFailed>()("CommandFailed", {
	command: Schema.String,
	code: Schema.Number,
	killed: Schema.Boolean,
	/** What it printed: stderr, or stdout when stderr is empty. */
	output: Schema.String,
}) {
	/** How it ended, for when what it printed doesn't matter. */
	get ending(): string {
		return this.killed ? "timed out" : `exit ${this.code}`;
	}

	override get message(): string {
		return this.output || this.ending;
	}
}

/** What a program that succeeded printed, trimmed. */
export type CommandOutput = { readonly stdout: string; readonly stderr: string };

/** Run a program to its end. Interrupting the Effect stops the program. */
export const runCommand = (
	pi: ExtensionAPI,
	command: string,
	args: ReadonlyArray<string>,
	options: { readonly cwd?: string; readonly timeout?: number } = {},
): Effect.Effect<CommandOutput, CommandFailed> =>
	Effect.tryPromise({
		try: (signal) => pi.exec(command, [...args], { ...options, signal }),
		catch: (cause) => new CommandFailed({ command, code: 1, killed: false, output: String(cause) }),
	}).pipe(
		Effect.flatMap((result) => {
			const stdout = result.stdout.trim();
			const stderr = result.stderr.trim();
			return result.code === 0
				? Effect.succeed({ stdout, stderr })
				: Effect.fail(new CommandFailed({ command, code: result.code, killed: result.killed, output: stderr || stdout }));
		}),
	);

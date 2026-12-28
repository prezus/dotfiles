/**
 * Asks for an approval in a floating Rex window (window.ts), for an agent running in a Rex pane.
 */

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

/** What the command prints, or undefined when it can't run or its output isn't JSON. */
function rexDo(rex: string, code: string, args: object): Promise<unknown> {
	return new Promise((done) => {
		const child = spawn(rex, ["do", "--autostart=false", "--json", "-e", code, "--args", "-"], { stdio: ["pipe", "pipe", "ignore"] });
		let out = "";
		child.stdout.on("data", (data) => (out += data));
		child.on("error", () => done(undefined));
		child.on("close", () => {
			try {
				done(JSON.parse(out));
			} catch {
				done(undefined);
			}
		});
		child.stdin.on("error", () => {});
		child.stdin.end(JSON.stringify(args));
	});
}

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

/** Resolves only with an answer. Without Rex, or when the window is closed unanswered, the terminal prompt stays the way to answer. */
export async function askInRex(request: Request, signal: AbortSignal): Promise<Answer> {
	const never = new Promise<Answer>(() => {});
	const { REX_BLOCK: block, REX_BIN_DIR: bin } = process.env;
	const bun = findBun();
	if (!block || !bin || !bun) return never;
	const rex = join(bin, "rex");
	const dir = mkdtempSync(join(tmpdir(), "secret-guard-ask-"));
	try {
		writeFileSync(join(dir, "request.json"), JSON.stringify(request), { mode: 0o600 });
		const command = [bun, fileURLToPath(new URL("./window.ts", import.meta.url)), dir];
		const made = (await rexDo(rex, OPEN, { block, command, cwd: request.cwd, bounds: bounds(request) })) as { layer?: string; block?: string } | undefined;
		if (!made?.layer || !made.block) return never;
		await new Promise<void>((done) => {
			if (signal.aborted) return done();
			const child = spawn(rex, ["wait", made.block!], { signal, stdio: "ignore" });
			child.on("error", () => done());
			child.on("close", () => done());
		});
		if (signal.aborted) {
			await rexDo(rex, CLOSE, { layer: made.layer });
			return never;
		}
		const answer = readFileSync(join(dir, "answer"), "utf8");
		return answer === "allow" || answer === "block" ? answer : never;
	} catch {
		return never;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

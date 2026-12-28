/**
 * Asks for an approval in a popup of the Rex app, for an agent running in a Rex pane.
 *
 * Rex shows every row on one line, so each line of the command gets its own row, and a
 * command too long for that can only be blocked here or reviewed in the pane.
 *
 * Needs a server the app agrees with: otherwise Rex answers "unsupported" and only the
 * terminal prompt shows. API: https://www.superlogical.com/rex/docs/customize/custom-ui
 */

import { spawn } from "node:child_process";
import { join } from "node:path";
import type { CommandLine } from "./guard.ts";

export type Answer = "allow" | "block";
type Row = { id: string; title: string; subtitle?: string; icon?: string; detail?: string };

const WIDTH = 90;
const MAX_ROWS = 14;

/** Block comes first because the first row is selected: a stray Enter must not approve. */
export function popupRows(lines: CommandLine[]): Row[] {
	const shown = lines.flatMap(({ number, text, risky }) =>
		(text.match(new RegExp(`.{1,${WIDTH}}`, "gu")) ?? []).map(
			(title, part): Row => ({ id: `line ${number}.${part}`, title, detail: `line ${number}`, ...(risky && { icon: "terminal" }) }),
		),
	);
	const block: Row = { id: "block", title: "Block", subtitle: "Tell the agent no" };
	if (shown.length > MAX_ROWS) return [block, { id: "review", title: "Review in the terminal", subtitle: `${lines.length} lines, too long to show here` }];
	return [block, { id: "allow", title: "Allow once", subtitle: "Exactly what is listed below" }, ...shown];
}

const PICK = `local a = rex.args
local id, why = rex.ui.pick({ title = a.title, placeholder = a.placeholder, items = a.items, timeout = 3600 })
return { id = id, why = why }`;

/** why is Rex's reason for no answer: cancelled, timeout, busy, no_client, unsupported or failed. */
function pick(rex: string, args: object, signal: AbortSignal): Promise<{ id?: string; why?: string }> {
	return new Promise((done) => {
		const child = spawn(rex, ["do", "--autostart=false", "--json", "-e", PICK, "--args", "-"], { signal, stdio: ["pipe", "pipe", "ignore"] });
		let out = "";
		child.stdout.on("data", (data) => (out += data));
		child.on("error", () => done({}));
		child.on("close", () => {
			try {
				done(JSON.parse(out));
			} catch {
				done({});
			}
		});
		child.stdin.on("error", () => {});
		child.stdin.end(JSON.stringify(args));
	});
}

const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** Resolves only with an answer. When Rex can't ask, or the popup is dismissed, the terminal prompt stays the way to answer. */
export async function askInRex(title: string, lines: CommandLine[], signal: AbortSignal): Promise<Answer> {
	const never = new Promise<Answer>(() => {});
	const { REX_BLOCK: block, REX_BIN_DIR: bin } = process.env;
	if (!block || !bin) return never;
	const rex = join(bin, "rex");
	while (!signal.aborted) {
		const { id, why } = await pick(rex, { title, placeholder: "Esc: answer in the terminal instead", items: popupRows(lines) }, signal);
		if (id === "allow" || id === "block") return id;
		if (id === "review") {
			spawn(rex, ["focus", block], { stdio: "ignore" }).on("error", () => {});
			return never;
		}
		// Choosing a line of the command answers nothing, and another question may be open first.
		if (id === undefined && why !== "busy" && why !== "timeout") return never;
		if (why === "busy") await pause(2000);
	}
	return never;
}

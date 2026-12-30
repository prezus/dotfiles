/**
 * The approval window: a program Rex runs in a floating pane (rex.ts opens it).
 *
 *   bun window.ts DIR     reads DIR/request.json, writes "allow" or "block" to DIR/answer
 *
 * Colors are the terminal's own 16, so the window follows the Rex theme.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CommandLine } from "./guard.ts";

export type Answer = "allow" | "block";
export type Request = { agent: string; cwd: string; reasons: string[]; lines: CommandLine[] };
export type State = { choice: Answer; scroll: number };
type Button = { answer: Answer; from: number; to: number };
type Screen = { rows: string[]; buttonRow: number; buttons: Button[]; maxScroll: number };

const paint = (code: string, text: string): string => `\x1b[${code}m${text}\x1b[0m`;
const pad = (text: string, width: number): string => text + " ".repeat(Math.max(0, width - Bun.stringWidth(text)));

/** Cuts text into pieces that fit the width. Never drops any of it. */
export function wrap(text: string, width: number): string[] {
	const out = [""];
	let used = 0;
	for (const char of text) {
		const w = Bun.stringWidth(char);
		if (used + w > width && used > 0) {
			out.push("");
			used = 0;
		}
		out[out.length - 1] += char;
		used += w;
	}
	return out;
}

function commandRows(lines: CommandLine[], width: number): { text: string; risky: boolean }[] {
	const digits = String(lines.length).length;
	return lines.flatMap(({ number, text, risky }) =>
		wrap(text, Math.max(1, width - digits - 5)).map((part, i) => ({
			text: `${risky && i === 0 ? "▶" : " "} ${(i === 0 ? String(number) : "").padStart(digits)} │ ${part}`,
			risky,
		})),
	);
}

/** Where to start: the first risky line in view, with one line above it. */
export const firstScroll = (request: Request, columns: number): number =>
	Math.max(0, commandRows(request.lines, columns - 6).findIndex((row) => row.risky) - 1);

export function draw(request: Request, state: State, columns: number, height: number): Screen {
	const inner = columns - 4;
	const command = commandRows(request.lines, inner - 2);
	const top = [
		paint("1;30;43", pad(`  ⚠  ${request.agent} needs your approval`, columns)),
		"",
		...request.reasons.flatMap((reason) => wrap(`${reason[0]?.toUpperCase()}${reason.slice(1)}`, inner - 2).map((part, i) => `  ${paint("1;33", `${i === 0 ? "•" : " "} ${part}`)}`)),
		...wrap(`in ${request.cwd}`, inner).map((part) => `  ${paint("2", part)}`),
		"",
	];
	const room = Math.max(1, height - top.length - 6);
	const maxScroll = Math.max(0, command.length - room);
	const from = Math.min(Math.max(0, state.scroll), maxScroll);
	const below = command.length - from - room;

	const edge = (left: string, note: string, right: string) => {
		const label = note && ` ${note} `;
		return `  ${paint("2", `${left}─`)}${note ? paint("33", label) : ""}${paint("2", `${"─".repeat(Math.max(0, inner - 3 - Bun.stringWidth(label)))}${right}`)}`;
	};
	const count = (n: number, where: string) => (n > 0 ? `${n} more ${where}` : "");
	const box = [
		edge("╭", count(from, "above"), "╮"),
		...command.slice(from, from + room).map((row) => `  ${paint("2", "│")}${paint(row.risky ? "1;33" : "0", pad(row.text, inner - 2))}${paint("2", "│")}`),
		edge("╰", count(below, "below, ↓ to read"), "╯"),
	];

	const labels: [Answer, string, string][] = [
		["block", "   Block   ", "1;97;41"],
		["allow", "   Allow once   ", "1;30;42"],
	];
	const buttons: Button[] = [];
	let row = "  ";
	for (const [answer, label, color] of labels) {
		const start = Bun.stringWidth(Bun.stripANSI(row)) + 1;
		row += state.choice === answer ? paint(color, label) : paint("7;2", label);
		buttons.push({ answer, from: start, to: start + label.length - 1 });
		row += "  ";
	}
	const rows = [...top, ...box, "", row, "", `  ${paint("2", "←→ choose   Enter confirm   Esc block   ↑↓ scroll")}`];
	return { rows, buttonRow: top.length + box.length + 2, buttons, maxScroll };
}

/** What a chunk of input does: a new state, or an answer. Letters do nothing, so typing cannot approve. */
export function press(input: string, state: State, screen: Screen): State | Answer {
	let next = state;
	const scroll = (by: number) => (next = { ...next, scroll: Math.min(screen.maxScroll, Math.max(0, next.scroll + by)) });
	for (const [key, button, x, y] of input.matchAll(/\x1b\[<(\d+);(\d+);(\d+)[Mm]|\x1b[[O][A-Z]|\x1b\[[\d;]*~|[\s\S]/g)) {
		if (button !== undefined) {
			if (button === "64") scroll(-3);
			else if (button === "65") scroll(3);
			else if (button === "0" && key.endsWith("M") && Number(y) === screen.buttonRow) {
				const hit = screen.buttons.find((b) => Number(x) >= b.from && Number(x) <= b.to);
				if (hit) return hit.answer;
			}
		} else if (key === "\r" || key === "\n") return next.choice;
		else if (key === "\x1b" || key === "\x03") return "block";
		else if (/^\x1b[[O]D$/.test(key)) next = { ...next, choice: "block" };
		else if (/^\x1b[[O]C$/.test(key)) next = { ...next, choice: "allow" };
		else if (key === "\t" || key === "\x1b[Z") next = { ...next, choice: next.choice === "allow" ? "block" : "allow" };
		else if (/^\x1b[[O]A$/.test(key)) scroll(-1);
		else if (/^\x1b[[O]B$/.test(key)) scroll(1);
		else if (key === "\x1b[5~") scroll(-10);
		else if (key === "\x1b[6~") scroll(10);
	}
	return next;
}

if (import.meta.main) {
	const dir = process.argv[2]!;
	const request: Request = JSON.parse(readFileSync(join(dir, "request.json"), "utf8"));
	const size = (): [number, number] => [process.stdout.columns ?? 80, process.stdout.rows ?? 24];
	let state: State = { choice: "block", scroll: firstScroll(request, size()[0]) };
	let screen: Screen;
	const show = () => {
		screen = draw(request, state, ...size());
		state = { ...state, scroll: Math.min(state.scroll, screen.maxScroll) };
		process.stdout.write(`\x1b[H${screen.rows.map((row) => `${row}\x1b[K`).join("\r\n")}\x1b[J`);
	};
	// Alternate screen, no cursor, no line wrap, mouse clicks.
	process.stdout.write("\x1b]2;secret-guard\x07\x1b[?1049h\x1b[?25l\x1b[?7l\x1b[?1000h\x1b[?1006h");
	process.stdin.setRawMode?.(true);
	show();
	process.stdout.on("resize", show);
	// Keys already on their way when the window opened were meant for something else.
	const opened = Date.now();
	process.stdin.on("data", (data) => {
		if (Date.now() - opened < 500) return;
		const result = press(data.toString(), state, screen);
		if (result === "allow" || result === "block") {
			writeFileSync(join(dir, "answer"), result);
			process.stdout.write("\x1b[?1000l\x1b[?1006l\x1b[?7h\x1b[?25h\x1b[?1049l");
			process.exit(0);
		}
		state = result;
		show();
	});
}

/**
 * Secret Guard: the rules, shared by every agent.
 *
 * Pi (~/.pi/agent/extensions/secret-guard.ts) and OpenCode
 * (~/.config/opencode/plugins/secret-guard/) are thin adapters over this file, so a
 * rule added here guards both. It has no agent imports and no side effects.
 *
 * - riskyBash(): commands to refuse or ask about before they run.
 * - commandLines() / excerpt(): the command as the person approving it should see it.
 * - isSecretPath(): files whose contents are secrets.
 * - maskText() / maskDeep(): what to hide in anything headed for the model, by
 *   known token format and by the real values `learn.ts` recorded (known.ts).
 *
 * This catches habits and accidents, not a determined agent: `python -c` reading a
 * file is invisible to riskyBash, and an encoded secret passes every mask. An OS
 * sandbox is the real boundary.
 */

import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import type { KnownValues } from "./known.ts";

export const REDACTED = "«secret masked by secret-guard»";

// High-confidence token formats. Each match is replaced whole.
const TOKEN_PATTERNS: RegExp[] = [
	/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
	/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/g, // OpenAI, Anthropic
	/\bgh[pousr]_[A-Za-z0-9]{36,}\b/g, // GitHub
	/\bgithub_pat_[A-Za-z0-9_]{40,}\b/g,
	/\bglpat-[A-Za-z0-9_-]{20,}\b/g, // GitLab
	/\bnpm_[A-Za-z0-9]{36}\b/g,
	/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, // AWS access key id
	/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, // Slack
	/\bAIza[0-9A-Za-z_-]{35}\b/g, // Google
	/\b[rs]k_live_[0-9A-Za-z]{20,}\b/g, // Stripe
	/\bops_[A-Za-z0-9_-]{40,}/g, // 1Password service account
	/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, // JWT
	/\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/g,
];

// `NAME=value` / `"name": "value"` where the name says secret and the value looks
// like one: long, no dots or spaces (so `process.env.X` and prose survive), and
// mixing letters and digits. Only the value is masked.
const ASSIGNMENT =
	/((?:[A-Za-z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|CLIENT_?SECRET)[A-Za-z0-9_]*|"[A-Za-z]*(?:[Ss]ecret|[Tt]oken|[Pp]assword|[Aa]pi[Kk]ey|[Aa]ccess[Kk]ey)")\s*[:=]\s*["']?)([A-Za-z0-9_\-+/=]{16,})/gi;
const looksSecret = (value: string): boolean => /[A-Za-z]/.test(value) && /\d/.test(value);

export function redact(text: string): { text: string; count: number } {
	let count = 0;
	let out = text;
	for (const pattern of TOKEN_PATTERNS) {
		out = out.replace(pattern, () => {
			count++;
			return REDACTED;
		});
	}
	out = out.replace(ASSIGNMENT, (match, name: string, value: string) => {
		if (!looksSecret(value)) return match;
		count++;
		return name + REDACTED;
	});
	return { text: out, count };
}

const SECRET_NAMES: RegExp[] = [
	/^\.env(?:\..+)?$/,
	/^\.dev\.vars$/,
	/^\.(?:netrc|npmrc|pypirc|pgpass)$/,
	/^auth\.json$/,
	/^web-search\.json$/,
	/^credentials(?:\.json)?$/,
	/^secrets?\.(?:json|ya?ml|toml)$/,
	/\.(?:pem|key|p12|pfx|jks|keystore)$/,
	/^id_(?:rsa|ed25519|ecdsa|dsa)$/,
];
const NOT_SECRET = /\.(?:example|sample|template|defaults?|dist)(?:\.|$)/;
// Certificates and public keys share .pem with private keys but are meant to be shared.
const PUBLIC_PEM = /^(?!.*priv).*(?:public|cert(?:ificate)?s?|chain|root-?ca\d*|^ca)(?:[-_.][\w.-]*)?\.pem$/i;
const SECRET_DIRS = [".ssh", ".aws", ".gnupg", ".config/op", ".kube"].map((d) => `${homedir()}/${d}/`);

export const expandHome = (p: string): string =>
	p === "~" ? homedir() : p.startsWith("~/") ? homedir() + p.slice(1) : p.replace(/^\$HOME(?=\/|$)/, homedir());

export function isSecretPath(raw: string, cwd: string): boolean {
	if (raw.includes("\n")) return false; // prose or a script, not a path
	const path = resolve(cwd, expandHome(raw.replace(/^@/, "")));
	const name = basename(path);
	if (NOT_SECRET.test(name) || PUBLIC_PEM.test(name)) return false;
	return SECRET_NAMES.some((re) => re.test(name)) || SECRET_DIRS.some((dir) => path.startsWith(dir));
}


// Leading words that change nothing about what the rest of the segment does.
const PREFIXES = new Set(["command", "exec", "time", "nohup", "if", "then", "else", "elif", "while", "until", "do", "!", "{"]);
// Commands that run another one as root, and their flags that take the next word as a value.
const ADMIN = new Set(["sudo", "doas", "pkexec"]);
const ADMIN_VALUE_FLAG = /^(?:-[A-Za-z]*[ugpCTURDrt]|--(?:user|group|prompt|chdir|chroot|host|close-from|command-timeout|other-user|role|type))$/;
// Commands that can name a secret file without revealing or changing it.
const HARMLESS = new Set(["ls", "test", "[", "[[", "stat", "file", "realpath", "dirname", "basename", "echo", "printf"]);
const SHELLS = new Set(["bash", "sh", "zsh", "fish"]);

interface Word {
	text: string;
	/** The parts the shell expands: everything but single-quoted and escaped text. */
	live: string;
	/** The command this word belongs to. */
	owner: Segment;
}

interface Segment {
	words: string[];
	/** The same words, with what the shell expands in each. */
	full: Word[];
	/** Text in which the shell expands variables, unquoted heredocs included. */
	live: string;
	/** Leading NAME=value words. */
	assigns: Word[];
	redirects: { op: string; fd: string; target: string }[];
	/** Heredoc bodies fed to this command. */
	heredocs: string[];
	/** Inside $(...), <(...) or backticks: the word its output becomes part of. */
	into?: Word;
	/** The command this segment's stdout is piped into, if any. */
	pipedTo?: Segment;
	/** Run through sudo or the like. */
	admin: boolean;
	/** Where the segment is in the command. */
	start: number;
	end: number;
}

function stripPrefixes(words: Word[]): Word[] {
	let k = 0;
	while (k < words.length) {
		const { text } = words[k]!;
		if (/^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(text) || PREFIXES.has(text)) {
			k++;
		} else if (ADMIN.has(basename(text))) {
			k++;
			while (words[k]?.text.startsWith("-")) k += ADMIN_VALUE_FLAG.test(words[k]!.text) ? 2 : 1;
		} else if (text === "env" && words.slice(k + 1).some((w) => !w.text.startsWith("-") && !w.text.includes("="))) {
			// env FOO=1 cmd runs cmd; a bare env (or with only flags) dumps the environment.
			k++;
			while (k < words.length && (words[k]!.text.startsWith("-") || words[k]!.text.includes("="))) k++;
		} else {
			break;
		}
	}
	return words.slice(k);
}

/**
 * Splits a command into the simple commands the shell would run. Quotes, comments and
 * heredocs are data, not commands, so prose in a commit message or a Python heredoc is
 * not mistaken for one; $(...) and backticks inside double quotes do run, and are split out.
 */
function segments(src: string): Segment[] {
	const out: Segment[] = [];
	const pending: { delimiter: string; quoted: boolean; tabs: boolean; segment: Segment }[] = [];
	// Where the text being read starts in src: a heredoc body is read on its own.
	let base = 0;

	/** Reads text the shell expands but does not split: a double-quoted string or a heredoc body. */
	function expanding(text: string, i: number, close: string | undefined, word: Word): number {
		while (i < text.length && text[i] !== close) {
			if (text[i] === "\\") {
				word.text += text[i + 1] ?? "";
				i += 2;
			} else {
				i = character(text, i, word);
			}
		}
		return i + 1;
	}

	/** One character, or one whole substitution. */
	function character(text: string, i: number, word: Word): number {
		if (text.startsWith("$((", i)) {
			const end = text.indexOf("))", i);
			const stop = end < 0 ? text.length : end + 2;
			word.text += text.slice(i, stop);
			word.live += text.slice(i, stop);
			return stop;
		}
		const open = text.startsWith("$(", i) ? 2 : text[i] === "`" ? 1 : 0;
		if (open) {
			word.text += "$()";
			return commands(text, i + open, open === 2 ? ")" : "`", word);
		}
		word.text += text[i];
		word.live += text[i];
		return i + 1;
	}

	/** Reads commands up to the closing character; returns the index after it. */
	function commands(text: string, i: number, close: string | undefined, into?: Word): number {
		const blank = (): Segment => ({ words: [], full: [], live: "", assigns: [], redirects: [], heredocs: [], into, admin: false, start: -1, end: -1 });
		let segment = blank();
		let words: Word[] = [];
		let word: Word | undefined;
		let redirect: { op: string; fd: string } | undefined;
		let quoted = false;
		let upstream: Segment | undefined;

		const endWord = () => {
			if (!word) return;
			if (!redirect) words.push(word);
			else if (redirect.op.startsWith("<<") && redirect.op !== "<<<") {
				pending.push({ delimiter: word.text, quoted, tabs: redirect.op === "<<-", segment });
			} else {
				segment.live += " " + word.live;
				if (redirect.op !== "<<<") segment.redirects.push({ ...redirect, target: word.text });
			}
			word = redirect = undefined;
			quoted = false;
		};
		const endSegment = (piped = false) => {
			endWord();
			const kept = stripPrefixes(words);
			segment.words = kept.map((w) => w.text);
			segment.full = kept;
			segment.assigns = words.slice(0, words.length - kept.length).filter((w) => /^\w+\+?=/.test(w.text));
			segment.live += " " + kept.map((w) => w.live).join(" ");
			const dropped = words.slice(0, words.length - kept.length).map((w) => w.text);
			// sudo -k only forgets the last approval.
			segment.admin = dropped.some((w) => ADMIN.has(basename(w))) && !(kept.length === 0 && has(dropped, "-k", "-K", "--reset-timestamp", "--remove-timestamp"));
			segment.end = base + Math.min(i, text.length);
			const empty = words.length === 0 && segment.redirects.length === 0;
			if (!empty) {
				if (upstream) upstream.pipedTo = segment;
				out.push(segment);
				upstream = piped ? segment : undefined;
			}
			segment = blank();
			words = [];
			redirect = undefined;
		};

		while (i < text.length) {
			const c = text[i]!;
			if (segment.start < 0 && !/[\s;&|()]/.test(c)) segment.start = base + i;
			if (c === close) {
				endSegment();
				return i + 1;
			}
			if (c === "\n") {
				endSegment();
				i = heredocBodies(text, i + 1);
			} else if (/\s/.test(c)) {
				endWord();
				i++;
			} else if (c === "#" && !word) {
				while (i < text.length && text[i] !== "\n") i++;
			} else if (c === "\\") {
				if (text[i + 1] !== "\n") {
					word ??= { text: "", live: "", owner: segment };
					word.text += text[i + 1] ?? "";
					quoted = true;
				}
				i += 2;
			} else if (c === "'" || text.startsWith("$'", i)) {
				word ??= { text: "", live: "", owner: segment };
				quoted = true;
				const ansi = c === "$";
				i += ansi ? 2 : 1;
				while (i < text.length && text[i] !== "'") {
					if (ansi && text[i] === "\\") i++;
					word.text += text[i++] ?? "";
				}
				i++;
			} else if (c === '"') {
				word ??= { text: "", live: "", owner: segment };
				quoted = true;
				i = expanding(text, i + 1, '"', word);
			} else if ((c === "<" || c === ">") && text[i + 1] === "(") {
				word ??= { text: "", live: "", owner: segment };
				word.text += "$()";
				i = commands(text, i + 2, ")", word);
			} else if (c === "<" || c === ">" || text.startsWith("&>", i)) {
				let fd = "";
				if (c === "&") {
					fd = "&";
					i++;
				} else if (word && !quoted && /^\d+$/.test(word.text)) {
					fd = word.text;
					word = undefined;
				}
				endWord();
				const op = /^(?:<<<|<<-|<<|<>|<&|>>|>&|>\||[<>])/.exec(text.slice(i, i + 3))![0];
				redirect = { op, fd };
				i += op.length;
			} else if (c === "|" || c === "&" || c === ";" || c === "(" || c === ")") {
				const double = text[i + 1] === c && (c === "|" || c === "&");
				endSegment(c === "|" && !double);
				i += double || text.startsWith("|&", i) ? 2 : 1;
				if (c === "(") i = commands(text, i, ")", into);
			} else {
				word ??= { text: "", live: "", owner: segment };
				i = character(text, i, word);
			}
		}
		endSegment();
		return i;
	}

	function heredocBodies(text: string, i: number): number {
		for (const { delimiter, quoted, tabs, segment } of pending.splice(0)) {
			let body = "";
			const outer = base;
			const start = base + i;
			while (i < text.length) {
				const end = text.indexOf("\n", i);
				const line = text.slice(i, end < 0 ? text.length : end);
				i = end < 0 ? text.length : end + 1;
				if ((tabs ? line.replace(/^\t+/, "") : line) === delimiter) break;
				body += line + "\n";
			}
			segment.heredocs.push(body);
			if (quoted) continue;
			const word: Word = { text: "", live: "", owner: segment };
			base = start;
			expanding(body, 0, undefined, word);
			base = outer;
			segment.live += " " + word.live;
		}
		return i;
	}

	commands(src, 0, undefined);
	return out;
}

const has = (words: string[], ...flags: string[]) => words.some((w) => flags.includes(w));
/** Commands that keep only the NAME of each NAME=value line, or print nothing. */
function hidesValues(words: string[]): boolean {
	const [cmd] = words;
	const args = words.slice(1).join(" ");
	if (cmd === "cut") return /(?:^| )-d ?=(?: |$)/.test(args) && /(?:^| )-f ?1(?: |$)/.test(args);
	// awk -F= '{print $1}' and sed 's/=.*//', with nothing else in the program.
	if (cmd === "awk") return /^-F ?= [^{}]*\{ *print \$1 *;? *\}$/.test(args);
	if (cmd === "sed") return /^(?:-[Er] )?s\/=\.\*\/[^&\\/]*\/$/.test(args);
	return (cmd === "grep" || cmd === "rg") && has(words, "-q", "--quiet");
}
const shortFlag = (words: string[], letter: string) => words.some((w) => /^-[A-Za-z]+$/.test(w) && w.includes(letter));
const DANGEROUS_RM_TARGET = /^(?:\/|~\/?|\$HOME\/?|\/Users\/?|\/home\/?|\*|\.\.?\/?|\.git\/?)$/;

/** One thing wrong with a command, and the part of it (from start to end) that does it. */
export type Finding = { reason: string; start: number; end: number };
/** reason joins every finding's, for the agent; a file verdict has no findings. */
export type Verdict = { action: "block" | "ask"; reason: string; findings?: Finding[] };
/** Not a secret, but lost work: agents put worktrees in temp folders, which get cleaned. */
export const WORKTREE_ADD =
	"creates a git worktree at a path of your choosing. Run `git wt add <branch> [base]` instead (or `git wt review <branch>` for a detached checkout of a remote branch): it picks the folder and prints it";
const block = (reason: string): Verdict => ({ action: "block", reason });
const ask = (reason: string): Verdict => ({ action: "ask", reason });

/** What riskyBash has learned while walking a command, shared with the commands nested in it. */
interface Context {
	cwd: string;
	/** Whether this command's stdout reaches the agent. */
	shown: boolean;
	/** Under op run, where the environment's secrets come from 1Password and output is masked. */
	opRun: boolean;
	/** After set -x, which prints every command with its values filled in. */
	tracing: boolean;
	/** Variables assigned from a secret-looking one, or from a dump of the environment. */
	secretVars: Set<string>;
	/** Variables and files that hold a 1Password value. */
	opVars: Set<string>;
	opFiles: Set<string>;
}

// Commands that show what they are given rather than consume it.
const DISPLAYS = new Set(["cat", "bat", "head", "tail", "less", "more", "tee", "echo", "printf", "print", "xxd", "od", "hexdump", "strings", "base64", "base32", "jq", "yq", "grep", "rg", "sed", "awk", "cut", "tr", "sort", "uniq", "rev", "tac", "nl", "fold", "fmt", "column", "paste", "expand"]);
// Of those, the ones xargs would print through.
const VERBATIM = new Set(["cat", "bat", "echo", "printf", "print", "tee", "head", "tail"]);
// Of those, the ones whose arguments are a program or a pattern, so a secret there is compared, not shown.
const COMPARES = new Set(["jq", "yq", "grep", "rg", "awk", "sed"]);
const DECLARES = new Set(["export", "declare", "typeset", "local", "readonly"]);
const READS = new Set(["read", "mapfile", "readarray"]);
const TERMINAL = /^\/dev\/(?:stdout|stderr|tty|fd\/[12])$/;

/** Where a value ends up: shown to the agent, kept in variables or files, or (neither) consumed. */
interface Sink {
	printed: boolean;
	vars: string[];
	files: string[];
}
const CONSUMED: Sink = { printed: false, vars: [], files: [] };

/** Follows a command's stdout. keyed means NAME=value lines, which cut -d= -f1 makes safe. */
function sinkOf(segment: Segment, ctx: Context, keyed = false): Sink {
	const shown: Sink = { printed: ctx.shown, vars: [], files: [] };
	const file = segment.redirects.findLast(toFile)?.target;
	if (file !== undefined) return TERMINAL.test(file) ? { ...CONSUMED, printed: true } : { ...CONSUMED, files: [file] };
	if (segment.pipedTo) return fedTo(segment.pipedTo, ctx, keyed);
	if (!segment.into) return shown;

	const { owner, text } = segment.into;
	const name = /^([A-Za-z_]\w*)\+?=/.exec(text)?.[1];
	if (name && (owner.assigns.includes(segment.into) || DECLARES.has(owner.words[0] ?? ""))) {
		return { printed: ctx.tracing, vars: [name], files: [] };
	}
	// "$(op read …)" as the command itself: the shell's "command not found" names it.
	if (owner.full[0] === segment.into) return { ...CONSUMED, printed: true };
	return ctx.tracing ? { ...CONSUMED, printed: true } : fedTo(owner, ctx, keyed);
}

/** What becomes of a value given to a command, as an argument or on stdin. */
function fedTo(segment: Segment, ctx: Context, keyed = false): Sink {
	const [cmd = "", ...args] = segment.words;
	if (READS.has(cmd)) return { ...CONSUMED, vars: args.filter((w) => /^[A-Za-z_]\w*$/.test(w)) };
	if (cmd === "for") return { ...CONSUMED, vars: args.slice(0, 1) };
	if (cmd === "curl" && (shortFlag(args, "v") || args.some((w) => /^--(?:verbose|trace)/.test(w)))) return { ...CONSUMED, printed: true };
	if ((cmd === "grep" || cmd === "rg") && has(args, "-q", "--quiet")) return CONSUMED;
	if (keyed && hidesValues(segment.words)) return CONSUMED;
	// ssh host "echo $(op read …)" or op read … | ssh host cat: the command inside does the printing.
	for (const command of nestedCommands(segment)) {
		const inner = { ...ctx, shown: sinkOf(segment, ctx).printed };
		const shows = segments(command).find((s) => DISPLAYS.has(s.words[0] ?? "") && (s.words.length === 1 || s.words.some((w) => w.includes("$()"))));
		if (shows && sinkOf(shows, inner).printed) return { ...CONSUMED, printed: true };
	}
	const xargsShows = cmd === "xargs" && (args.every((w) => w.startsWith("-")) || args.some((w) => VERBATIM.has(w)));
	if (!xargsShows && !DISPLAYS.has(cmd)) return CONSUMED;
	const sink = sinkOf(segment, ctx, keyed);
	return cmd === "tee" ? { ...sink, files: [...sink.files, ...args.filter((w) => !w.startsWith("-"))] } : sink;
}

function remember(sink: Sink, vars: Set<string>, ctx: Context): void {
	for (const name of sink.vars) vars.add(name);
	if (vars === ctx.opVars) for (const file of sink.files) ctx.opFiles.add(resolve(ctx.cwd, expandHome(file)));
}

/**
 * 1Password: a secret may go into a process, a variable or a file, but never where the
 * agent reads it. op run masks its child's output by default, so it is fine. Anything
 * else that writes a secret to stdout is followed to where it lands, and blocked only
 * if that is the agent.
 */
// `field[type]=value` assignments for op item create/edit that carry a secret.
const SECRET_ASSIGNMENT = /^[^=]*(?:\[(?:password|concealed|otp)\]|pass|secret|token|credential|key)[^=]*=(.+)$/i;

/** The op commands that write a secret to stdout, or undefined. */
function opPrints(args: string[], json: boolean): string | undefined {
	const [sub, sub2] = args;
	if (has(args, "--reveal", "--otp")) return "revealed 1Password secrets (--reveal/--otp)";
	if (sub === "read" || sub === "inject") return `a 1Password secret (op ${sub})`;
	if (sub === "document" && sub2 === "get") return "a 1Password document";
	if (sub === "environment" && sub2 === "read") return "a 1Password Environment's secrets";
	// The default output conceals sensitive fields (that is what --reveal undoes); JSON does not.
	if (sub === "item" && json && has([sub2 ?? ""], "get", "create", "edit")) return `an item as JSON, concealed values included (op item ${sub2}). The default output hides them`;
	if (sub === "signin" && has(args, "--raw")) return "a 1Password session token (signin --raw)";
	if (sub === "run" && has(args, "--no-masking")) return "op run output with secret masking turned off (--no-masking)";
	if ((sub === "service-account" && sub2 === "create") || (sub === "connect" && (sub2 === "token" || sub2 === "server") && has(args, "create"))) {
		return `a new 1Password credential (op ${sub} ${sub2})`;
	}
	return undefined;
}

function opVerdict(segment: Segment, ctx: Context): Verdict | undefined {
	const args = segment.words.slice(1);
	const [sub, sub2] = args;
	const own = sub === "run" && args.includes("--") ? args.slice(0, args.indexOf("--")) : args;
	if (has(own, "--help", "-h")) return undefined;
	const json =
		own.includes("--format=json") || own.some((w, i) => w === "--format" && own[i + 1] === "json") || segment.assigns.some((w) => w.text === "OP_FORMAT=json");

	const what = opPrints(own, json);
	if (what) {
		const flag = own.findIndex((w) => w === "-o" || w === "--out-file");
		const outFile = flag >= 0 ? own[flag + 1] : own.find((w) => w.startsWith("--out-file="))?.slice("--out-file=".length);
		const sink =
			outFile !== undefined && !TERMINAL.test(outFile)
				? { ...CONSUMED, files: [outFile] }
				: sinkOf(segment, ctx, sub === "inject" || sub === "environment");
		if (sink.printed) return block(`prints ${what} where the agent reads it. Use \`op run -- <cmd>\`, or send it straight to the command, variable or file that needs it`);
		remember(sink, ctx.opVars, ctx);
	}
	if (sub === "service-account" && sub2 === "create") return ask("creates a 1Password service account");
	if (sub === "item" && (sub2 === "create" || sub2 === "edit")) {
		const generated = args.some((w) => w.startsWith("--generate-password") || w.startsWith("--ssh-generate-key"));
		// A value from $(...) or a variable was never seen by the agent.
		const typed = args.some((w) => !w.startsWith("-") && !/^\$/.test(SECRET_ASSIGNMENT.exec(w)?.[1] ?? "$"));
		if (typed) {
			return ask(`writes a secret typed into the command to your 1Password vault (op item ${sub2}), so the agent already has the value. Prefer --generate-password, or take it from its source with $(...)`);
		}
		return ask(`writes an item to your 1Password vault (op item ${sub2}${generated ? ", value generated by 1Password and never shown" : ""})`);
	}
	return undefined;
}

/** Whether a redirection sends stdout to a file, away from the agent. */
const toFile = (r: Segment["redirects"][number]): boolean =>
	/^>[>|]?$/.test(r.op) && (r.fd === "" || r.fd === "1" || r.fd === "&");

const SECRET_VAR = /TOKEN|SECRET|PASSWORD|API_?KEY|ACCESS_?KEY/i;
// A count, a list of parsed tokens, or where a secret lives: not the secret.
const NOT_SECRET_VAR = /(?:tokens|_count|_file|_path)$/i;
const isSecretVar = (name: string): boolean => SECRET_VAR.test(name) && !NOT_SECRET_VAR.test(name);
/** Variables whose value the shell fills in. ${VAR:+x} says only whether VAR is set. */
const expandedVars = (live: string): string[] =>
	[...live.matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)(:?\+)?/g)].filter((m) => !m[2]).map((m) => m[1]!);

/** A NAME=value word copies what it expands into NAME. */
function trackAssignments(segment: Segment, ctx: Context): void {
	for (const { text, live } of DECLARES.has(segment.words[0] ?? "") ? [...segment.assigns, ...segment.full] : segment.assigns) {
		const name = /^([A-Za-z_]\w*)\+?=/.exec(text)?.[1];
		if (!name) continue;
		const from = expandedVars(live);
		if (from.some((v) => ctx.opVars.has(v))) ctx.opVars.add(name);
		else if (from.some((v) => isSecretVar(v) || ctx.secretVars.has(v))) ctx.secretVars.add(name);
	}
}

/** A command that uses a variable or file holding a secret. */
function usesSecret(segment: Segment, ctx: Context): Verdict | undefined {
	const [cmd = "", ...args] = segment.words;
	if (cmd === "[" || cmd === "[[" || cmd === "test") return undefined;
	const vars = expandedVars(segment.live);
	const holdsOp = (path: string) => ctx.opFiles.has(resolve(ctx.cwd, expandHome(path)));
	const reads = [...args, ...segment.redirects.filter((r) => r.op === "<").map((r) => r.target)];

	if (vars.some((v) => ctx.opVars.has(v)) || reads.some(holdsOp)) {
		const sink = ctx.tracing ? { ...CONSUMED, printed: true } : fedTo(segment, ctx);
		if (sink.printed) return block("prints a value read from 1Password where the agent reads it. Pass it to the command that needs it without echoing it");
		remember(sink, ctx.opVars, ctx);
	}
	if (vars.some((v) => !ctx.opVars.has(v) && (isSecretVar(v) || ctx.secretVars.has(v)))) {
		if (!ctx.opRun) return ask("expands a secret-looking variable");
		// op run masks these values as they are, so only printing or transforming one matters.
		const inArgs = segment.full.some((w) => expandedVars(w.live).some((v) => isSecretVar(v) || ctx.secretVars.has(v)));
		if (inArgs && COMPARES.has(cmd) && !ctx.tracing) return undefined;
		const sink = ctx.tracing ? { ...CONSUMED, printed: true } : fedTo(segment, ctx);
		if (sink.printed) return ask("prints a secret-looking variable");
		remember(sink, ctx.secretVars, ctx);
	}
	return undefined;
}
// Names safe to print: nothing that hints at a credential, or a URL that may embed one.
const plainVar = (name: string): boolean =>
	/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !/TOKEN|SECRET|PASS|PWD|KEY|CRED|AUTH|COOKIE|SESSION|URL|URI|DSN|CONN/i.test(name);

/** The arguments that could be files: grep's pattern is text to look for, not a path. */
function fileArgs(cmd: string, args: string[]): string[] {
	if (!/^(?:e|f)?grep$|^rg$/.test(cmd) || args.some((w) => /^-[A-Za-z]*[ef]|^--(?:regexp|file|files)\b/.test(w))) return args;
	const pattern = args.findIndex((w) => !w.startsWith("-"));
	return args.filter((_, i) => i !== pattern);
}

// ssh options that take a value, so the next word is not the host.
const SSH_VALUE_FLAG = /^-[A-Za-z]*[bcDEeFIiJLlmOopQRSWw]$/;

/** Commands hidden inside this one: a shell's -c string or stdin, and what ssh runs remotely. */
function nestedCommands({ words, heredocs, pipedTo }: Segment): string[] {
	const [cmd] = words;
	const nested: string[] = [];
	words.forEach((w, i) => {
		if (!SHELLS.has(basename(w))) return;
		const flag = words.findIndex((x, j) => j > i && /^-[A-Za-z]*c$/.test(x));
		if (flag > 0 && words[flag + 1]) nested.push(words[flag + 1]!);
	});
	if (cmd === "eval") nested.push(words.slice(1).join(" "));
	if (cmd === "ssh") {
		let host = 1;
		while (words[host]?.startsWith("-")) host += SSH_VALUE_FLAG.test(words[host]!) ? 2 : 1;
		nested.push(words.slice(host + 1).join(" "));
	}
	if (cmd === "ssh" || words.some((w) => SHELLS.has(basename(w))) || SHELLS.has(pipedTo?.words[0] ?? "")) nested.push(...heredocs);
	return nested;
}

// Commands that run the command after them.
const WRAPPERS = new Set(["timeout", "gtimeout", "nice", "caffeinate", "stdbuf", "xargs"]);

function segmentVerdict(segment: Segment, ctx: Context, opRunChild = false): Verdict | undefined {
	const { cwd } = ctx;
	const { words, redirects } = segment;
	const wrapped = WRAPPERS.has(words[0] ?? "") ? words.findIndex((w) => basename(w) === "op") : -1;
	if (wrapped > 0) return segmentVerdict({ ...segment, words: words.slice(wrapped) }, ctx, opRunChild);
	const [cmd, sub] = words;
	const args = words.slice(1);

	// op run hands its child to the check below, which knows the child's secrets are 1Password's.
	const isOpRun = basename(cmd ?? "") === "op";
	const runsIn = SHELLS.has(segment.pipedTo?.words[0] ?? "") ? segment.pipedTo! : segment;
	for (const command of isOpRun ? [] : nestedCommands(segment)) {
		const verdict = commandVerdict(command, { ...ctx, shown: sinkOf(runsIn, ctx).printed, opRun: ctx.opRun || opRunChild });
		if (verdict) return verdict;
	}
	if (cmd === "set") {
		const flags = args.join(" ");
		if (/(?:^| )-[a-z]*x|-o xtrace/.test(flags)) ctx.tracing = true;
		if (/(?:^| )\+[a-z]*x|\+o xtrace/.test(flags)) ctx.tracing = false;
	}

	if (cmd && basename(cmd) === "op") {
		// op run masks only 1Password values; the child can still print other secrets.
		const child = sub === "run" && args.includes("--") ? args.slice(args.indexOf("--") + 1) : [];
		const verdict = opVerdict(segment, ctx);
		if (verdict || child.length === 0) return verdict;
		return segmentVerdict({ ...segment, words: stripPrefixes(child.map((text) => ({ text, live: "", owner: segment }))).map((w) => w.text) }, ctx, true);
	}

	const shownPaths = HARMLESS.has(cmd!) || hidesValues(words) || (cmd === "find" && !args.some((w) => /^-(?:exec|ok|delete)/.test(w))) ? [] : fileArgs(cmd ?? "", args);
	const secretFile = [...shownPaths, ...redirects.map((r) => r.target)].find((w) => isSecretPath(w, cwd));
	if (secretFile) return ask(`touches a secret file (${secretFile})`);

	// Any argument to set changes shell options or positional parameters; only a bare set prints.
	const dumps =
		((cmd === "env" || cmd === "printenv") && args.every((w) => w.startsWith("-") || w.includes("="))) ||
		((cmd === "set" || cmd === "export" || cmd === "declare") && args.length === 0);
	const prints =
		(cmd === "printenv" && !args.every((w) => w.startsWith("-") || plainVar(w))) ||
		(cmd === "export" && has(args, "-p")) ||
		(cmd === "declare" && (shortFlag(args, "p") || (shortFlag(args, "x") && args.every((w) => w.startsWith("-")))));
	if (dumps || prints) {
		const sink = sinkOf(segment, ctx, true);
		if (sink.printed) return ask(dumps ? "dumps the environment" : "prints environment variables");
		remember(sink, ctx.secretVars, ctx);
	}
	const use = usesSecret(segment, ctx);
	if (use) return use;
	if (cmd === "security" && /^find-(?:generic|internet)-password$/.test(sub ?? "")) return ask("reads the macOS keychain");
	if (cmd === "gh" && sub === "auth" && has(args, "token")) return ask("prints the GitHub token");
	if (cmd === "gcloud" && args.some((w) => /print-(?:access|identity)-token/.test(w))) return ask("prints a cloud token");
	if (cmd === "aws" && sub === "configure" && (has(args, "export-credentials") || (has(args, "get") && !has(args, "region", "output")))) return ask("prints AWS credentials");
	// Secret managers, whose whole job here is to print the value.
	if (cmd === "aws" && sub === "secretsmanager" && has(args, "get-secret-value")) return ask("prints a secret from AWS Secrets Manager");
	if (cmd === "aws" && sub === "ssm" && has(args, "--with-decryption")) return ask("prints decrypted SSM parameters");
	if (cmd === "gcloud" && sub === "secrets" && has(args, "access")) return ask("prints a secret from Google Secret Manager");
	if (cmd === "az" && sub === "keyvault" && has(args, "secret") && has(args, "show", "download")) return ask("prints a secret from Azure Key Vault");
	if (cmd === "vault" && (sub === "read" || (sub === "kv" && has(args, "get")))) return ask("prints a secret from Vault");
	// `describe` shows only sizes; an output format shows the base64 values.
	if (cmd === "kubectl" && has(args, "secret", "secrets") && args.some((w) => /^(?:-o|--output)/.test(w))) {
		return ask("prints Kubernetes secret data");
	}
	// Another terminal's screen may show anything the user ran there.
	if (cmd === "rex" && (sub === "capture" || (sub === "block" && has(args, "capture", "stream")))) {
		return ask("reads another terminal's screen and scrollback, which may show secrets the user ran there");
	}

	if (cmd === "rm" && (shortFlag(args, "r") || has(args, "--recursive")) && args.some((w) => DANGEROUS_RM_TARGET.test(w))) {
		return ask("recursively deletes a home, root, parent or .git directory");
	}
	if (cmd === "git") {
		// Past git's own options: git -C <repo> worktree add.
		let i = 0;
		while (args[i]?.startsWith("-")) i += /^(?:-[Cc]|--git-dir|--work-tree)$/.test(args[i]!) ? 2 : 1;
		if (args[i] === "worktree" && args[i + 1] === "add") return block(WORKTREE_ADD);
		if (sub === "push" && (has(args, "--force", "-f") || args.some((w) => w.startsWith("+")))) return ask("force-pushes");
		if (sub === "reset" && has(args, "--hard")) return ask("discards uncommitted work (reset --hard)");
		if (sub === "clean" && (shortFlag(args, "f") || has(args, "--force"))) return ask("deletes untracked files (git clean)");
		if (sub === "checkout" && has(args, "--", ".")) return ask("discards working-tree changes (checkout)");
		if (sub === "restore" && !has(args, "--staged", "-S")) return ask("discards working-tree changes (restore)");
		if (sub === "branch" && has(args, "-D")) return ask("force-deletes a branch");
		if (sub === "stash" && has(args, "drop", "clear")) return ask("deletes stashed work");
	}
	if ((cmd === "chmod" || cmd === "chown") && shortFlag(args, "R") && args.some((w) => DANGEROUS_RM_TARGET.test(w))) {
		return ask("recursively changes permissions on a home or root directory");
	}
	return undefined;
}

// Commands for which "sudo" as an argument is text, or the name of something to look up.
const NAMES_COMMANDS = new Set([...HARMLESS, ...DISPLAYS, "for", "which", "type", "whereis", "man", "info", "tldr", "git", "brew", "pacman", "yay", "apt"]);

/** Root access: sudo in front, behind a wrapper (xargs sudo, find -exec sudo), or AppleScript's own prompt. */
function adminVerdict({ admin, words }: Segment): Verdict | undefined {
	const [cmd = "", ...args] = words;
	const wrapped = !cmd.startsWith("-") && !NAMES_COMMANDS.has(cmd) && args.some((w) => ADMIN.has(basename(w)));
	const script = cmd === "osascript" && args.some((w) => /with administrator privileges/i.test(w));
	return admin || wrapped || script ? ask("runs as administrator") : undefined;
}

/** What to do with a bash command: block it, ask the user, or (undefined) let it run. A block wins. */
export function riskyBash(command: string, cwd: string): Verdict | undefined {
	return commandVerdict(command, { cwd, shown: true, opRun: false, tracing: false, secretVars: new Set(), opVars: new Set(), opFiles: new Set() });
}

function commandVerdict(command: string, ctx: Context): Verdict | undefined {
	const findings: Finding[] = [];
	for (const segment of segments(command)) {
		trackAssignments(segment, ctx);
		const { start, end } = segment;
		for (const verdict of [adminVerdict(segment), segmentVerdict(segment, ctx)]) {
			// A nested command's findings are shown at the command that contains it.
			const found = (verdict?.findings ?? (verdict ? [verdict] : [])).map(({ reason }) => ({ reason, start, end }));
			if (verdict?.action === "block") return { ...verdict, findings: found };
			for (const f of found) if (!findings.some((g) => g.reason === f.reason && g.start === f.start)) findings.push(f);
		}
	}
	if (findings.length === 0) return undefined;
	return { action: "ask", reason: [...new Set(findings.map((f) => f.reason))].join("; it also "), findings };
}

export type CommandLine = { number: number; text: string; risky: boolean };

/** The command line by line, with invisible characters spelled out so they can't disguise it. */
export function commandLines(command: string, findings: Finding[] = []): CommandLine[] {
	let at = 0;
	return command.trimEnd().split("\n").map((line, i) => {
		const start = at;
		const end = (at += line.length + 1) - 1;
		return {
			number: i + 1,
			text: line.replace(/\t/g, "  ").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`),
			risky: findings.some((f) => f.start <= end && f.end > start),
		};
	});
}

/** The risky lines with one line around each. A number stands for that many lines left out. */
export function excerpt(lines: CommandLine[], whole = 8): (CommandLine | number)[] {
	if (lines.length <= whole) return lines;
	const out: (CommandLine | number)[] = [];
	lines.forEach((line, i) => {
		if ([i - 1, i, i + 1].some((j) => lines[j]?.risky)) out.push(line);
		else if (typeof out.at(-1) === "number") out[out.length - 1] = (out.at(-1) as number) + 1;
		else out.push(1);
	});
	return out;
}

// 1Password values have no fixed format, so known-format redaction misses them.
// When a command ran `op`, also mask concealed fields in its JSON and labelled
// secret lines in its human-readable output.
const OP_SECRET_TYPES = new Set(["CONCEALED", "OTP", "SSHKEY", "CREDIT_CARD_NUMBER"]);
const OP_SECRET_LINE =
	/^(\s*(?:password|credential|secret|token|private key|one-time password|otp|pin|api key|key|secret key|notesPlain)\s*:\s+)(?!\[use )(\S.*)$/gim;

function maskOpFields(value: unknown, tally: { count: number }): unknown {
	if (Array.isArray(value)) return value.map((v) => maskOpFields(v, tally));
	if (!value || typeof value !== "object") return value;
	const obj = value as Record<string, unknown>;
	const secret = OP_SECRET_TYPES.has(String(obj.type)) || obj.purpose === "PASSWORD";
	return Object.fromEntries(
		Object.entries(obj).map(([k, v]) => {
			if (secret && k === "value" && typeof v === "string" && v) {
				tally.count++;
				return [k, REDACTED];
			}
			return [k, maskOpFields(v, tally)];
		}),
	);
}

export function redactOpOutput(text: string): { text: string; count: number } {
	const tally = { count: 0 };
	try {
		const masked = maskOpFields(JSON.parse(text), tally);
		if (tally.count > 0) return { text: JSON.stringify(masked, null, 2), count: tally.count };
	} catch {
		// not JSON: fall through to the human-readable form
	}
	const out = text.replace(OP_SECRET_LINE, (_m, label: string) => {
		tally.count++;
		return label + REDACTED;
	});
	return { text: out, count: tally.count };
}

export const usesOp = (command: unknown): boolean =>
	typeof command === "string" && /(?:^|[\s;|&(`])op\s/.test(command);

export type MaskOptions = {
	/** Values recorded by `learn.ts` and the agent's own secret env vars. */
	known?: KnownValues;
	/** The text is `op` output, so its labelled and concealed fields are secrets too. */
	op?: boolean;
};

/** Every mask in one pass: 1Password fields, known token formats, then known values. */
export function maskText(text: string, options: MaskOptions = {}): { text: string; count: number } {
	let count = 0;
	let out = text;
	if (options.op) {
		const o = redactOpOutput(out);
		count += o.count;
		out = o.text;
	}
	const r = redact(out);
	count += r.count;
	out = r.text;
	if (options.known) {
		const k = options.known.mask(out);
		count += k.count;
		out = k.text;
	}
	return { text: out, count };
}

// Provider payloads carry opaque blobs the provider verifies byte for byte: a
// reasoning signature, encrypted reasoning, base64 media. Masking inside one
// breaks the request, and a token-shaped match there is chance, not a leak (the
// first audit's four "GitHub tokens" were exactly this). `encrypted` and
// `providerMetadata` are OpenCode's names for the same blobs.
const OPAQUE_KEYS = new Set(["signature", "thinkingSignature", "thoughtSignature", "thought_signature", "encrypted_content", "encryptedContent", "encrypted", "providerMetadata"]);
const isMedia = (obj: Record<string, unknown>): boolean =>
	"media_type" in obj || "mimeType" in obj || "mime_type" in obj || obj.type === "base64";
// Only JSON-shaped objects are rebuilt. A class instance or a Uint8Array (OpenCode's
// media assets and image bytes) would lose its prototype and come back corrupt.
const isPlain = (v: object): boolean => {
	const proto = Object.getPrototypeOf(v);
	return proto === Object.prototype || proto === null;
};

/** maskText over every string in a JSON-like value. Returns the same object when nothing matched. */
export function maskDeep<T>(value: T, options: MaskOptions = {}): { value: T; count: number } {
	let count = 0;
	const walk = (v: unknown): unknown => {
		if (typeof v === "string") {
			const m = maskText(v, options);
			count += m.count;
			return m.count > 0 ? m.text : v;
		}
		if (Array.isArray(v)) return v.map(walk);
		if (v && typeof v === "object" && isPlain(v)) {
			const obj = v as Record<string, unknown>;
			const media = isMedia(obj);
			return Object.fromEntries(
				Object.entries(obj).map(([k, x]) => [k, OPAQUE_KEYS.has(k) || (media && k === "data") ? x : walk(x)]),
			);
		}
		return v;
	};
	const masked = walk(value);
	return { value: count > 0 ? (masked as T) : value, count };
}

/**
 * Masks a stream line by line, for output shown as it arrives. A secret split
 * across two chunks is still whole within its line; only a partial last line is
 * held back. A private key spans lines, so everything from its BEGIN line to its
 * END line is held and masked as one block.
 */
export function createLineMasker(options: MaskOptions = {}) {
	let pending = "";
	let inKey = false;
	let count = 0;
	const BEGIN = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
	const END = /-----END [A-Z ]*PRIVATE KEY-----/;

	const take = (final: boolean): string => {
		let out = "";
		for (;;) {
			if (inKey) {
				const end = END.exec(pending);
				if (!end) {
					if (!final) return out;
					count++;
					pending = "";
					return out + REDACTED;
				}
				const block = pending.slice(0, end.index + end[0].length);
				pending = pending.slice(block.length);
				const m = maskText(block, options);
				count += m.count;
				out += m.text;
				inKey = false;
				continue;
			}
			const begin = BEGIN.exec(pending);
			// \r too: a progress bar redraws its line without ever ending it.
			const newline = Math.max(pending.lastIndexOf("\n"), pending.lastIndexOf("\r"));
			if (begin && (newline < 0 || begin.index <= newline || final)) {
				const before = pending.slice(0, begin.index);
				const m = maskText(before, options);
				count += m.count;
				out += m.text;
				pending = pending.slice(begin.index);
				inKey = true;
				continue;
			}
			const cut = final ? pending.length : newline + 1;
			const m = maskText(pending.slice(0, cut), options);
			count += m.count;
			pending = pending.slice(cut);
			return out + m.text;
		}
	};

	return {
		/** Feed a chunk; returns what can be shown now. */
		push: (chunk: string): string => {
			pending += chunk;
			return take(false);
		},
		/** Call at the end; returns whatever was held back. */
		flush: (): string => take(true),
		get count() {
			return count;
		},
	};
}

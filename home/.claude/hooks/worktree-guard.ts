// PreToolUse (Bash): refuse what secret-guard blocks outright: `git worktree add` (agents use
// `git wt add`) and calling `op` directly (agents use bloodpact). What it only asks about is
// not wired into Claude Code. settings.json calls this only for commands that could match.
// Exit 2 blocks the call and shows stderr to the model.
import { riskyBash } from "../../.config/secret-guard/guard.ts";

const { tool_input, cwd } = await Bun.stdin.json();
const verdict = riskyBash(String(tool_input?.command ?? ""), cwd ?? process.cwd());
if (verdict?.action === "block") {
	console.error(`BLOCKED: this ${verdict.reason}.`);
	process.exit(2);
}

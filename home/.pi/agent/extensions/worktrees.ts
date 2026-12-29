// /worktrees: list, create, review, open and remove worktrees of a `.bare` repository.
// Adapted from dmmulroy/.dotfiles (pi-worktrees). The git work is `git wt`
// (home/.local/bin/git-wt), so Pi, the shell and the worktrees skill share one implementation.
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { realpathSync } from "node:fs";
import { basename, sep } from "node:path";

export type Worktree = {
  readonly path: string;
  readonly head: string;
  readonly branch?: string;
  readonly bare: boolean;
  readonly locked: boolean;
  readonly prunable: boolean;
};

/** Parse `git worktree list --porcelain`: one blank-line-separated record per worktree. */
export function parseWorktrees(text: string): Worktree[] {
  return text
    .split("\n\n")
    .filter((record) => record.trim())
    .map((record) => {
      const lines = record.split("\n");
      const value = (key: string) => lines.find((l) => l.startsWith(`${key} `))?.slice(key.length + 1);
      const has = (key: string) => lines.some((l) => l === key || l.startsWith(`${key} `));
      const branch = value("branch")?.replace(/^refs\/heads\//, "");
      return {
        path: value("worktree") ?? "",
        head: value("HEAD") ?? "",
        ...(branch === undefined ? {} : { branch }),
        bare: has("bare"),
        locked: has("locked"),
        prunable: has("prunable"),
      };
    });
}

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

export default function worktrees(pi: ExtensionAPI): void {
  const run = async (command: string, args: string[], cwd: string) => {
    const r = await pi.exec(command, args, { cwd });
    return { ok: r.code === 0, out: r.stdout.trim(), err: (r.stderr || r.stdout).trim() || `exit ${r.code}` };
  };

  // Outside Rex there is no tab to open, so say where the worktree is instead.
  async function open(ctx: ExtensionCommandContext, path: string): Promise<void> {
    if (!process.env.REX_BLOCK) {
      ctx.ui.notify(`Worktree at ${path} (not in Rex, so no tab was opened)`, "info");
      return;
    }
    const r = await run("rex", ["window", "new", basename(path), "-c", path, "--", "pi"], ctx.cwd);
    ctx.ui.notify(r.ok ? `Opened ${basename(path)} in a new Rex tab` : `rex: ${r.err}`, r.ok ? "info" : "error");
  }

  async function addThenOpen(ctx: ExtensionCommandContext, args: string[]): Promise<void> {
    ctx.ui.setStatus("worktrees", "worktrees: fetching…");
    const r = await run("git", ["wt", ...args], ctx.cwd);
    ctx.ui.setStatus("worktrees", undefined);
    if (!r.ok) return ctx.ui.notify(r.err, "error");
    await open(ctx, r.out.split("\n").at(-1) ?? "");
  }

  pi.registerCommand("worktrees", {
    description: "List, create, review, open and remove worktrees (git wt)",
    handler: async (_args, ctx) => {
      if (!ctx.hasUI) return;
      const rootResult = await run("git", ["wt", "root"], ctx.cwd);
      if (!rootResult.ok) return ctx.ui.notify(rootResult.err, "error");
      const root = rootResult.out;
      const here = real(ctx.cwd);

      while (true) {
        const list = await run("git", ["-C", root, "worktree", "list", "--porcelain"], root);
        if (!list.ok) return ctx.ui.notify(list.err, "error");
        const trees = parseWorktrees(list.out).filter((w) => !w.bare);
        const changes = await Promise.all(
          trees.map(async (w) => {
            const s = await run("git", ["-C", w.path, "status", "--porcelain"], root);
            return s.ok ? s.out.split("\n").filter(Boolean).length : undefined;
          }),
        );
        const isCurrent = (w: Worktree) => here === real(w.path) || here.startsWith(real(w.path) + sep);

        const NEW = "+ New worktree…";
        const REVIEW = "+ Review a remote branch (detached)…";
        const FETCH = "↻ Fetch origin";
        const rows = trees.map((w, i) => {
          const n = changes[i];
          const state = n === undefined ? "status unavailable" : n === 0 ? "clean" : `${n} changed`;
          const flags = [isCurrent(w) && "current", w.locked && "locked", w.prunable && "prunable"].filter(Boolean);
          return `${basename(w.path)}  ${w.branch ?? `detached ${w.head.slice(0, 8)}`}  ${state}${flags.length ? `  (${flags.join(", ")})` : ""}`;
        });
        const choice = await ctx.ui.select(`Worktrees in ${basename(root)}`, [NEW, REVIEW, FETCH, ...rows]);
        if (choice === undefined) return;

        if (choice === FETCH) {
          ctx.ui.setStatus("worktrees", "worktrees: fetching…");
          const r = await run("git", ["-C", root, "fetch", "--prune", "origin"], root);
          ctx.ui.setStatus("worktrees", undefined);
          ctx.ui.notify(r.ok ? "Fetched origin" : r.err, r.ok ? "info" : "error");
          continue;
        }
        if (choice === NEW) {
          const branch = (await ctx.ui.input("Branch", "topic/name"))?.trim();
          if (!branch) continue;
          const base = await ctx.ui.input("Base (blank = origin's default branch)", "");
          if (base === undefined) continue;
          return addThenOpen(ctx, ["add", branch, ...(base.trim() ? [base.trim()] : [])]);
        }
        if (choice === REVIEW) {
          const branch = (await ctx.ui.input("Remote branch to review", "someone/feature"))?.trim();
          if (!branch) continue;
          return addThenOpen(ctx, ["review", branch]);
        }

        const w = trees[rows.indexOf(choice)];
        if (!w) continue;
        const dir = basename(w.path);
        const actions = ["Open in a new Rex tab", "Remove", ...(w.branch ? ["Remove and delete branch if merged"] : []), "Back"];
        const action = await ctx.ui.select(dir, actions);
        if (action === "Open in a new Rex tab") return open(ctx, w.path);
        if (action !== "Remove" && action !== "Remove and delete branch if merged") continue;

        // git removes the worktree you are standing in without complaint, so refuse here.
        if (isCurrent(w)) {
          ctx.ui.notify(`This session runs in ${dir}; remove it from another worktree`, "warning");
          continue;
        }
        const withBranch = action !== "Remove";
        if (!(await ctx.ui.confirm(`Remove ${dir}?`, withBranch ? `${w.path}\nand branch ${w.branch} if merged` : w.path))) continue;
        // git wt remove refuses a worktree with changes or untracked files; we never force.
        const r = await run("git", ["wt", "remove", w.path, ...(withBranch ? ["--branch"] : [])], root);
        ctx.ui.notify(r.ok ? `Removed ${dir}${r.err.includes("kept branch") ? ` (${r.err})` : ""}` : r.err, r.ok ? "info" : "error");
      }
    },
  });
}

// /worktrees: list, create, review, open and remove worktrees of a `.bare` repository.
// Adapted from dmmulroy/.dotfiles (pi-worktrees). The git work is `git wt`
// (home/.local/bin/git-wt), so Pi, the shell and the worktrees skill share one implementation.
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { Effect } from "effect";
import { realpathSync } from "node:fs";
import { basename, sep } from "node:path";
import { runCommand, type CommandFailed } from "../lib/command.ts";

export type Worktree = {
  readonly path: string;
  readonly head: string;
  readonly branch: string | undefined;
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
        branch,
        bare: has("bare"),
        locked: has("locked"),
        prunable: has("prunable"),
      };
    });
}

/** A worktree as the menu shows it. */
type Row = { readonly worktree: Worktree; readonly current: boolean; readonly label: string };

const NEW = "+ New worktree…";
const REVIEW = "+ Review a remote branch (detached)…";
const FETCH = "↻ Fetch origin";
const OPEN = "Open in a new Rex tab";
const REMOVE = "Remove";
const REMOVE_WITH_BRANCH = "Remove and delete branch if merged";

/** The path with symlinks resolved, or as given when it no longer exists. */
const realPath = (path: string): Effect.Effect<string> =>
  Effect.try({ try: () => realpathSync(path), catch: () => path }).pipe(Effect.catch(Effect.succeed));

const listRows = Effect.fn("listRows")(function* (pi: ExtensionAPI, root: string, here: string) {
  const list = yield* runCommand(pi, "git", ["-C", root, "worktree", "list", "--porcelain"], { cwd: root });
  return yield* Effect.forEach(
    parseWorktrees(list.stdout).filter((w) => !w.bare),
    Effect.fnUntraced(function* (worktree) {
      const state = yield* runCommand(pi, "git", ["-C", worktree.path, "status", "--porcelain"], { cwd: root }).pipe(
        Effect.match({
          onSuccess: ({ stdout }) => {
            const changed = stdout.split("\n").filter(Boolean).length;
            return changed === 0 ? "clean" : `${changed} changed`;
          },
          onFailure: () => "status unavailable",
        }),
      );
      const path = yield* realPath(worktree.path);
      const current = here === path || here.startsWith(path + sep);
      const flags = [current && "current", worktree.locked && "locked", worktree.prunable && "prunable"].filter(Boolean);
      const label = `${basename(worktree.path)}  ${worktree.branch ?? `detached ${worktree.head.slice(0, 8)}`}  ${state}${flags.length ? `  (${flags.join(", ")})` : ""}`;
      return { worktree, current, label } satisfies Row;
    }),
    { concurrency: "unbounded" },
  );
});

/** The menu, over one session. Dialogs resolve to undefined when the user cancels them. */
const worktreeMenu = Effect.fn("worktreeMenu")(function* (pi: ExtensionAPI, ctx: ExtensionCommandContext) {
  const notify = (message: string, type: "info" | "warning" | "error") => Effect.sync(() => ctx.ui.notify(message, type));
  const select = (title: string, options: string[]) => Effect.promise((signal) => ctx.ui.select(title, options, { signal }));
  const input = (title: string, placeholder: string) => Effect.promise((signal) => ctx.ui.input(title, placeholder, { signal }));
  const confirm = (title: string, message: string) => Effect.promise((signal) => ctx.ui.confirm(title, message, { signal }));

  const showingFetch = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, E> =>
    Effect.sync(() => ctx.ui.setStatus("worktrees", "worktrees: fetching…")).pipe(
      Effect.andThen(effect),
      Effect.ensuring(Effect.sync(() => ctx.ui.setStatus("worktrees", undefined))),
    );

  // Outside Rex there is no tab to open, so say where the worktree is instead.
  const open = (path: string): Effect.Effect<void> =>
    process.env.REX_BLOCK
      ? runCommand(pi, "rex", ["window", "new", basename(path), "-c", path, "--", "pi"], { cwd: ctx.cwd }).pipe(
          Effect.matchEffect({
            onSuccess: () => notify(`Opened ${basename(path)} in a new Rex tab`, "info"),
            onFailure: (error) => notify(`rex: ${error.message}`, "error"),
          }),
        )
      : notify(`Worktree at ${path} (not in Rex, so no tab was opened)`, "info");

  const addThenOpen = (args: ReadonlyArray<string>): Effect.Effect<void, CommandFailed> =>
    showingFetch(runCommand(pi, "git", ["wt", ...args], { cwd: ctx.cwd })).pipe(
      Effect.flatMap(({ stdout }) => open(stdout.split("\n").at(-1) ?? "")),
    );

  const fetch = (root: string): Effect.Effect<void> =>
    showingFetch(runCommand(pi, "git", ["-C", root, "fetch", "--prune", "origin"], { cwd: root })).pipe(
      Effect.matchEffect({
        onSuccess: () => notify("Fetched origin", "info"),
        onFailure: (error) => notify(error.message, "error"),
      }),
    );

  const remove = Effect.fn("removeWorktree")(function* (root: string, { worktree, current }: Row, withBranch: boolean) {
    const dir = basename(worktree.path);
    // git removes the worktree you are standing in without complaint, so refuse here.
    if (current) return yield* notify(`This session runs in ${dir}; remove it from another worktree`, "warning");
    const what = withBranch ? `${worktree.path}\nand branch ${worktree.branch} if merged` : worktree.path;
    if (!(yield* confirm(`Remove ${dir}?`, what))) return;
    // git wt remove refuses a worktree with changes or untracked files; we never force.
    yield* runCommand(pi, "git", ["wt", "remove", worktree.path, ...(withBranch ? ["--branch"] : [])], { cwd: root }).pipe(
      Effect.matchEffect({
        onSuccess: ({ stdout, stderr }) => {
          const said = stderr || stdout;
          return notify(`Removed ${dir}${said.includes("kept branch") ? ` (${said})` : ""}`, "info");
        },
        onFailure: (error) => notify(error.message, "error"),
      }),
    );
  });

  const { stdout: root } = yield* runCommand(pi, "git", ["wt", "root"], { cwd: ctx.cwd });
  const here = yield* realPath(ctx.cwd);

  while (true) {
    const rows = yield* listRows(pi, root, here);
    const choice = yield* select(`Worktrees in ${basename(root)}`, [NEW, REVIEW, FETCH, ...rows.map((row) => row.label)]);
    if (choice === undefined) return;

    if (choice === FETCH) {
      yield* fetch(root);
      continue;
    }
    if (choice === NEW) {
      const branch = (yield* input("Branch", "topic/name"))?.trim();
      if (!branch) continue;
      const base = (yield* input("Base (blank = origin's default branch)", ""))?.trim();
      if (base === undefined) continue;
      return yield* addThenOpen(["add", branch, ...(base ? [base] : [])]);
    }
    if (choice === REVIEW) {
      const branch = (yield* input("Remote branch to review", "someone/feature"))?.trim();
      if (!branch) continue;
      return yield* addThenOpen(["review", branch]);
    }

    const row = rows.find(({ label }) => label === choice);
    if (!row) continue;
    const { path, branch } = row.worktree;
    const action = yield* select(basename(path), [OPEN, REMOVE, ...(branch ? [REMOVE_WITH_BRANCH] : []), "Back"]);
    if (action === OPEN) return yield* open(path);
    if (action === REMOVE || action === REMOVE_WITH_BRANCH) yield* remove(root, row, action === REMOVE_WITH_BRANCH);
  }
}, (menu, _pi, ctx) => menu.pipe(Effect.catchTag("CommandFailed", (error) => Effect.sync(() => ctx.ui.notify(error.message, "error")))));

/** Register `/worktrees`. */
export default function worktrees(pi: ExtensionAPI): void {
  pi.registerCommand("worktrees", {
    description: "List, create, review, open and remove worktrees (git wt)",
    handler: async (_args, ctx) => {
      if (ctx.hasUI) await Effect.runPromise(worktreeMenu(pi, ctx));
    },
  });
}

// An idempotent marker-delimited block inside a file someone else owns.
//
// Generalised out of commands/ssh.ts, which needed it for ~/.ssh/config. The
// second use is Omarchy's ghostty/foot configs: `omarchy refresh config` rewrites
// those from the package default, and they carry a load-bearing theme include we
// must not replace. So we don't own the file — we append one include line to it
// and re-apply after a refresh.
import { TaggedError } from "better-result"
import { printError } from "./ui.ts"

export type Markers = { begin: string; end: string }

/** Markers we cannot pair up. Stripping such a file would delete lines the user wrote. */
export class ManagedBlockError extends TaggedError("ManagedBlockError")<{ message: string }>() {}

export const markersFor = (name: string): Markers => ({
  begin: `# >>> dotfiles managed ${name} >>>`,
  end: `# <<< dotfiles managed ${name} <<<`,
})

/**
 * Pure, so idempotency is testable without touching a real config.
 * Throws ManagedBlockError on an unterminated block, and on any other known marker
 * inside an open block: a nested begin, or another pair's end.
 */
export function stripManagedBlock(config: string, markers: readonly Markers[]): string {
  const out: string[] = []
  let open: { end: string; line: number } | null = null

  for (const [index, line] of config.split("\n").entries()) {
    if (open !== null) {
      if (line === open.end) open = null
      else if (markers.some((m) => m.begin === line || m.end === line)) {
        throw new ManagedBlockError({
          message: `line ${index + 1}: "${line}" is inside the block opened on line ${open.line}`,
        })
      }
      continue
    }
    const opened = markers.find((m) => m.begin === line)
    if (opened) {
      open = { end: opened.end, line: index + 1 }
      continue
    }
    out.push(line)
  }
  if (open !== null) {
    throw new ManagedBlockError({ message: `line ${open.line}: block is never closed by "${open.end}"` })
  }
  return out.join("\n")
}

/** `apply()`'s result, or null after reporting why `path` was refused. Call it before writing. */
export function applyOrReport(path: string, apply: () => string): string | null {
  try {
    return apply()
  } catch (error) {
    if (!(error instanceof ManagedBlockError)) throw error
    printError(`${path}: ${error.message}. Not written. Fix the markers by hand, then re-run.`)
    return null
  }
}

/** Strip then append — the whole update, as one pure function. */
export function applyManagedBlock(
  config: string,
  body: readonly string[],
  markers: Markers,
  legacy: readonly Markers[] = [],
): string {
  const stripped = stripManagedBlock(config, [markers, ...legacy])
  const trimmed = stripped.replace(/\n+$/, "")
  const prefix = trimmed === "" ? "" : trimmed + "\n"
  const block = [markers.begin, ...body, markers.end].join("\n")
  return `${prefix}${block}\n`
}

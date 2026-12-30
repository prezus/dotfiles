// Is every installed Homebrew tap still fetchable?
//
// `brew update` fetches each tap over the URL it was cloned with. When a tap's
// GitHub repo is deleted or made private, GitHub answers "authenticate" rather
// than "not found", so git falls through to Homebrew's osxkeychain credential
// helper — a macOS password dialog — and then to a terminal prompt Homebrew has
// disabled. What the user sees is a Keychain popup, `fatal: failed to get: -128`
// (errSecUserCanceled) and "tap does not exist". This asks each remote first,
// with every credential path switched off, so a dead tap is named instead.
import { probe } from "./exec.ts"
import { readBundle } from "./brew.ts"
import { Result, Schema } from "effect"
import { classifyLsRemote, lsRemote, type RemoteState } from "./gitremote.ts"

export type TapReport = {
  name: string
  remote: string
  state: RemoteState
  /** git's last stderr line when not ok. */
  detail?: string
  /** Cloned on this machine (vs only declared in the bundle). */
  installed: boolean
  /** packages/bundle lines that reference this tap, for the remedy. */
  bundleLines: string[]
}

const TapInfo = Schema.Struct({
  name: Schema.String,
  remote: Schema.optional(Schema.NullOr(Schema.String)),
  official: Schema.Boolean,
})
type TapInfo = typeof TapInfo.Type
const decodeTaps = Schema.decodeResult(Schema.fromJsonString(Schema.Array(TapInfo)))

/** Where `brew tap user/repo` clones from: an explicit URL, else GitHub's homebrew- convention. */
export function tapRemote(name: string, options?: string): string {
  const explicit = options ? /^\s*"([^"]+)"/.exec(options)?.[1] : undefined
  if (explicit) return explicit
  const [user, repo] = name.split("/")
  return `https://github.com/${user}/homebrew-${repo}`
}

/**
 * Every third-party tap that is installed OR declared in packages/bundle, probed
 * concurrently. Declared matters too: untapping a dead tap is undone by the next
 * `brew bundle`, which tries to clone it again.
 */
export async function checkTaps(): Promise<TapReport[]> {
  const [info, bundle] = await Promise.all([
    probe(["brew", "tap-info", "--json", "--installed"]),
    readBundle(),
  ])
  const reported = info.ok ? Result.getOrElse(decodeTaps(info.stdout), (): readonly TapInfo[] => []) : []
  const installed = reported.filter((t) => !t.official && t.remote)
  const byName = new Map(installed.map((t) => [t.name, t]))
  for (const e of bundle) {
    if (e.kind !== "tap" || byName.has(e.name) || e.name.startsWith("homebrew/")) continue
    byName.set(e.name, { name: e.name, remote: tapRemote(e.name, e.options), official: false })
  }
  const taps = [...byName.values()]
  return Promise.all(
    taps.map(async (tap): Promise<TapReport> => {
      const remote = tap.remote ?? ""
      const result = await lsRemote([remote, "HEAD"])
      const state = classifyLsRemote(result)
      const lines = result.stderr.trim().split("\n")
      return {
        name: tap.name,
        remote,
        installed: installed.some((t) => t.name === tap.name),
        state,
        detail: state === "ok" ? undefined : lines[lines.length - 1],
        bundleLines: bundle
          .filter((e) => e.name === tap.name || e.name.startsWith(`${tap.name}/`))
          .map((e) => e.line),
      }
    }),
  )
}

/** The remedy, one line each, shared by `update` and doctor. */
export function remedyFor(tap: TapReport): string[] {
  const out: string[] = []
  if (tap.installed) out.push(`brew untap ${tap.name}   # add --force if a package from it is still installed`)
  if (tap.bundleLines.length > 0)
    out.push(`remove from packages/bundle: ${tap.bundleLines.join(" | ")}`)
  return out
}

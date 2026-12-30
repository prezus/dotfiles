import { Plugin } from "@opencode/plugin/tui";
import { Effect, Schema } from "effect"; // OpenCode's own copy, at runtime
import { execFile } from "node:child_process";

const OPEN_TIMEOUT_MS = 10_000;

class UnsupportedPlatform extends Schema.TaggedError<UnsupportedPlatform>()("UnsupportedPlatform", {
  platform: Schema.String,
}) {
  override get message(): string {
    return `/zed does not support ${this.platform}`;
  }
}

class ZedLaunchFailed extends Schema.TaggedError<ZedLaunchFailed>()("ZedLaunchFailed", { reason: Schema.String }) {
  override get message(): string {
    return `Could not open Zed: ${this.reason}`;
  }
}

const launch = (command: string, args: ReadonlyArray<string>): Effect.Effect<void, ZedLaunchFailed> =>
  Effect.callback((resume, signal) => {
    execFile(command, args, { timeout: OPEN_TIMEOUT_MS, signal }, (error) =>
      resume(error ? Effect.fail(new ZedLaunchFailed({ reason: error.message })) : Effect.void),
    );
  });

const openInZed = (directory: string): Effect.Effect<void, UnsupportedPlatform | ZedLaunchFailed> => {
  switch (process.platform) {
    case "darwin":
      return launch("open", ["-a", "Zed", directory]);
    case "linux":
      return launch("zeditor", [directory]);
    default:
      return Effect.fail(new UnsupportedPlatform({ platform: process.platform }));
  }
};

/** Open the current project in Zed without sending a prompt to the model. */
export default Plugin.define({
  id: "dotfiles.zed",
  setup(context) {
    // Global, not the default base mode: slash completion and the palette push their
    // own input modes, and a base-mode command is not listed in either.
    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "dotfiles.zed",
          title: "Open project in Zed",
          group: "Plugin",
          palette: true,
          slash: { name: "zed" },
          run() {
            const directory = (context.location ?? context.data.location.default()).directory;
            openInZed(directory).pipe(
              Effect.match({
                onSuccess: () => context.ui.toast.show({ variant: "success", message: `Opened ${context.ui.format.path(directory)} in Zed` }),
                onFailure: (error) => context.ui.toast.show({ variant: "error", message: error.message }),
              }),
              Effect.runFork,
            );
          },
        },
      ],
    }));
  },
});

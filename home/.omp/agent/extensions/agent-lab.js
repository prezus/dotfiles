import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { VERSION } from '@oh-my-pi/pi-coding-agent';

// The private checkout is optional on machines using the public dotfiles.
export default async function agentLab(pi) {
  const root = join(homedir(), 'Projects', 'agent-lab');
  const collector = join(root, 'collectors', 'observe.mjs');
  if (!existsSync(collector)) return;
  const { default: observe } = await import(pathToFileURL(collector).href);
  observe(pi, VERSION);
  pi.registerCommand('agent-lab', {
    description: 'Show the local seven-day Agent Lab report without calling a model',
    async handler(_args, ctx) {
      const result = await pi.exec('python3', [join(root, 'lab.py'), 'report', '--quota']);
      if (result.code !== 0) return ctx.ui.notify('Agent Lab report failed; run lab.py report', 'error');
      await ctx.ui.editor('Agent Lab · local report (changes not saved)', result.stdout);
    },
  });
}

// `enabledModels` only hides models: `omp --model stencil/…` still runs one that isn't listed.
// This refuses those requests. The list itself stays in ~/.omp/agent/config.yml.
import { lookup } from '@oh-my-pi/pi-coding-agent/config/registry';

const PREFIX = 'stencil/';

// Undefined when the request may go ahead, otherwise why not.
function refusal(pi, selector) {
  try {
    const enabled = lookup('enabledModels').get(pi.pi.settings);
    // No list on this machine: nothing is restricted.
    if (enabled.length === 0) return undefined;
    if (enabled.some((pattern) => pattern.startsWith(PREFIX) && new Bun.Glob(pattern).match(selector))) return undefined;
    return 'not in enabledModels (~/.omp/agent/config.yml)';
  } catch (error) {
    // omp sends the request when a hook throws, so an unreadable list has to refuse here.
    return `could not read enabledModels (${error})`;
  }
}

export default function stencilAllowlist(pi) {
  pi.on('before_provider_request', (_event, ctx) => {
    const model = ctx.model;
    // Like enabledModels, chat models only: Jev and the image models have another kind.
    if (model?.provider !== 'stencil' || (model.kind ?? 'chat') !== 'chat') return undefined;
    const selector = PREFIX + model.id;
    const reason = refusal(pi, selector);
    if (reason === undefined) return undefined;

    const message = `Blocked ${selector}: ${reason}`;
    if (ctx.hasUI) ctx.ui.notify(message, 'error');
    else process.stderr.write(`${message}\n`);
    // The empty payload keeps the conversation out of the request should the abort come too late.
    ctx.abort();
    return {};
  });
}

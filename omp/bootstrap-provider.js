// Loaded only by Dialogue's headless `omp --mode rpc` children (sign-in and
// catalog questions). omp refuses to start when no model is usable, which is
// exactly the state before the first sign-in; this placeholder provider
// makes one "usable" model exist without touching the user's models.yml.
// It points at a closed port and is never selected for real work.
export default function (pi) {
  // Report only non-sensitive discovery state, never credentials or upstream
  // errors. Some runtimes supply models without reporting their freshness.
  pi.on('session_start', async (_event, ctx) => {
    const registry = ctx.modelRegistry;
    if (!registry?.getProviderDiscoveryState || !ctx.ui?.setStatus) return;
    await registry.awaitBackgroundRefresh();
    const providers = new Set(registry.getAvailable().map(model => model.provider));
    const states = {};
    for (const provider of providers) {
      const state = registry.getProviderDiscoveryState(provider);
      if (state) states[provider] = state.error ? 'failed' : state.stale ? 'stale' : state.status === 'ok' ? 'online' : 'cached';
    }
    ctx.ui.setStatus('dialogue-model-catalogue', JSON.stringify(states));
  });
  pi.registerProvider('dialogue-bootstrap', {
    baseUrl: 'http://127.0.0.1:9/v1',
    apiKey: 'none',
    api: 'openai-completions',
    models: [{ id: 'bootstrap', name: 'Dialogue bootstrap', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8000, maxTokens: 1000 }]
  });
}

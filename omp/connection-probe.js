// Keep profile-level provider extensions available during a readiness check.
// OMP 19's --no-tools also disables those providers. The check runs in an
// empty directory and needs no agent tools, including session-managed tools.
export default function (pi) {
  pi.on('before_agent_start', async () => { await pi.setActiveTools([]); });
  // Some adapters still add session-managed tools after setActiveTools().
  pi.on('before_provider_request', ({payload}) => {
    if (!payload || !Array.isArray(payload.tools)) return;
    const {tool_choice, toolChoice, ...request} = payload;
    return {...request, tools:[]};
  });
  pi.on('tool_call', () => ({ block: true, reason: 'Connection checks only request a text reply.' }));
}

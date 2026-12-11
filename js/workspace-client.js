// The native relay exists only in Dialogue's entry document and signed-in Settings.
window.dialogueWorkspaceAction = (action, fields = {}) => new Promise((resolve, reject) => {
  const call = document.createElement('span');
  call.hidden = true;
  call.textContent = JSON.stringify({action, ...fields});
  document.body.append(call);
  call.addEventListener('dialogue-workspace-result', () => {
    const result = JSON.parse(call.textContent);
    call.remove();
    if (result.error) reject(Error(result.error));
    else resolve(result.value);
  }, {once:true});
  call.dispatchEvent(new Event('dialogue-workspace-request', {bubbles:true}));
  if (!call.hasAttribute('data-received')) {
    call.remove();
    reject(Error('Reopen Workspace settings in the Dialogue pilot.'));
  }
});

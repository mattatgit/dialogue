// Installed in a private WebKit content world, for one exact main document.
document.addEventListener('dialogue-workspace-request', async event => {
  const call = event.target;
  if (!(call instanceof HTMLSpanElement) || call.hasAttribute('data-received')) return;
  call.setAttribute('data-received', '');
  let result;
  try {
    const value = await window.webkit.messageHandlers.workspacePilot.postMessage(JSON.parse(call.textContent));
    result = {value};
  } catch (error) {
    result = {error:error.message};
  }
  call.textContent = JSON.stringify(result);
  call.dispatchEvent(new Event('dialogue-workspace-result'));
});

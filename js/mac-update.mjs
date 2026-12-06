const icons = { idle:'bdc22', current:'bdc22', available:'6008d', downloading:'b6daf', installing:'b6daf', complete:'ce87f', checking:'46464', failure:'bdc22' };
export function updateRow(make) {
  const icon = make('img',{alt:'',width:16,height:16});
  const title = make('span',{role:'status'});
  const action = make('button',{type:'button',onclick:()=>{ location.href='dialogue-app://update'; }});
  const row = make('div',{className:'settings-row-card mac-update-row'},icon,title,action);
  function render() {
    const state = window.dialogueUpdate || {phase:'idle',text:'Dialogue V'+window.dialogueAppVersion+' is installed'};
    icon.src = '/assets/mac-update/'+(icons[state.phase] || icons.idle)+'.svg';
    title.textContent = state.text;
    row.dataset.phase = state.phase;
    action.textContent = ['available','downloading','installing'].includes(state.phase) ? 'Update' : 'Check for updates';
    action.disabled = ['checking','downloading','installing'].includes(state.phase);
  }
  window.addEventListener('dialogue:update',render);
  render();
  return row;
}

// Common conversational openings get the existing read-only worker. For other
// phrasing the agent can discuss or edit, following the designer’s request.
function designIntent(feedback, intent) {
  if (intent !== undefined && intent !== 'auto') return intent;
  const text = feedback.trim();
  if (/\b(?:discussion only|without (?:making (?:any )?(?:changes|edits)|(?:changing|editing) (?:anything|files|the prototype))|(?:do not|don't|don’t) (?:change|edit|modify) (?:anything|any files|the prototype)\b)/i.test(text)) return 'discuss';
  // A second explicit action can follow a question in the same message.
  if (/(?:[?!.;]\s*|,?\s+then\s+|\band\s+please\s+)(?:(?:please|also)\s+)*(?:implement|create|build|change|update|apply|replace|remove|add|make|fix)\b/i.test(text)) return 'auto';
  return /^(?:(?:please\s+)?(?:explain|discuss|suggest|compare|analyse|analyze|critique|describe|review)\b|(?:what|why|which|when|where|should we|how (?:would|could|does|do|is|should|might)|(?:could|can|would) you (?:explain|suggest|compare|recommend|describe))\b)/i.test(text) ? 'discuss' : 'auto';
}
function genericReply(text) {
  return !text || /^(?:done|updated(?: the prototype)?|implemented(?: the changes)?|changes (?:saved|applied)|the agent finished without a (?:shareable )?summary)[.!]?$/i.test(text.trim());
}
function claimsChange(text) {
  return /^(?:(?:I(?:['’]ve)?|we(?:['’]ve)?)\s+)?(?:changed|updated|created|implemented|added|removed|replaced|built)\b|\bnow (?:reads|shows|displays|uses|opens|responds)\b/i.test(text || '');
}
module.exports = {designIntent, claimsChange, genericReply};

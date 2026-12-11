const plain=value=>String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ').trim();

export function participantLabel(person,actorName='') {
  return [person?.name,actorName,person?.deliveryIdentifier?.value].find(value=>typeof value==='string'&&value.trim())?.trim()||'';
}

export function messageText(value,hasAttachment=false) {
  return typeof value==='string'&&value.trim()?value.trim():hasAttachment?'Mensagem com anexo':'Mensagem sem texto';
}

// The workflow reminder may use the channel's telephone identity instead of a bot actor.
// Require that identity and the complete operational wording; human replies remain boundaries.
export function isAutomatedOutgoing(message) {
  if(message.kind!=='out')return false;
  if(message.automated===true || /^[LB]-[A-Za-z0-9_-]+$/.test(message.actorId||''))return true;
  const author=plain(message.author);
  if(author==='assistente solve cross')return true;
  const phone=/^\+?[\d\s().-]{10,24}$/.test(String(message.author||'').trim());
  const text=plain(message.text);
  return phone && /nao esquecemos (?:o )?seu caso/.test(text) &&
    /sua consultora ja vai te atender por aqui/.test(text) && /obrigad[oa] pel[ao] paciencia/.test(text);
}

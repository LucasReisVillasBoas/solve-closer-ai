const api = 'https://api.hubapi.com/conversations/v3/conversations/';

export class ConnectionError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function collect(resource, token, fetchImpl) {
  const url = new URL(resource, api);
  const records = [];
  const cursors = new Set();
  for (;;) {
    const response = await fetchImpl(url, {
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
      signal: AbortSignal.timeout(15000), redirect: 'error',
    });
    if (!response.ok) {
      const status = response.status;
      if (status === 401 || status === 403) throw new ConnectionError(status, 'access', 'Confira a credencial da Solve e o escopo conversations.read no HubSpot.');
      if (status === 429) throw new ConnectionError(status, 'rate_limit', 'Limite de consultas atingido. Tente novamente em instantes.');
      throw new ConnectionError(502, 'upstream', 'Não foi possível verificar a conexão com o HubSpot.');
    }
    const page = await response.json();
    if (!Array.isArray(page.results)) throw new Error('Resposta de descoberta inválida.');
    records.push(...page.results);
    if (!page.paging?.next) return records;
    const cursor = String(page.paging.next.after ?? '');
    if (!cursor || cursors.has(cursor)) throw new Error('Cursor de descoberta inválido.');
    cursors.add(cursor);
    url.searchParams.set('after', cursor);
  }
}

export async function discoverHubSpot(token, fetchImpl) {
  const [boxes, channels, accounts] = await Promise.all(
    ['inboxes', 'channels', 'channel-accounts'].map(resource => collect(resource, token, fetchImpl)),
  );
  const names = new Map(boxes.filter(box => !box.archived).map(box => [String(box.id), box.name]));
  const whatsapp = new Set(channels.filter(channel => /whats\s*app/i.test(channel.name ?? '')).map(channel => String(channel.id)));
  const eligible = accounts.filter(a => !a.archived && a.active !== false && a.authorized !== false
    && names.has(String(a.inboxId)) && whatsapp.has(String(a.channelId)));
  const boxIds = new Set(eligible.map(a => String(a.inboxId)));
  return {
    inboxes: [...boxIds].map(id => ({ id, name: names.get(id) || id })),
    accounts: eligible.map(a => ({ id: String(a.id), inboxId: String(a.inboxId), name: a.name || 'WhatsApp ' + a.id })),
  };
}

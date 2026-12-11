import { ConnectionError, discoverHubSpot } from '../server/discovery.mjs';
import { createGovernance } from '../server/governance.mjs';
import { createServerEnvironment } from '../server/environment.mjs';
import { fileURLToPath } from 'node:url';

const env = createServerEnvironment('production', fileURLToPath(new URL('../', import.meta.url)))();
const token = env.SOLVE_HUBSPOT_TOKEN?.trim() || env.SOLVE_REVIEW_INMEM?.replace(/^Bearer\s+/i, '').trim();
const governance = createGovernance(env);
try {
  if (!token) throw new ConnectionError(400, 'configuration', 'Configure a credencial do HubSpot no ambiente do servidor.');
  const catalog = await governance.runJob('hubspot.discovery', () => discoverHubSpot(token, governance.fetch), { origin: 'cli' });
  const boxes = new Map(catalog.inboxes.map(box => [box.id, box.name]));
  console.table(catalog.accounts.map(account => ({
    Caixa: boxes.get(account.inboxId), inboxId: account.inboxId, Conta: account.name, channelAccountId: account.id,
  })));
} catch (error) {
  console.error(error instanceof ConnectionError ? error.message : 'Não foi possível consultar as caixas no HubSpot.');
  process.exitCode = 1;
} finally { await governance.close(); }

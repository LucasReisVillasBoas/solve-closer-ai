import './governance.css';

export function HubspotTabs({ active }: { active: 'connection' | 'requests' }) {
  return <nav className="gov-tabs" aria-label="Seções do HubSpot">
    <a href="#configuracoes/hubspot" aria-current={active === 'connection' ? 'page' : undefined}>Conexão</a>
    <a href="#configuracoes/hubspot/requisicoes" aria-current={active === 'requests' ? 'page' : undefined}>Requisições</a>
  </nav>;
}

import { useState } from 'react';
import type { TraceEvent } from './api';

export function TracePanel({events}: {events: TraceEvent[]}) {
  const [visited, setVisited] = useState(false);
  return <details className="cop-trace" onToggle={e => { if (e.currentTarget.open) setVisited(true); }}>
    <summary>Ver linha do tempo <span>· {events.length} etapas</span></summary>
    {visited && <ol aria-label="Etapas executadas nesta recomendação">{events.map(event =>
      <li key={event.id}>
        <details><summary><strong>{event.name}</strong> <span>· {event.status} · {event.durationMs.toLocaleString('pt-BR')} ms</span></summary>
          {event.id === 'model' && <p>Chamada ao modelo G4OS</p>}
          <h5>Entrada registrada</h5><pre tabIndex={0}>{JSON.stringify(event.input, null, 2)}</pre>
          <h5>Saída registrada</h5><pre tabIndex={0}>{JSON.stringify(event.output, null, 2)}</pre>
        </details>
      </li>)}</ol>}
  </details>;
}

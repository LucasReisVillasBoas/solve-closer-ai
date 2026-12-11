import type { InboxItem } from './hubspot';

export type Filter = 'all' | 'negotiating' | 'waiting' | 'open' | 'closed';

function normalize(text: string) {
  return text.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

export function visibleCases(cases: readonly InboxItem[], query: string, filter: Filter) {
  const term = normalize(query);
  return cases.filter(item => {
    if ('status' in item) {
      const matches = filter === 'all' || filter.toUpperCase() === item.status;
      return matches && normalize([item.name, item.id, item.preview].join(' ')).includes(term);
    }
    const matchesStage = filter === 'all' || item.waiting === (filter === 'waiting');
    return matchesStage && normalize([item.name, item.property, item.process, item.unit].join(' ')).includes(term);
  });
}

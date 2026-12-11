export type CaseMessage = readonly [kind: 'in' | 'out' | 'note', time: string, text: string];

export interface CaseItem {
  id: string;
  name: string;
  initials: string;
  tone: 'lavender' | 'sage' | 'sand' | 'blue';
  waiting: boolean;
  property: string;
  unit: string;
  process: string;
  owner: string;
  amount: number | null;
  due: string | null;
  next: string;
  messages: readonly CaseMessage[];
}

// Todos os registros são fictícios. Os valores pertencem somente a estes cenários.
export const cases: readonly CaseItem[] = [
  {
    id: 'marina', name: 'Marina Costa', initials: 'MC', tone: 'lavender', waiting: false,
    property: 'Residencial Alameda', unit: 'Bloco B · Unidade 204', process: 'CROSS-DEMO-024',
    owner: 'Equipe A', amount: 4800, due: '20 dez 2026',
    next: 'Consultar a calculadora com a nova data antes de apresentar condições.',
    messages: [
      ['in', '09:32', 'Bom dia! Recebi o contato sobre o débito do meu apartamento. Quais são as opções de pagamento?'],
      ['out', '09:36', 'Bom dia, Marina. Encontrei a unidade 204 do bloco B. Você pretende pagar a primeira parcela em dezembro?'],
      ['note', '09:38', 'Unidade conferida no documento do imóvel. A simulação atual considera o primeiro vencimento em 20/12.'],
      ['in', '09:42', 'Consigo começar em janeiro. Como ficariam as parcelas?']
    ]
  },
  {
    id: 'rafael', name: 'Rafael Moura', initials: 'RM', tone: 'sage', waiting: true,
    property: 'Jardins do Bosque', unit: 'Bloco A · Unidade 82', process: 'CROSS-DEMO-031',
    owner: 'Equipe A', amount: null, due: null, next: 'Aguardar a verificação do acordo anterior com a garantidora.',
    messages: [
      ['in', '09:05', 'Já tenho um acordo com a garantidora. Como faço para receber a segunda via?'],
      ['out', '09:11', 'Vou conferir a situação do acordo anterior antes de orientar você sobre o boleto.'],
      ['note', '09:24', 'Supervisão acionada para verificar a vigência do acordo com a garantidora.']
    ]
  },
  {
    id: 'sofia', name: 'Sofia Almeida', initials: 'SA', tone: 'sand', waiting: false,
    property: 'Parque das Flores', unit: 'Torre Sul · Unidade 51', process: 'CROSS-DEMO-017',
    owner: 'Equipe B', amount: 3200, due: '20 dez 2026', next: 'Conferir o extrato atualizado antes de disponibilizá-lo à proprietária.',
    messages: [
      ['out', '08:41', 'Sofia, conferi o processo e localizei o débito da sua unidade.'],
      ['in', '09:12', 'Você consegue me enviar o detalhamento das cotas que compõem esse valor?']
    ]
  },
  {
    id: 'andre', name: 'André Nunes', initials: 'AN', tone: 'blue', waiting: true,
    property: 'Vila Horizonte', unit: 'Bloco a confirmar', process: 'Em identificação',
    owner: 'Equipe B', amount: null, due: null, next: 'Confirmar o bloco e cruzar os dados da unidade com o documento de origem.',
    messages: [
      ['in', '08:24', 'Gostaria de consultar um débito no Vila Horizonte. Tenho o número da unidade.'],
      ['out', '08:50', 'Pode confirmar o bloco, por favor? Há duas unidades com esse número no condomínio.']
    ]
  }
];

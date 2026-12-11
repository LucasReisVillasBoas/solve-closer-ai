import type { DraftField } from './api';

const decimal = new Intl.NumberFormat('pt-BR', {minimumFractionDigits:2,maximumFractionDigits:2});
type Filled = {text: string; amount?: number; error?: string; overLimit?: boolean};

export type ApprovedOptions = 'both' | 'first' | 'second' | 'none';

// A rejected option must disappear from both the preview and the clipboard.
export function installmentPreview(template: string, fields: DraftField[], approved: ApprovedOptions) {
  if (approved === 'both') return {template,fields};
  if (approved === 'none') return {template:'',fields:[]};
  const suffix = approved === 'first' ? '' : '_2';
  const marker = (key:string) => '['+key+suffix+']';
  const entryField = fields.find(f=>f.key==='entrada'+suffix);
  const entry = entryField?.max===0 ? 'sem entrada, ' : entryField ? 'com entrada de R$ ['+entryField.key+'], ' :
    /\b(?:sem entrada|entrada zero)\b/i.test(template) ? 'sem entrada, ' : '';
  const remaining = 'A opção disponível fica '+entry+'em '+marker('parcelas')+' parcelas de R$ '+marker('valor_parcela')+
    ', total de R$ '+marker('total')+', com o primeiro vencimento em '+marker('primeiro_vencimento')+
    '. A cota normal do condomínio continua à parte. Essa condição funciona para você?';
  return {template:remaining,fields:fields.filter(f=>f===entryField || remaining.includes('['+f.key+']'))};
}

function valueFor(field: DraftField, raw: string, settlementDate: boolean): Filled {
  const value = raw.trim();
  if (!value) return {text:'',error:'Preencha este campo.'};
  if (field.kind === 'money' || field.kind === 'count') {
    const money = field.kind === 'money';
    const valid = money ? /^(?:0|[1-9]\d{0,9}|[1-9]\d{0,2}(?:\.\d{3}){1,3})(?:,\d{1,2})?$/.test(value) : /^[1-9]\d{0,5}$/.test(value);
    if (!valid) return {text:'', error:money ? 'Use o valor em reais, por exemplo 480,50.' : 'Use um número inteiro maior que zero.'};
    const amount = Number(value.replaceAll('.','').replace(',','.'));
    if (!amount && !/(?:^|_)entrada(?:_|$)/.test(field.key)) return {text:'',error:'O valor precisa ser maior que zero.'};
    if (field.min != null && amount < field.min) return {text:'',error:'Esta modalidade exige pelo menos '+(money?'R$ '+decimal.format(field.min):field.min)+'.'};
    if (field.max != null && amount > field.max) return {text:'',overLimit:true,error:'Acima do limite de '+(money?'R$ '+decimal.format(field.max):field.max)+'.'};
    return {text:money?decimal.format(amount):String(amount),amount};
  }
  if (field.kind === 'date') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return {text:'',error:'Informe uma data válida.'};
    const [y,m,d] = value.split('-');
    const date = new Date(value+'T12:00:00Z');
    if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0,10)!==value) return {text:'',error:'Informe uma data válida.'};
    if (/^primeiro_vencimento(?:_\d+)?$/.test(field.key) || settlementDate) {
      if (!settlementDate && !['10','20','30'].includes(d)) return {text:'',error:'Use o dia 10, 20 ou 30 que consta na simulação vigente.'};
      const today = new Date().toLocaleDateString('sv-SE',{timeZone:'America/Sao_Paulo'});
      if (value < today) return {text:'',error:settlementDate ? 'A data aprovada para quitação já passou. Confira uma nova condição.' : 'O primeiro vencimento já passou. Solicite uma nova simulação.'};
    }
    return {text:d+'/'+m+'/'+y};
  }
  if (value.length > 200 || /[\[\]<>]/u.test(value) || [...value].some(c=>c.charCodeAt(0)<32) || /\b(?:TIR|alçada|honorários)\b/iu.test(value)) {
    return {text:'',error:'Use somente a informação pública conferida na fonte indicada.'};
  }
  return {text:value};
}

export function fillDraft(template: string, fields: DraftField[], values: Record<string,string>) {
  const settlement = fields.some(field=>field.key==='valor_aprovado');
  const filled = new Map(fields.map(field=>[field.key,valueFor(field,values[field.key] ?? '',settlement && field.key==='data')]));
  const errors = new Map([...filled].filter(([,value])=>value.error).map(([key,value])=>[key,value.error]));
  const overLimit = [...filled.values()].some(value=>value.overLimit);
  let inconsistent = false;
  for (const [key,quantity] of filled) {
    const match = /^parcelas(_\d+)?$/.exec(key);
    if (!match || quantity.amount == null) continue;
    const suffix = match[1] ?? '';
    const installment = filled.get('valor_parcela'+suffix)?.amount;
    const total = filled.get('total'+suffix)?.amount;
    const down = filled.get('entrada'+suffix)?.amount;
    if (installment == null || total == null) continue;
    const subtotal = quantity.amount*Math.round(installment*100);
    const totalCents = Math.round(total*100);
    const noDown = /\b(?:sem entrada|entrada zero)\b/i.test(template);
    if (!Number.isSafeInteger(subtotal) || (down == null && !noDown) ||
        subtotal+Math.round((down??0)*100)!==totalCents) inconsistent=true;
  }
  const complete = !errors.size && !inconsistent;
  const text = template.replace(/\[([a-z][a-z0-9_]*)\]/g,(token,key:string,position:number)=>{
    const value = filled.get(key);
    if (!value?.text) return token;
    const money = fields.some(f=>f.key===key && f.kind==='money');
    return money && !/R\$\s*$/u.test(template.slice(0,position)) ? 'R$ '+value.text : value.text;
  });
  return {text,complete,errors,overLimit,inconsistent};
}


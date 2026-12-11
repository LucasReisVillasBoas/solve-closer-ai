// Build-time settings. Only presentation sizes belong in the client bundle.
function size(value: string | undefined, fallback: number, maximum: number) {
  const n=Number(value);
  return Number.isInteger(n) && n>=1 && n<=maximum ? n : fallback;
}
export const queueBatch=size(import.meta.env.VITE_SOLVE_QUEUE_BATCH,10,10);
export const queuePage=size(import.meta.env.VITE_SOLVE_QUEUE_PAGE,20,100);
export const historyPage=size(import.meta.env.VITE_SOLVE_HISTORY_PAGE,20,20);

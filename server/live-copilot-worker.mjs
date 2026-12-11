import { mirrorTurn } from './mirror-turn.mjs';

// Uma reserva vale somente enquanto a mesma entrada termina o bloco.
export async function processLiveTurn({mirror,scope,forLiveTurn}) {
  const job=await mirror.run(scope,'claim',{});
  if (!job) return 'idle';
  const {threadId,messageId,lease}=job;
  const leaseArgs={threadId,lease};
  let result;
  try {
    const history=await mirrorTurn(mirror,scope,threadId,messageId,{openOnly:true});
    if (!history || history.turnIncomplete) result='context_pending';
    else if (history.superseded) result='superseded';
    else if (history.turnTooLarge) result='manual_review';
    else {
      const valid=history.valid;
      await forLiveTurn(threadId,messageId,{...history,lease,valid:async()=>
        Boolean(await mirror.run(scope,'lease',leaseArgs)) && await valid()});
      result='complete';
    }
  } catch (error) {
    const known=['access','changed','turn_incomplete','in_progress','model_output','model_unavailable','model_auth','mirror_unavailable'];
    result=known.includes(error?.code) ? error.code : 'generation_failed';
  }
  await mirror.run(scope,'settle',{...leaseArgs,result});
  return result;
}

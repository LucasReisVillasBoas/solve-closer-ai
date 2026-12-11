export function sharedCopilotStore(mirror,scope,threadId,lease) {
  const rpc=(action,params)=>mirror.run(scope,action,{threadId,...params,...(lease?{lease}:{})});
  return {
    find:(turn,id)=>rpc('find',{turn,id}),
    versions:(turn,actor)=>mirror.review(scope,'versions',{threadId,turn,actor}),
    forGeneration:generation=>rpc('lookup',{generation}),
    begin:(turn,generation)=>rpc('begin',{turn,generation}),
    complete:(id,turn,generation,run)=>rpc('complete',{id,turn,generation,run}),
    fail:id=>rpc('fail',{id}),
    withFeedback:(run,actor)=>rpc('review',{id:run.id,actor}),
    vote:(run,actor,vote,turn)=>vote.target==='next'
      ? mirror.review(scope,'vote_next',{threadId,turn,id:run.id,actor,vote})
      : rpc('vote',{id:run.id,actor,vote}),
  };
}

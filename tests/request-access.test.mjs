import assert from 'node:assert/strict';
import test from 'node:test';
import {createPublicAccess,localRequest,sameOriginRequest,inheritRequestAccess} from '../server/request-access.mjs';

const origin='https://solve.example.test';
function attempt(changes={}) {
  const req={method:'GET',headers:{host:'solve.example.test'},socket:{remoteAddress:'203.0.113.10'},...changes};
  const res={writeHead(status){this.status=status;return this;},end(){}};
  let passed=false;
  createPublicAccess(origin)(req,res,()=>{passed=true;});
  return {req,res,passed};
}
test('a origem pública é explícita e só a fronteira marca uma requisição como permitida',()=>{
  assert.throws(()=>createPublicAccess('http://solve.example.test'));
  assert.throws(()=>createPublicAccess('https://solve.example.test/'));
  const raw={headers:{host:'solve.example.test'},socket:{remoteAddress:'127.0.0.1'}};
  assert.equal(localRequest(raw),false);
  const {req,passed}=attempt();assert.equal(passed,true);assert.equal(localRequest(req),true);
  const cloned=inheritRequestAccess(req,{headers:{...req.headers,origin},socket:req.socket});
  assert.equal(localRequest(cloned),true);assert.equal(sameOriginRequest(cloned),true);
});
test('host, origem, duplicação e metadados de origem não podem atravessar a fronteira pública',()=>{
  for(const changes of [
    {headers:{host:'other.test',origin}},
    {headers:{host:'solve.example.test',origin:'https://other.test'}},
    {headers:{host:'solve.example.test','sec-fetch-site':'same-site'}},
    {headers:{host:'solve.example.test','x-forwarded-host':'solve.example.test',origin:'https://other.test'}},
    {method:'POST'},
    {rawHeaders:['Host','solve.example.test','Host','other.test']},
  ]) {const result=attempt(changes);assert.equal(result.passed,false);assert.equal(result.res.status,403);}
  assert.equal(attempt({method:'POST',headers:{host:'solve.example.test',origin}}).passed,true);
});

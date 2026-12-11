import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {reconcileMigrations} from '../scripts/reconcile-migrations.mjs';

test('reconhece somente histórico externo já aplicado e gera referências sem SQL executável',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'solve-history-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  await writeFile(join(directory,'202612110001_mesa.sql'),'select 1;');
  const rows=[{version:'202612110001',name:'mesa'},{version:'20261211074714',name:'v2_test_governance'}];
  const transport=async(url,init)=>{
    assert.equal(String(url),'https://api.supabase.com/v1/projects/intxefwzjkhysxoargll/database/query');
    assert.equal(JSON.parse(init.body).query,'select version,name from supabase_migrations.schema_migrations order by version');
    return Response.json(rows);
  };
  const env={SUPABASE_ACCESS_TOKEN:'sbp-ficticio'};
  assert.deepEqual(await reconcileMigrations(env,{directory,transport}),{externalReferences:1});
  const generated=await readFile(join(directory,'20261211074714_v2_test_governance.sql'),'utf8');
  assert.ok(generated.startsWith('-- '));assert.doesNotMatch(generated,/create|insert|update|delete|drop/i);
  assert.deepEqual(await reconcileMigrations(env,{directory,transport}),{externalReferences:0});
  assert.equal(await readFile(join(directory,'202612110001_mesa.sql'),'utf8'),'select 1;');
});

test('migração desconhecida ou nome manipulável impede toda a reconciliação',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'solve-unknown-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  for(const row of [{version:'20261211074714',name:'alteracao_da_mesa'},{version:'../../outside',name:'v2_test_other'},
    {version:'20261211074714',name:'v2_test_x;drop table t'}]) {
    await assert.rejects(reconcileMigrations({SUPABASE_ACCESS_TOKEN:'ficticio'},{directory,
      transport:async()=>Response.json([{version:'20261211073846',name:'v2_test_other'},row])}),/fora do histórico/);
    assert.deepEqual(await readdir(directory),[]);
  }
});

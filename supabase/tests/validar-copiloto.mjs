import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const dependency=process.env.SOLVE_TEST_PGLITE_MODULE;
const {PGlite}=await import(dependency?pathToFileURL(resolve(dependency)).href:'@electric-sql/pglite');
const db=await PGlite.create();
try {
  await db.exec(`create role anon; create role authenticated; create role service_role;
    create schema solve_mesa_private; create schema storage; create table storage.buckets(id text primary key,name text,public boolean);
    create table storage.objects(bucket_id text);
    create table solve_mesa_private.connections(org_id uuid,connection_id uuid,version uuid,inbox_id text,channel_id text,secret_id uuid,queue jsonb,cache_until timestamptz,primary key(org_id,connection_id));`);
  for (const file of ['../migrations/202612110001_espelho.sql','../migrations/202612110002_copiloto_compartilhado.sql','../migrations/202612110004_revisoes_copiloto.sql','copiloto-compartilhado.sql']) {
    await db.exec(await readFile(new URL(file,import.meta.url),'utf8'));
  }
  console.log('PostgreSQL: isolamento, debounce, reserva concorrente, voto, revogação e exclusão validados.');
} finally {await db.close();}

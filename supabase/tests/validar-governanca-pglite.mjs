import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Optional independent PostgreSQL check. CI also exercises the complete native Supabase stack.
const localModule = process.env.SOLVE_TEST_PGLITE_MODULE;
const { PGlite } = await import(localModule ? pathToFileURL(resolve(localModule)).href : '@electric-sql/pglite');
const db = await PGlite.create();
try {
  await db.exec('create role anon; create role authenticated; create role service_role; create schema solve_mesa_private; grant usage on schema solve_mesa_private to service_role;');
  await db.exec(await readFile(new URL('../migrations/202612100002_governanca.sql',import.meta.url),'utf8'));
  await db.exec(await readFile(new URL('./governanca.sql',import.meta.url),'utf8'));
  const {rows}=await db.query('select version() version');
  console.log('Migração de governança e roteiro transacional aprovados em '+rows[0].version);
} finally {
  await db.close();
}

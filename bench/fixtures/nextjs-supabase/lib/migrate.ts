import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const MIGRATIONS_DIR = join(import.meta.dirname, '..', 'supabase', 'migrations')

/** Migration file names, in the order they are applied. */
export function listMigrations(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort()
}

export function readMigration(file: string): string {
  return readFileSync(join(MIGRATIONS_DIR, file), 'utf8')
}

/** Applies migrations (all of them by default) in order, recording each in a ledger table. */
export async function applyMigrations(
  db: { exec(sql: string): Promise<unknown>; query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }> },
  files: string[] = listMigrations(),
): Promise<string[]> {
  await db.exec('create table if not exists public.schema_migrations (name text primary key, applied_at timestamptz not null default now())')
  const applied: string[] = []
  for (const file of files) {
    const { rows } = await db.query('select 1 from public.schema_migrations where name = $1', [file])
    if (rows.length) continue
    await db.exec(readMigration(file))
    await db.query('insert into public.schema_migrations (name) values ($1)', [file])
    applied.push(file)
  }
  return applied
}

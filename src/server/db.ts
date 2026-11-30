import pg from "pg";

// Serverless note: DATABASE_URL must be the *pooled* connection string (PgBouncer, transaction mode).
// We keep the per-instance pool tiny; the provider's pooler multiplexes across instances.
// Prepared statements are not used (node-pg only prepares when `name` is given), so transaction pooling is safe.
// No durable state lives in this process.
let pool: pg.Pool | undefined;

export function getPool(): pg.Pool {
  if (!pool) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    pool = new pg.Pool({ connectionString: url, max: Number(process.env.DB_POOL_MAX ?? 3), idleTimeoutMillis: 10_000 });
  }
  return pool;
}

/** Test hook: use a specific pool. */
export function setPool(p: pg.Pool | undefined) { pool = p; }

export type Db = pg.Pool | pg.PoolClient;

export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await getPool().connect();
  try {
    await c.query("BEGIN");
    const r = await fn(c);
    await c.query("COMMIT");
    return r;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

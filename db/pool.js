import "dotenv/config";
import pg from "pg";

// DATABASE_URL=postgres://user:pass@localhost:5432/hanja_roots  (see .env.example)
// On a hosted database (Neon, Render) paste its connection string, which ends in ?sslmode=require.
export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL || "postgres://localhost:5432/hanja_roots",
  max: Number(process.env.PG_POOL_MAX) || 10,
  idleTimeoutMillis: 30_000,
});
// Hosted databases (Neon's free plan sleeps after 5 idle minutes) can close idle connections.
// Without this handler that would crash the server; the pool simply opens a new connection next time.
pool.on("error", (err) => console.warn("Postgres connection closed:", err.message));

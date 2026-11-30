import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import pg from "pg";
import { closeDb, resetDb, URL_ } from "./helpers";

const root = join(__dirname, "..", "src");
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
const files = walk(root);

/** Splits a module into its exported functions (name → body text). */
function exportedFunctions(src: string) {
  const out: Record<string, string> = {};
  const re = /^export (?:async )?(?:function (\w+)|const (\w+) = (?:async )?)/gm;
  const marks = [...src.matchAll(re)].map((m) => ({ name: m[1] ?? m[2], at: m.index! }));
  marks.forEach((m, i) => { out[m.name] = src.slice(m.at, marks[i + 1]?.at ?? src.length); });
  return out;
}

describe("one shared service layer", () => {
  it("every exported service operation authorizes the caller (or is on the reviewed exemption list)", () => {
    const exempt = new Set([
      "resolveHumanFromIdentity", // first sign-in, called with provider-verified identity; consumes an invitation
      "bootstrapSuperuser",       // guarded by one-time SETUP_TOKEN and 'no superuser exists'
      "csvCell", "toCsv", "accountListSchema", "listSchema", "auditFilterSchema", "EXPORT_MAX_ROWS", "PAGE_MAX", // pure helpers, schemas, constants
      "recordProviderEvent",      // called only after webhook signature verification; writes system audit rows
    ]);
    const missing: string[] = [];
    for (const f of files.filter((f) => f.includes("/server/services/"))) {
      for (const [name, body] of Object.entries(exportedFunctions(readFileSync(f, "utf8")))) {
        if (exempt.has(name)) continue;
        if (!/\bauthorize\(|authorizeAgentManagement\(|\bquery\(p, |searchDocuments|\.\.\.input, q: undefined/.test(body)) missing.push(`${relative(root, f)}:${name}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("database access happens only inside src/server (web, MCP and routes go through services)", () => {
    const offenders = files.filter((f) => !f.includes("/src/server/") && /from "pg"|getPool\(/.test(readFileSync(f, "utf8")) );
    // Allowed read-only exceptions: health probe, setup page's "is setup done" check and the session lookup by provider id.
    const allowed = ["app/api/health/route.ts", "app/setup/page.tsx", "web/session.ts"];
    expect(offenders.map((f) => relative(root, f)).filter((f) => !allowed.includes(f))).toEqual([]);
  });

  it("the MCP layer imports no admin service functions", () => {
    const src = readFileSync(join(root, "mcp/tools.ts"), "utf8") + readFileSync(join(root, "app/mcp/route.ts"), "utf8");
    expect(src).not.toMatch(/services\/accounts|services\/audit-log/);
  });
});

describe("every web entry point requires a signed-in session", () => {
  const publicFiles = ["app/sign-in", "app/sign-up", "app/mcp/route.ts", "app/.well-known", "app/api/webhooks", "app/api/health", "app/layout.tsx", "app/no-access", "app/user/page.tsx", "app/setup/page.tsx"];
  const isPublic = (f: string) => publicFiles.some((p) => relative(root, f).startsWith(p));

  it("route handlers and pages outside the public allow-list call requireSession/requireSuperuser (or are covered by the (app) layout)", () => {
    const bad: string[] = [];
    for (const f of files.filter((f) => /\/(page|route)\.tsx?$/.test(f) && !isPublic(f))) {
      const src = readFileSync(f, "utf8");
      const covered = f.includes("/(app)/") && /\/page\.tsx$/.test(f); // layout enforces the session for pages in (app)
      if (!covered && !/requireSession|requireSuperuser/.test(src)) bad.push(relative(root, f));
    }
    expect(bad).toEqual([]);
  });

  it("server actions each establish the session before touching services", () => {
    const src = readFileSync(join(root, "web/actions.ts"), "utf8");
    const fns = exportedFunctions(src);
    for (const [name, body] of Object.entries(fns)) expect(/requireSession|adminAction\(/.test(body), name).toBe(true);
  });

  it("the proxy protects everything except the explicit public paths", () => {
    const src = readFileSync(join(root, "proxy.ts"), "utf8");
    expect(src).toContain("auth.protect()");
    expect(src.match(/createRouteMatcher\(\[(.*)\]\)/)![1]).toBe('"/sign-in(.*)", "/sign-up(.*)", "/mcp(.*)", "/.well-known/(.*)", "/api/webhooks/(.*)", "/api/health"');
  });
});

describe("runtime database role (scripts/runtime-role.sql)", () => {
  let app: pg.Pool;
  beforeAll(async () => {
    await resetDb();
    const owner = new pg.Pool({ connectionString: URL_, max: 1 });
    await owner.query("DROP ROLE IF EXISTS talan_app");
    const sql = readFileSync(join(__dirname, "..", "scripts/runtime-role.sql"), "utf8").replace("CHANGE-ME-TO-A-LONG-RANDOM-PASSWORD", "pw");
    await owner.query(sql);
    await owner.query("INSERT INTO accounts (kind, display_name) VALUES ('human','x')");
    await owner.end();
    const u = new URL(URL_); u.username = "talan_app"; u.password = "pw";
    app = new pg.Pool({ connectionString: u.toString(), max: 1 });
  });
  afterAll(async () => { await app.end(); await closeDb(); });

  it("can insert and read audit events but cannot update, delete or truncate them (permission denied, not just a trigger)", async () => {
    await app.query("INSERT INTO audit_events (channel, action, outcome) VALUES ('system','t','success')");
    expect((await app.query("SELECT count(*)::int n FROM audit_events")).rows[0].n).toBe(1);
    for (const sql of ["UPDATE audit_events SET outcome='failure'", "DELETE FROM audit_events", "TRUNCATE audit_events"]) await expect(app.query(sql), sql).rejects.toThrow(/permission denied/);
    for (const sql of ["DELETE FROM accounts", "UPDATE document_revisions SET title='x'", "DROP TABLE audit_events", "ALTER TABLE accounts DISABLE TRIGGER ALL"]) await expect(app.query(sql), sql).rejects.toThrow(/permission denied|must be owner/);
  });
});

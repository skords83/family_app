'use strict';
// Database backend for the DB tests (enabled with TEST_PGLITE=1).
//
// Without TEST_PG_URL this is exactly @electric-sql/pglite (not in the lockfile,
// install it ad hoc for local runs). With TEST_PG_URL the tests run against a real,
// isolated PostgreSQL test instance (CI: service container on 127.0.0.1). Every
// `new PGlite()` then gets its own freshly created database on one connection,
// which mirrors PGlite: one session, serialised queries, transactions exclusive.
// close() drops that database and any roles created while it was open (RC3 test).
const url = process.env.TEST_PG_URL;
if (!url) {
  module.exports = require('@electric-sql/pglite');
} else {
  const { Client } = require('pg');
  const { randomBytes } = require('node:crypto');
  const target = new URL(url);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname))
    throw Error('TEST_PG_URL must point to a local, disposable test instance');

  const admin = async (fn) => {
    const c = new Client({ connectionString: url });
    await c.connect();
    try {
      return await fn(c);
    } finally {
      await c.end();
    }
  };
  const roles = (c) =>
    c.query('SELECT rolname FROM pg_roles').then((r) => new Set(r.rows.map((x) => x.rolname)));
  const ident = (s) => '"' + String(s).replaceAll('"', '""') + '"';
  const result = (r) => Object.assign(r, { affectedRows: r.rowCount ?? 0 });
  const results = (r) => (Array.isArray(r) ? r : [r]).map(result);

  class PGlite {
    constructor() {
      this.database = 'family_test_' + randomBytes(8).toString('hex');
      this.lock = Promise.resolve();
      this.ready = this.open();
      this.ready.catch(() => {});
    }
    async open() {
      this.roles = await admin(async (c) => {
        await c.query('CREATE DATABASE ' + ident(this.database));
        return roles(c);
      });
      const u = new URL(url);
      u.pathname = '/' + this.database;
      this.client = new Client({ connectionString: u.toString() });
      await this.client.connect();
    }
    async run(fn) {
      const previous = this.lock;
      let release;
      this.lock = new Promise((r) => (release = r));
      try {
        await previous;
        await this.ready;
        return await fn(this.client);
      } finally {
        release();
      }
    }
    query(sql, params) {
      return this.run((c) => c.query(sql, params).then(result));
    }
    exec(sql) {
      return this.run((c) => c.query(sql).then(results));
    }
    transaction(fn) {
      return this.run(async (c) => {
        let done = false;
        const tx = {
          query: (sql, params) => c.query(sql, params).then(result),
          exec: (sql) => c.query(sql).then(results),
          rollback: async () => {
            done = true;
            await c.query('ROLLBACK');
          },
        };
        await c.query('BEGIN');
        try {
          const value = await fn(tx);
          if (!done) await c.query('COMMIT');
          return value;
        } catch (e) {
          if (!done) await c.query('ROLLBACK').catch(() => {});
          throw e;
        }
      });
    }
    async close() {
      try {
        await this.run((c) => c.end());
      } catch {}
      await admin(async (c) => {
        await c.query('DROP DATABASE IF EXISTS ' + ident(this.database) + ' WITH (FORCE)');
        if (!this.roles) return;
        for (const name of await roles(c)) if (!this.roles.has(name)) await c.query('DROP ROLE ' + ident(name));
      });
    }
  }
  module.exports = { PGlite };
}

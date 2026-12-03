export type DbValue = string | number | null;
export type WriteResult = { meta: { changes: number } };
export interface Statement {
  bind(...values: DbValue[]): Statement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<WriteResult>;
}
export interface Database {
  prepare(sql: string): Statement;
  batch(statements: Statement[]): Promise<WriteResult[]>;
}

const scoped = Symbol("scoped statement");
export type ScopedStatement = Omit<Statement, "bind"> & {
  readonly [scoped]: true;
};
const bindings = new WeakMap<
  ScopedStatement,
  { db: Database; orgId: string; statement: Statement }
>();

/** Bind the tenant at the named marker and keep the underlying handle private. */
export function tenantDb({ db, orgId }: { db: Database; orgId: string }) {
  if (!orgId.trim()) throw new Error("A tenant organization is required");
  return {
    statement(sql: string, ...values: DbValue[]): ScopedStatement {
      const parts = sql.split(":org");
      if (parts.length !== 2 || !/\borg_id\b/.test(sql))
        throw new Error("Expected exactly one tenant marker");
      const before = (parts[0]?.match(/\?/g) ?? []).length;
      const parameters = [...values];
      parameters.splice(before, 0, orgId);
      const statement = db.prepare(sql.replace(":org", "?")).bind(...parameters);
      const bound: ScopedStatement = {
        [scoped]: true,
        first: () => statement.first(),
        all: () => statement.all(),
        run: () => statement.run(),
      };
      bindings.set(bound, { db, orgId, statement });
      return bound;
    },
    async batch(statements: ScopedStatement[]) {
      return db.batch(statements.map((statement) => {
        const binding = bindings.get(statement);
        if (binding?.db !== db || binding.orgId !== orgId)
          throw new Error("Statement is outside the tenant batch scope");
        return binding.statement;
      }));
    },
  };
}

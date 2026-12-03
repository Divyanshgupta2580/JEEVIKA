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

const sqlLexemes =
  /--[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|:org\b|\?(?:\d+)?|;/g;

function compileTenantStatement(sql: string) {
  let parameter = 0;
  let tenantIndex = -1;
  let offset = -1;
  const syntax = sql.replace(sqlLexemes, (lexeme: string, position: number) => {
    if (lexeme === ":org") {
      if (offset !== -1) throw new Error("Expected exactly one tenant marker");
      offset = position;
      tenantIndex = parameter;
      return lexeme;
    }
    if (lexeme === "?") {
      parameter++;
      return lexeme;
    }
    if (lexeme === ";" || lexeme.startsWith("?"))
      throw new Error("Expected one statement with positional parameters");
    return " ".repeat(lexeme.length);
  });
  const left = syntax.slice(0, offset);
  const right = syntax.slice(offset + ":org".length);
  const filter = /\borg_id\s*=\s*$/i.test(left);
  const insert = /^\s*INSERT(?:\s+OR\s+\w+)?\s+INTO\s+\w+\s*\(\s*org_id\b[^)]*\)\s*(?:VALUES\s*\(\s*|SELECT\s+)$/i.test(left);
  const scope =
    /^\s*WITH\s+\w+\s*\(\s*org_id\s*\)\s+AS\s*\(\s*SELECT\s+$/i.test(left) ||
    (/^\s*WITH\s+\w+\s+AS\s*\(\s*SELECT\s+$/i.test(left) && /^\s+AS\s+org_id\b/i.test(right));
  if (offset < 0 || !(filter || insert || scope))
    throw new Error("Expected a tenant marker in a scope, predicate, or organization column");
  return { sql: `${sql.slice(0, offset)}?${sql.slice(offset + ":org".length)}`, tenantIndex, parameter };
}
const compiledStatements = new Map<string, ReturnType<typeof compileTenantStatement>>();

/** Bind the tenant at the named marker and keep the underlying handle private. */
export function tenantDb({ db, orgId }: { db: Database; orgId: string }) {
  if (!orgId.trim()) throw new Error("A tenant organization is required");
  return {
    statement(sql: string, ...values: DbValue[]): ScopedStatement {
      let compiled = compiledStatements.get(sql);
      if (!compiled) {
        compiled = compileTenantStatement(sql);
        if (compiledStatements.size < 512) compiledStatements.set(sql, compiled);
      }
      if (values.length !== compiled.parameter)
        throw new Error("Unexpected number of query parameters");
      const parameters = [...values];
      parameters.splice(compiled.tenantIndex, 0, orgId);
      const statement = db.prepare(compiled.sql).bind(...parameters);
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

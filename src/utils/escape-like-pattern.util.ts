import { MikroOrmProvider } from "../types/mikro-orm-provider.type.js";

/**
 * Escapes the `LIKE` wildcards (`%`, `_`) and the escape character itself (`\`) in `value` so they are
 * matched literally. Useful for building a `like` pattern from a user-provided value.
 *
 * The escape character is `\`, which is the default `LIKE` escape character only in PostgreSQL, MySQL, and MariaDB.
 * For SQL Server, pass `"mssql"` as the `provider`: the wildcards, which there include `[`, are escaped with brackets.
 * There is no equivalent for SQLite and Oracle.
 *
 * @example
 * ```typescript
 * await repository.find({ name: { like: `${escapeLikePattern(search)}%` } });
 * await repository.find({ name: { like: `${escapeLikePattern(search, "mssql")}%` } }); // SQL Server
 * ```
 *
 * @publicApi
 */
export function escapeLikePattern(value: string, provider?: MikroOrmProvider): string {
    return provider === "mssql" ? value.replace(/[[%_]/g, "[$&]") : value.replace(/[\\%_]/g, "\\$&");
}

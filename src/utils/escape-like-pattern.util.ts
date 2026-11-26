/**
 * Escapes the `LIKE` wildcards (`%`, `_`) and the escape character itself (`\`) in `value` so they are
 * matched literally. Useful for building a `like` pattern from a user-provided value.
 *
 * The escape character is `\`, which is the default `LIKE` escape character only in PostgreSQL, MySQL, and MariaDB.
 *
 * @example
 * ```typescript
 * await repository.findMany({ name: { like: `${escapeLikePattern(search)}%` } });
 * ```
 *
 * @publicApi
 */
export function escapeLikePattern(value: string): string {
    return value.replace(/[\\%_]/g, "\\$&");
}

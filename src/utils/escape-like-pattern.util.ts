/**
 * Escapa os curingas do `LIKE` (`%`, `_`) e o próprio caractere de escape (`\`) de `value`, para que sejam
 * comparados literalmente. Útil para montar um padrão de `like` com um valor vindo do usuário.
 *
 * O escape usa `\`, que só é o caractere de escape padrão do `LIKE` no PostgreSQL, MySQL e MariaDB.
 *
 * @example
 * ```typescript
 * await repository.findMany({ name: { like: `${escapeLikePattern(search)}%` } });
 * ```
 */
export function escapeLikePattern(value: string): string {
    return value.replace(/[\\%_]/g, "\\$&");
}

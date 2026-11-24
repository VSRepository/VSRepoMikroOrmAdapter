import { Pagination } from "vsrepo";

/**
 * Limite usado quando só o `offset` é informado em um banco que não aceita `OFFSET` sem `LIMIT` (SQLite e MySQL).
 */
export const UNBOUNDED_LIMIT = Number.MAX_SAFE_INTEGER;

export interface PaginationParserOptions {
    /** Se o banco aceita `OFFSET` sem `LIMIT`. Quando não aceita, o `limit` vira `UNBOUNDED_LIMIT`. */
    supportsStandaloneOffset: boolean;
}

/**
 * Converte um `Pagination` em `limit`/`offset` para o `find` do Mikro ORM.
 *
 * Quando só o `offset` (maior que 0) é informado, o `limit` só vira `UNBOUNDED_LIMIT` se o banco não aceitar
 * `OFFSET` sozinho.
 */
export function parseMikroOrmPagination(
    pagination: Pagination | undefined,
    options: PaginationParserOptions,
): { limit?: number; offset?: number } {
    const limit = pagination?.limit;
    const offset = pagination?.offset;

    if (offset === undefined || offset === 0) {
        return { limit };
    }

    if (limit === undefined && !options.supportsStandaloneOffset) {
        return { limit: UNBOUNDED_LIMIT, offset };
    }

    return { limit, offset };
}

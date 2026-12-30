import { EntityMetadata, ReferenceKind } from "@mikro-orm/sql";
import { VSRepoRelationsOptions, VSRepoWhere } from "vsrepo";
import { LoadTree } from "../types/load-tree.type.js";
import { RelationLoad } from "../types/relation-load.type.js";
import { parseMikroOrmOrderBy } from "./order-by.parser.js";
import { parseMikroOrmPagination } from "./pagination.parser.js";
import { parseMikroOrmWhere, WhereParserOptions } from "./where.parser.js";

function parseOrder(order: unknown): Record<string, unknown>[] {
    const parsed = parseMikroOrmOrderBy(order as any) ?? [];

    return (Array.isArray(parsed) ? parsed : [parsed]).filter(item => Object.keys(item).length > 0);
}

/**
 * Converte o `relationsOptions` na lista das relations que precisam ser carregadas à parte, por terem filtro, ordem ou
 * paginação (ver `loadRelations`).
 *
 * Só as relations que estão na árvore (as que o `select` ou o `relations` carregam) recebem opções; as demais
 * são ignoradas.
 *
 * @param tree Relations carregadas.
 * @param meta Metadata da entidade, usada para achar as colunas dos filtros com `ignoreCase`.
 */
export function parseMikroOrmRelationsOptions<T>(
    tree: LoadTree,
    relationsOptions: VSRepoRelationsOptions<T> | undefined,
    meta: EntityMetadata | undefined,
    whereOptions: WhereParserOptions = {},
): RelationLoad[] {
    const loads: RelationLoad[] = [];

    for (const [path, children] of Object.entries(tree)) {
        const options = (relationsOptions as Record<string, any> | undefined)?.[path];

        if (!options) continue;

        const property = meta?.properties[path as keyof typeof meta.properties];
        const relations = parseMikroOrmRelationsOptions<any>(
            children,
            options.relationsOptions,
            property?.targetMeta,
            whereOptions,
        );

        // Um embedded não é carregado à parte, só as relations dentro dele.
        if (property?.kind === ReferenceKind.EMBEDDED) {
            loads.push(...relations.map(load => ({ ...load, path: `${path}.${load.path}` })));
            continue;
        }

        const load: RelationLoad = { path, relations };

        if (options.where) {
            const where = parseMikroOrmWhere(options.where as VSRepoWhere<unknown>, property?.targetMeta, whereOptions);

            // As chaves do `ignoreCase` são símbolos.
            if (Reflect.ownKeys(where).length > 0) load.where = where;
        }

        const orderBy = parseOrder(options.order);

        if (orderBy.length > 0) load.orderBy = orderBy;

        // `supportsStandaloneOffset` é sempre `false` aqui: o limite por registro pai não usa `OFFSET` de SQL. O Mikro ORM
        // o implementa com `row_number() over (partition by ...)`, e só ativa esse mecanismo quando há `limit`. Um `offset`
        // sozinho seria ignorado em silêncio, então, em qualquer banco, o `limit` vira `UNBOUNDED_LIMIT`.
        const { limit, offset } = parseMikroOrmPagination(options.pagination, { supportsStandaloneOffset: false });

        if (limit !== undefined) load.limit = limit;
        if (offset !== undefined) load.offset = offset;

        if (Object.keys(load).length > 2 || relations.length > 0) loads.push(load);
    }

    return loads;
}

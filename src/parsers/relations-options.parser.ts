import { EntityMetadata } from "@mikro-orm/sql";
import { VSRepoRelationsOptions, VSRepoWhere } from "vsrepo";
import { LoadTree } from "../types/load-tree.type.js";
import { mergeDeep } from "../utils/merge-deep.util.js";
import { isPlainObject } from "../validators/is-plain-object.validator.js";
import { parseMikroOrmOrderBy } from "./order-by.parser.js";
import { parseMikroOrmPagination } from "./pagination.parser.js";
import { parseMikroOrmWhere, WhereParserOptions } from "./where.parser.js";

type Condition = Record<string, unknown>;

/** Limite e offset aplicados **por registro pai** (`populateHints` do Mikro ORM). */
export interface RelationPaginationHint {
    limit?: number;
    offset?: number;
}

/** Opções do Mikro ORM que carregam as relations já filtradas, ordenadas e paginadas. */
export interface ParsedRelationsOptions {
    /** Filtro das relations carregadas, no formato `{ [relation]: filtro da relation }`. */
    populateFilter?: Condition;
    /** Ordenação das relations carregadas, no formato `{ [relation]: ordenação da relation }`. */
    populateOrderBy?: Condition;
    /** Paginação por registro pai, por caminho da relation (ex: `posts.comments`). */
    populateHints?: Record<string, RelationPaginationHint>;
}

interface RelationLevel {
    filter: Condition;
    order: Condition;
    hints: Record<string, RelationPaginationHint>;
}

/** Se `condition` (ou um `$and`/`$or`/`$not` dentro dela) filtra pelo campo/relation `key`. */
function referencesKey(condition: unknown, key: string): boolean {
    if (!isPlainObject(condition)) return false;

    return Object.entries(condition).some(([name, value]) => {
        if (name === key) return true;
        if (name === "$and" || name === "$or") return Array.isArray(value) && value.some(v => referencesKey(v, key));
        if (name === "$not") return referencesKey(value, key);

        return false;
    });
}

function orderToObject(order: unknown): Condition | undefined {
    const parsed = parseMikroOrmOrderBy(order as any);

    if (!parsed) return undefined;

    return Array.isArray(parsed) ? parsed.reduce<Condition>((merged, o) => mergeDeep(merged, o), {}) : parsed;
}

function parseLevel(
    tree: LoadTree,
    optionsByRelation: Record<string, any> | undefined,
    meta: EntityMetadata | undefined,
    whereOptions: WhereParserOptions,
    path: string,
): RelationLevel {
    const level: RelationLevel = { filter: {}, order: {}, hints: {} };

    for (const [relation, children] of Object.entries(tree)) {
        const options = optionsByRelation?.[relation];
        const targetMeta = meta?.properties[relation]?.targetMeta;
        const relationPath = `${path}${relation}`;

        const ownFilter = options?.where
            ? parseMikroOrmWhere(options.where as VSRepoWhere<unknown>, targetMeta, whereOptions)
            : {};
        const ownOrder = options?.order ? orderToObject(options.order) : undefined;
        const nested = parseLevel(children, options?.relationsOptions, targetMeta, whereOptions, `${relationPath}.`);

        // Se o `where` desta relation filtra uma relation que também é carregada com `where` (ex: `posts` com
        // `comments: { _some: ... }` e `comments` com o seu `where`), a mesma chave teria de servir aos dois: ao
        // `where` para selecionar os registros e ao `relationsOptions` para filtrar a carga. Mesclados no mesmo
        // objeto, o Mikro ORM descarta em silêncio o `$some`/`$every`/`$none`. Os elementos de um `$and` só
        // selecionam os registros, então o `where` vai para lá e a chave fica livre para o filtro da carga.
        const collides = Object.keys(nested.filter).some(child => referencesKey(ownFilter, child));
        const filter = collides ? { $and: [ownFilter], ...nested.filter } : { ...ownFilter, ...nested.filter };

        if (Object.keys(filter).length > 0) level.filter[relation] = filter;

        // Ordenar só as relations aninhadas reordena os registros desta relation, então ela ganha a ordem pela PK.
        const primaryKey = targetMeta?.primaryKeys[0];
        const order =
            Object.keys(nested.order).length > 0 && !ownOrder && primaryKey
                ? mergeDeep({ [primaryKey]: "asc" }, nested.order)
                : mergeDeep(ownOrder ?? {}, nested.order);

        if (Object.keys(order).length > 0) level.order[relation] = order;

        if (options?.pagination) {
            // `supportsStandaloneOffset` é sempre `false` aqui: o limite por registro pai (`populateHints`) não usa
            // `OFFSET` de SQL. O Mikro ORM o implementa com `row_number() over (partition by ...)` e filtra
            // `__rn > offset and __rn <= offset + limit`, e só ativa esse mecanismo quando há `limit`. Um `offset`
            // sozinho seria ignorado em silêncio (voltariam todos os registros), então, em qualquer banco, o
            // `limit` vira `UNBOUNDED_LIMIT`. O `supportsStandaloneOffset` do adapter vale só para o `OFFSET` da
            // query raiz.
            const pagination = parseMikroOrmPagination(options.pagination, { supportsStandaloneOffset: false });

            if (Object.keys(pagination).length > 0) level.hints[relationPath] = pagination;
        }

        Object.assign(level.hints, nested.hints);
    }

    return level;
}

/**
 * Converte o `relationsOptions` nas opções do Mikro ORM que filtram, ordenam e paginam as relations carregadas.
 *
 * Só as relations que estão na árvore (as que o `select` ou o `relations` carregam) recebem opções; as demais
 * são ignoradas.
 *
 * O filtro usa `populateFilter` (e não `populateWhere`), porque o `populateWhere` aninhado descarta os registros
 * pais sem filho que bata com o filtro (um `post` sem nenhum `comment` aprovado sumiria), e o `populateFilter`
 * mantém os pais e filtra só os filhos. Ele também deixa a relation to-one como `null` quando o registro
 * relacionado não bate com o filtro.
 *
 * Quando o `where` de uma relation filtra uma relation filha que também é carregada com `where` (ex: `posts` com
 * `comments: { _some: ... }` e `comments` com o seu `where`), o `where` do pai vai dentro de um `$and`, que só
 * seleciona os registros, e a chave da relation filha fica com o filtro da carga.
 *
 * @param tree Relations carregadas.
 * @param meta Metadata da entidade, usada para achar as colunas dos filtros com `ignoreCase`.
 */
export function parseMikroOrmRelationsOptions<T>(
    tree: LoadTree,
    relationsOptions: VSRepoRelationsOptions<T> | undefined,
    meta: EntityMetadata | undefined,
    whereOptions: WhereParserOptions = {},
): ParsedRelationsOptions {
    const level = parseLevel(tree, relationsOptions as Record<string, any> | undefined, meta, whereOptions, "");

    return {
        populateFilter: Object.keys(level.filter).length > 0 ? level.filter : undefined,
        populateOrderBy: Object.keys(level.order).length > 0 ? level.order : undefined,
        populateHints: Object.keys(level.hints).length > 0 ? level.hints : undefined,
    };
}

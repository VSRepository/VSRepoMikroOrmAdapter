import { EntityMetadata } from "@mikro-orm/sql";
import { AdapterMethodOptions } from "vsrepo";
import { loadTreeToPopulate, parseMikroOrmRelations } from "../parsers/relations.parser.js";
import { parseMikroOrmRelationsOptions } from "../parsers/relations-options.parser.js";
import { parseMikroOrmSelect } from "../parsers/select.parser.js";
import { WhereParserOptions } from "../parsers/where.parser.js";
import { RelationLoad } from "../types/relation-load.type.js";

/** As opções de leitura de uma chamada: o que carregar (`select`, `relations`) e como (`relationsOptions`). */
export type ReadInput<T> = Pick<AdapterMethodOptions<T>, "select" | "relations" | "relationsOptions">;

/** O que carregar, para o `findWithRelations`. */
export interface MikroOrmReadOptions {
    fields?: string[];
    populate?: string[];
    /** As relations do `populate` que são carregadas à parte, por terem opções. */
    relationLoads?: RelationLoad[];
}

/**
 * Resolve o `select`, o `relations` e o `relationsOptions` nas opções de leitura do `find` do Mikro ORM.
 *
 * - O `select` tem precedência: quando ele é informado, o `relations` é ignorado.
 * - O `relationsOptions` só vale para as relations que estão sendo carregadas.
 * - Devolve `undefined` quando não há nada a carregar (o `find` devolve a entidade com os campos escalares).
 */
export function resolveMikroOrmReadOptions<T>(
    input: ReadInput<T> | undefined,
    meta: EntityMetadata | undefined,
    whereOptions: WhereParserOptions = {},
): MikroOrmReadOptions | undefined {
    if (!input) return undefined;

    let fields: string[] = [];
    let tree;

    if (input.select) {
        const parsed = parseMikroOrmSelect(input.select, meta);

        fields = parsed.fields;
        tree = parsed.tree;
    } else if (input.relations) {
        tree = parseMikroOrmRelations(input.relations);
    } else {
        return undefined;
    }

    const populate = loadTreeToPopulate(tree);

    if (fields.length === 0 && populate.length === 0) return undefined;

    const options: MikroOrmReadOptions = {};

    if (fields.length > 0) options.fields = fields;

    if (populate.length > 0) {
        const relationLoads = parseMikroOrmRelationsOptions(tree, input.relationsOptions, meta, whereOptions);

        options.populate = populate;
        if (relationLoads.length > 0) options.relationLoads = relationLoads;
    }

    return options;
}

import { EntityMetadata, LoadStrategy } from "@mikro-orm/sql";
import { AdapterMethodOptions } from "vsrepo";
import { loadTreeToPopulate, parseMikroOrmRelations } from "../parsers/relations.parser.js";
import { parseMikroOrmRelationsOptions, ParsedRelationsOptions } from "../parsers/relations-options.parser.js";
import { parseMikroOrmSelect } from "../parsers/select.parser.js";
import { WhereParserOptions } from "../parsers/where.parser.js";

/** As opções de leitura de uma chamada: o que carregar (`select`, `relations`) e como (`relationsOptions`). */
export type ReadInput<T> = Pick<AdapterMethodOptions<T>, "select" | "relations" | "relationsOptions">;

/** Parte das opções do `find` do Mikro ORM que carrega os campos e as relations pedidos. */
export interface MikroOrmReadOptions extends Partial<ParsedRelationsOptions> {
    fields?: string[];
    populate?: string[];
    strategy?: LoadStrategy;
}

/**
 * Resolve o `select`, o `relations` e o `relationsOptions` nas opções de leitura do `find` do Mikro ORM.
 *
 * - O `select` tem precedência: quando ele é informado, o `relations` é ignorado.
 * - O `relationsOptions` só vale para as relations que estão sendo carregadas.
 * - Havendo filtro em alguma relation, a chamada carrega as relations com `select-in`. Com `JOIN` (o padrão do
 *   Mikro ORM para to-one), o filtro da carga compartilha o `JOIN` do `where` e deixa de fora registros que o
 *   `where` selecionou, e as chaves `raw()` do `ignoreCase` são descartadas em silêncio.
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
        const relationsOptions = parseMikroOrmRelationsOptions(tree, input.relationsOptions, meta, whereOptions);

        Object.assign(options, { populate }, relationsOptions);

        if (relationsOptions.populateFilter) options.strategy = LoadStrategy.SELECT_IN;
    }

    return options;
}

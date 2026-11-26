import { EntityMetadata, EntityProperty, ReferenceKind } from "@mikro-orm/sql";
import { VSRepoSelect } from "vsrepo";
import { LoadTree } from "../types/load-tree.type.js";
import { isPlainObject } from "../validators/is-plain-object.validator.js";

export interface ParsedSelect {
    /** Campos do `fields` do Mikro ORM (ex: `name`, `address.street`, `posts.*`). */
    fields: string[];
    /** Relations que o `select` carrega. */
    tree: LoadTree;
}

function isRelation(property: EntityProperty): boolean {
    return property.kind !== ReferenceKind.SCALAR && property.kind !== ReferenceKind.EMBEDDED;
}

/**
 * Converte `select` nos `fields` do Mikro ORM e na árvore de relations a carregar.
 *
 * - Um campo escalar com `true` vira o próprio campo. Com `false` não é selecionado.
 * - Uma relation com `true` (ou com um `select` aninhado sem nenhum campo selecionado) traz todos os campos
 *   escalares dela (`relation.*`), e com um `select` aninhado traz só os campos selecionados.
 * - O Mikro ORM sempre traz a chave primária, mesmo quando ela não é selecionada.
 *
 * @param meta Metadata da entidade, usada para saber o que é relation e o que é campo escalar.
 */
export function parseMikroOrmSelect<T>(select: VSRepoSelect<T>, meta?: EntityMetadata, prefix = ""): ParsedSelect {
    const fields: string[] = [];
    const tree: LoadTree = {};

    for (const [key, value] of Object.entries(select)) {
        if (!value) continue;

        const path = `${prefix}${key}`;
        const property = meta?.properties[key];

        // Sem metadata da propriedade, só um objeto aninhado indica que é uma relation.
        if (property ? !isRelation(property) : !isPlainObject(value)) {
            fields.push(path);
            continue;
        }

        const nested = isPlainObject(value)
            ? parseMikroOrmSelect(value as VSRepoSelect<any>, property?.targetMeta, `${path}.`)
            : { fields: [], tree: {} };

        if (nested.fields.length === 0) {
            fields.push(`${path}.*`);
            tree[key] = {};
        } else {
            fields.push(...nested.fields);
            tree[key] = nested.tree;
        }
    }

    return { fields, tree };
}

import { EntityMetadata, Reference, Utils } from "@mikro-orm/sql";

/**
 * A chave primária que está em `data`, ou `undefined` se ela faltar (ou for `null`).
 *
 * Uma PK que é FK pode vir como objeto ou entidade: o resultado é a chave do registro que ela aponta. Se a relação
 * apontar para uma entidade de PK composta, o resultado é um array na ordem de `meta.primaryKeys`.
 */
export function primaryKeyOf(data: object, meta: EntityMetadata<any>): unknown {
    const values = meta.getPrimaryProps().map(prop => {
        const value: unknown = Reference.unwrapReference((data as Record<string, any>)[prop.name]);
        const isRelated = prop.targetMeta && (Utils.isPlainObject(value) || Utils.isEntity(value));

        return isRelated ? primaryKeyOf(value as object, prop.targetMeta!) : value;
    });

    if (values.some(value => value === undefined || value === null)) return undefined;

    return values.length === 1 ? values[0] : values;
}

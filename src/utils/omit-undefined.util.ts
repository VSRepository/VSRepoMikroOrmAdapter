import { EntityMetadata, EntityProperty, isRaw, ReferenceKind, Utils } from "@mikro-orm/sql";

/**
 * Remove de `data` as chaves `undefined`, inclusive dentro de propriedades embedded, sem alterar o objeto do usuário.
 *
 * O `nativeUpdate` do Mikro ORM grava `NULL` numa chave `undefined`. No adapter, `undefined` quer dizer "não
 * informado" em todo update, como no `assign` com `ignoreUndefined`. Um embedded que só tinha `undefined` sai inteiro.
 */
export function omitUndefined<T extends object>(meta: Pick<EntityMetadata, "properties">, data: T): T {
    const result = { ...data } as Record<string, unknown>;
    const properties = meta.properties as Record<string, EntityProperty | undefined>;

    for (const [key, value] of Object.entries(result)) {
        if (value === undefined) {
            delete result[key];
            continue;
        }

        const prop = properties[key];

        if (prop?.kind !== ReferenceKind.EMBEDDED || prop.array || !Utils.isObject(value) || isRaw(value)) continue;
        if (Object.keys(value).length === 0) continue;

        const embedded = omitUndefined({ properties: prop.embeddedProps }, value as object);

        if (Object.keys(embedded).length === 0) delete result[key];
        else result[key] = embedded;
    }

    return result as T;
}

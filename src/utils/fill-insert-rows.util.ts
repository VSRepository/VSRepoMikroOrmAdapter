import { EntityProperty, raw, ReferenceKind } from "@mikro-orm/sql";

type Row = Record<string, unknown>;

export function definedKeys(row: Row): string[] {
    return Object.keys(row).filter(key => row[key] !== undefined);
}

/** Se `prop` é um embeddable guardado em colunas da própria tabela, e não como JSON. */
export function isInlineEmbedded(prop: EntityProperty | undefined): boolean {
    return prop?.kind === ReferenceKind.EMBEDDED && !prop.object && !prop.array;
}

/**
 * Deixa todas as linhas com as mesmas chaves, com `DEFAULT` nas que faltam, inclusive dentro dos embeddables inline. Um
 * embeddable `null` equivale a todas as suas colunas nulas, e um ausente, a todas com o `DEFAULT` (ou a `null`, se for
 * guardado como JSON).
 */
export function fillInsertRows(rows: Row[], properties: Record<string, EntityProperty>): Row[] {
    const keys = [...new Set(rows.flatMap(definedKeys))];
    const columns = keys.map(key => {
        const values = rows.map(row => row[key]);
        const prop = properties[key];

        if (!prop || !isInlineEmbedded(prop)) {
            // Num embeddable guardado como JSON, o MikroORM gravaria o próprio `raw` como se fosse o valor.
            const missing = prop?.kind === ReferenceKind.EMBEDDED ? null : raw("default");

            return values.map(value => (value === undefined ? missing : value));
        }

        const { embeddedProps } = prop;
        const written = Object.entries(embeddedProps).filter(([, p]) => p.persist !== false && !p.generated);
        const nulls = Object.fromEntries(written.map(([name]) => [name, null]));

        return fillInsertRows(
            values.map(value => (value === null ? nulls : ((value ?? {}) as Row))),
            embeddedProps,
        );
    });

    return rows.map((_, i) => Object.fromEntries(keys.map((key, column) => [key, columns[column]![i]])));
}

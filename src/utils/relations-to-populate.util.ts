import { EntityMetadata, ReferenceKind } from "@mikro-orm/sql";

/**
 * Descobre quais coleções de `data` precisam estar carregadas antes do `assign` do Mikro ORM.
 *
 * Para uma coleção (`1:m` e `m:n`) recebida como array, o `assign` faz `collection.set(items)`, que substitui o
 * conteúdo. Isso só tem semântica garantida com a coleção carregada: sem o estado atual para comparar, o Mikro ORM
 * não sabe o que deve sair, e então:
 *
 * - um array vazio é um no-op (`[]` contra os zero itens conhecidos), e as linhas antigas continuam no banco;
 * - itens em forma de objeto, mesmo com a PK de um registro que já existe, são tratados como novos
 *   (`UNIQUE constraint failed`).
 *
 * Relações to-one (`m:1` e `1:1`) não entram aqui: a troca por PK, entidade ou `null` não depende de carga.
 *
 * Chaves `undefined` ou `null` são ignoradas (o adapter usa `ignoreUndefined`), assim como chaves que não são
 * propriedades da entidade.
 */
export function resolveRelationsToPopulate(meta: EntityMetadata, data: Record<string, unknown>): string[] {
    const keys: string[] = [];

    for (const [key, value] of Object.entries(data)) {
        if (!Array.isArray(value)) continue;

        const kind = meta.properties[key]?.kind;

        if (kind === ReferenceKind.ONE_TO_MANY || kind === ReferenceKind.MANY_TO_MANY) {
            keys.push(key);
        }
    }

    return keys;
}

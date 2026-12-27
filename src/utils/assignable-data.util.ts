import { Collection, EntityProperty, helper, Reference, ReferenceKind, ScalarReference, Utils } from "@mikro-orm/sql";

/** Se `a` e `b` (entidades ou `Reference`) são o mesmo registro, mesmo que em instâncias diferentes. */
function isSameRecord(a: unknown, b: unknown): boolean {
    if (!Utils.isEntity(a, true) || !Utils.isEntity(b, true)) return false;

    const [first, second] = [a, b].map(value => helper(Reference.unwrapReference(value as object)));

    return first!.hasPrimaryKey() && first!.getSerializedPrimaryKey() === second!.getSerializedPrimaryKey();
}

/**
 * Prepara `data` para o `assign` do Mikro ORM num registro existente. `data` pode ser uma entidade (buscar, alterar e
 * salvar), e aí traz wrappers que o `assign` não aceita:
 *
 * - `Collection` não carregada: o `assign` a itera e lança `not initialized`. Não carregada quer dizer "não informada",
 *   como `undefined`, então sai de `data`. A exceção é a que tem alterações pendentes (`add` sem carregar) e pertence a
 *   outra instância: ignorá-la perderia as alterações em silêncio, então ela fica e o erro do Mikro ORM aparece. Na
 *   própria instância de `entity`, o `flush` já persiste essas alterações.
 * - `ScalarReference`: o `assign` espera o valor puro. Não carregada, sai de `data`; carregada, o valor é escrito no
 *   wrapper que `entity` já tem, que atribuir o valor puro descartaria.
 * - Lado inverso de um `1:1` que já aponta para o mesmo registro: sai de `data`. Se a instância é de outro
 *   EntityManager, o Mikro ORM a trata como uma troca e desvincula a "antiga", gravando `null` na FK do outro lado.
 */
export function resolveAssignableData(entity: object, data: Record<string, unknown>): Record<string, unknown> {
    const current = entity as Record<string, unknown>;
    const properties = helper(entity).__meta.properties as Record<string, EntityProperty | undefined>;
    const assignable: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(data)) {
        if (Collection.isCollection(value) && !value.isInitialized()) {
            if (value === current[key] || !value.isDirty()) continue;
        }

        if (ScalarReference.isScalarReference(value)) {
            const target = current[key];

            if (!value.isInitialized() || value === target) continue;

            if (ScalarReference.isScalarReference(target)) {
                target.set(value.unwrap());
            } else {
                assignable[key] = value.unwrap();
            }

            continue;
        }

        const prop = properties[key];

        if (prop?.kind === ReferenceKind.ONE_TO_ONE && !prop.owner && isSameRecord(value, current[key])) continue;

        assignable[key] = value;
    }

    return assignable;
}

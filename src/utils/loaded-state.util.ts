import { Collection, EntityMetadata, helper, Primary, SqlEntityManager } from "@mikro-orm/sql";

/** A entidade já carregada (não só referenciada) com essa PK em `em`. */
export function loadedEntity(
    em: SqlEntityManager,
    meta: EntityMetadata<any>,
    pk: unknown,
    schema?: string,
): object | undefined {
    const entity = em.getUnitOfWork(false).getById<object>(meta.class, pk as Primary<object>, schema);

    return entity && helper(entity).__initialized ? entity : undefined;
}

/** As propriedades com coluna que `entity` tem carregadas (inclusive FKs, embeddables e colunas lazy). */
export function loadedFields(entity: object): string[] {
    const { __meta: meta, __originalEntityData: snapshot = {}, __loadedProperties: loaded } = helper(entity);
    const fields = new Set<string>();

    for (const prop of meta.props) {
        const hasColumn = prop.persist !== false && !!prop.fieldNames?.length;

        if (!prop.formula && !hasColumn) continue;
        if (!(prop.name in snapshot) && !loaded.has(prop.name)) continue;

        let root = prop;

        while (root.embedded) root = meta.properties[root.embedded[0]]!;

        fields.add(root.name);
    }

    return [...fields];
}

/** Se `written`, a mesma entidade em outro EntityManager, tem um valor diferente em algum campo carregado em `entity`. */
export function isStale(em: SqlEntityManager, entity: object, written: object): boolean {
    const { __meta: meta, __originalEntityData: mine = {} } = helper(entity);
    const theirs = helper(written).__originalEntityData ?? {};
    const diff = em.getComparator().diffEntities(meta.class, mine, theirs);

    return Object.keys(diff).some(key => key in mine && key in theirs);
}

/** As coleções carregadas nas duas instâncias da mesma entidade, mas com itens diferentes. */
export function staleCollections(entity: object, written: object): string[] {
    const itemsOf = (target: object, name: string): string | undefined => {
        const collection = (target as Record<string, unknown>)[name];

        if (!Collection.isCollection(collection) || !collection.isInitialized()) return undefined;

        return JSON.stringify(
            collection
                .getItems()
                .map(item => String(helper(item).getSerializedPrimaryKey()))
                .sort((a, b) => a.localeCompare(b)),
        );
    };

    const names: string[] = [];

    for (const { name } of helper(entity).__meta.relations) {
        const mine = itemsOf(entity, name);
        const theirs = itemsOf(written, name);

        if (mine !== undefined && theirs !== undefined && mine !== theirs) names.push(name);
    }

    return names;
}

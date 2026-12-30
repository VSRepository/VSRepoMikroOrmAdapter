import { EntityMetadata, FilterOptions, QueryHelper, SqlEntityManager } from "@mikro-orm/sql";
import { MikroOrmReadOptions } from "../resolvers/read-options.resolver.js";
import { RelationLoad } from "../types/relation-load.type.js";

/**
 * As relations de `read`, todas para carregar à parte, com os filtros globais ativos delas somados ao filtro de cada uma.
 */
export async function relationsWithGlobalFilters(
    em: SqlEntityManager<any>,
    meta: EntityMetadata<any>,
    { populate = [], relationLoads = [] }: Pick<MikroOrmReadOptions, "populate" | "relationLoads">,
    filters?: FilterOptions,
): Promise<RelationLoad[]> {
    const result: RelationLoad[] = [];

    for (const path of new Set(populate.map(name => name.split(".")[0]!))) {
        const prop = meta.properties[path];

        if (!prop?.targetMeta) continue;

        const load = relationLoads.find(({ path: own }) => own === path);
        const active = QueryHelper.mergePropertyFilters(prop.filters, filters);
        const own = await em.applyFilters(prop.targetMeta.class, {}, active, "read");
        const relations = await relationsWithGlobalFilters(
            em,
            prop.targetMeta,
            {
                populate: populate.filter(name => name.startsWith(`${path}.`)).map(name => name.slice(path.length + 1)),
                relationLoads: load?.relations,
            },
            active,
        );
        const conditions = [load?.where, own].filter(item => item && Reflect.ownKeys(item).length > 0);

        result.push({ ...load, path, relations, ...(conditions.length > 0 && { where: { $and: conditions } }) });
    }

    return result;
}

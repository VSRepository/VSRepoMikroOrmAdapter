import { EntityMetadata, FilterOptions, QueryHelper, SqlEntityManager } from "@mikro-orm/sql";
import { MikroOrmReadOptions } from "../resolvers/read-options.resolver.js";

type Condition = Record<string, any>;

/** O `populateFilter` de `read` somado aos filtros globais ativos das relations que ele carrega. */
export async function relationsFilter(
    em: SqlEntityManager<any>,
    meta: EntityMetadata<any>,
    { populate = [], populateFilter }: Pick<MikroOrmReadOptions, "populate" | "populateFilter">,
    filters?: FilterOptions,
): Promise<Condition | undefined> {
    const result: Condition = { ...populateFilter };

    for (const name of new Set(populate.map(path => path.split(".")[0]!))) {
        const prop = meta.properties[name];

        if (!prop?.targetMeta) continue;

        const active = QueryHelper.mergePropertyFilters(prop.filters, filters);
        const own = await em.applyFilters(prop.targetMeta.class, {}, active, "read");
        const nested = await relationsFilter(
            em,
            prop.targetMeta,
            {
                populate: populate.filter(path => path.startsWith(`${name}.`)).map(path => path.slice(name.length + 1)),
                populateFilter: result[name],
            },
            active,
        );
        const conditions = own && Object.keys(own).length > 0 ? [...(nested?.$and ?? []), own] : nested?.$and;
        const filter = { ...nested, ...(conditions && { $and: conditions }) };

        if (Object.keys(filter).length > 0) result[name] = filter;
    }

    return Object.keys(result).length > 0 ? result : undefined;
}

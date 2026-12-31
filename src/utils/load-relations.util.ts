import {
    EntityMetadata,
    EntityName,
    EntityProperty,
    helper,
    ReferenceKind,
    SqlEntityManager,
    Utils,
} from "@mikro-orm/sql";
import { RelationLoad } from "../types/relation-load.type.js";

type Em = SqlEntityManager<any>;
type Condition = Record<string, any>;

/** As opções do `find` do Mikro ORM, mais as relations a carregar à parte. */
export interface FindWithRelationsOptions extends Record<string, unknown> {
    populate?: string[];
    fields?: string[];
    relationLoads?: RelationLoad[];
}

/** As opções do `find` que também valem para as relations. */
const INHERITED_OPTIONS = ["filters", "schema", "logging", "connectionType", "refresh", "lockMode"] as const;

function isUnder(path: string, parent: string): boolean {
    return path === parent || path.startsWith(`${parent}.`);
}

/** Os caminhos dentro de `parent`, relativos a ele. */
function pathsWithin(paths: string[], parent: string): string[] {
    return paths.filter(path => path.startsWith(`${parent}.`)).map(path => path.slice(parent.length + 1));
}

/** Os caminhos que nenhuma das `loads` carrega. */
function pathsOutside(paths: string[], loads: RelationLoad[]): string[] {
    return paths.filter(path => !loads.some(load => isUnder(path, load.path)));
}

function propertyAt(meta: EntityMetadata<any>, path: string): EntityProperty | undefined {
    const [name, ...rest] = path.split(".");
    const property = meta.properties[name!];

    return rest.length > 0 && property?.targetMeta ? propertyAt(property.targetMeta, rest.join(".")) : property;
}

function isToOne(property: EntityProperty | undefined): boolean {
    return property?.kind === ReferenceKind.MANY_TO_ONE || property?.kind === ReferenceKind.ONE_TO_ONE;
}

/** Se `loads` filtra alguma to-one, em qualquer nível. */
function filtersToOne(loads: RelationLoad[], meta: EntityMetadata<any>): boolean {
    return loads.some(({ path, where, relations }) => {
        const property = propertyAt(meta, path);

        return (
            (!!where && isToOne(property)) || (!!property?.targetMeta && filtersToOne(relations, property.targetMeta))
        );
    });
}

/**
 * As `loads` na ordem de carga. O filtro de uma to-one não vale para um registro que o EntityManager já tem, então elas
 * vêm primeiro, e as relations sem opções, que poderiam carregar o mesmo registro antes, entram no fim da lista.
 *
 * Quando os pais são paginados (`isPaginated`), as sem opções que levam a uma to-many também entram: na mesma query, o Mikro
 * ORM aplicaria o limite dos pais às relations m:n deles. As demais continuam no `JOIN` da query dos pais.
 */
function sortLoads(
    loads: RelationLoad[],
    populate: string[],
    meta: EntityMetadata<any>,
    isPaginated = false,
): RelationLoad[] {
    const isFiltered = filtersToOne(loads, meta);

    if (!isPaginated && !isFiltered) return loads;

    const isFilteredToOne = ({ path, where }: RelationLoad) => !!where && isToOne(propertyAt(meta, path));
    const leadsToMany = (path: string) =>
        populate.some(other => isUnder(other, path) && !isToOne(propertyAt(meta, other)));
    const others = pathsOutside(populate, loads).filter(
        path =>
            !path.includes(".") &&
            propertyAt(meta, path)?.kind !== ReferenceKind.EMBEDDED &&
            (isFiltered || leadsToMany(path)),
    );

    return [
        ...loads.filter(isFilteredToOne),
        ...loads.filter(load => !isFilteredToOne(load)),
        ...others.map(path => ({ path, relations: [] })),
    ];
}

/** Os campos da própria entidade em `fields`, sem os das relations de `loads`, mas com as FKs que elas usam. */
function ownFields(fields: string[], loads: RelationLoad[], meta: EntityMetadata<any>): string[] {
    const references = loads.map(load => load.path).filter(path => isToOne(propertyAt(meta, path)));
    const own = [...pathsOutside(fields, loads), ...references];

    // Sem nenhum campo, o Mikro ORM traria todos.
    return own.length > 0 ? own : [...meta.primaryKeys];
}

/** Os registros já carregados na relation `path` de `rows`. */
function itemsAt(rows: object[], path: string): object[] {
    let current: any[] = rows;

    for (const name of path.split(".")) {
        current = current
            .flatMap(row => (Utils.isCollection(row[name]) ? row[name].getItems(false) : (row[name] ?? [])))
            .map(item => (typeof item?.unwrap === "function" ? item.unwrap() : item));
    }

    return [...new Set(current)];
}

/**
 * Num 1:1 inverso, o Mikro ORM anula a relation que não bate com o filtro pelo setter, que anula também o lado dono, e o
 * próximo `flush` gravaria isso. Guarda o lado dono, e a função devolvida o restaura.
 */
function keepOwningSide(rows: object[], { kind, owner, name, mappedBy }: EntityProperty): (() => void) | undefined {
    if (kind !== ReferenceKind.ONE_TO_ONE || owner) return undefined;

    const kept = itemsAt(rows, name).map(item => [item, helper(item).__data[mappedBy]] as const);

    return () => {
        for (const [item, value] of kept) if (value !== undefined) helper(item).__data[mappedBy] = value;
    };
}

/** `{ a: { b: value } }` para o caminho `a.b`. */
function nestAt(path: string, value: unknown): Condition {
    return path.split(".").reduceRight((nested, name) => ({ [name]: nested }), value) as Condition;
}

/**
 * Carrega em `rows` as relations de `loads`, uma por vez e um nível por vez.
 *
 * Num `find` só, o Mikro ORM junta tudo: o filtro da carga de uma relation divide a chave (e às vezes o `JOIN`) com o
 * filtro que seleciona os pais, e a ordem de uma relation aninhada entra na query da relation pai. Com isso, filtros se
 * perdem, registros pais somem e a paginação conta errado.
 */
export async function loadRelations(
    em: Em,
    meta: EntityMetadata<any>,
    rows: object[],
    { populate = [], fields, relationLoads: loads = [], ...options }: FindWithRelationsOptions,
): Promise<void> {
    const inherited = Object.fromEntries(
        INHERITED_OPTIONS.filter(key => options[key] !== undefined).map(key => [key, options[key]]),
    );

    for (const { path, where, orderBy, limit, offset, relations: nested } of loads) {
        const property = propertyAt(meta, path);
        // Em uma herança, a relation pode ser de só algumas das classes.
        const owners = rows.filter(row => path.split(".")[0]! in helper(row).__meta.properties);

        if (!property?.targetMeta || owners.length === 0) continue;

        const childPaths = pathsWithin(populate, path);
        const relations = sortLoads(nested, childPaths, property.targetMeta, limit !== undefined);
        const restoreOwners = where && keepOwningSide(owners, property);
        const childFields = fields && pathsWithin(fields, path);

        await em.populate(
            owners as any[],
            [path, ...pathsOutside(childPaths, relations).map(child => `${path}.${child}`)] as any,
            {
                ...inherited,
                ...(childFields && {
                    fields: ownFields(childFields, relations, property.targetMeta).map(field => `${path}.${field}`),
                }),
                // Só o `populateFilter` deixa a to-one como `null` quando ela não bate, e em m:n só o `where` filtra sempre.
                // Dentro de dois `$and`, o Mikro ORM não confunde as relations do filtro com as que estão sendo carregadas.
                ...(where && {
                    [property.kind === ReferenceKind.MANY_TO_MANY ? "where" : "populateFilter"]: nestAt(path, {
                        $and: [{ $and: [where] }],
                    }),
                }),
                populateHints: { [path]: { orderBy, limit, offset } },
            } as any,
        );

        restoreOwners?.();

        if (relations.length > 0) {
            await loadRelations(em, property.targetMeta, itemsAt(owners, path), {
                ...options,
                populate: childPaths,
                fields: childFields,
                relationLoads: relations,
            });
        }
    }

    // O Mikro ORM só serializa as relations aninhadas que conhece a partir de cada registro.
    for (const row of rows) {
        helper(row).setSerializationContext({ populate: populate.map(field => ({ field })), fields } as any);
    }
}

/** `em.find` que carrega à parte as relations de `relationLoads` (ver `loadRelations`). */
export async function findWithRelations<Entity>(
    em: Em,
    entity: EntityName<any>,
    where: any,
    { relationLoads = [], ...options }: FindWithRelationsOptions,
): Promise<Entity[]> {
    if (relationLoads.length === 0) return (await em.find(entity, where, options as any)) as Entity[];

    // O mesmo que o Mikro ORM faz por dentro, mas com o fork aberto até as relations serem carregadas.
    if (options.disableIdentityMap ?? em.config.get("disableIdentityMap")) {
        const fork = em.fork({ keepTransactionContext: true });
        const rows = await findWithRelations<Entity>(fork, entity, where, {
            ...options,
            disableIdentityMap: false,
            relationLoads,
        });

        fork.clear();

        return rows;
    }

    const { populate = [], fields } = options;
    const meta = em.getMetadata().get<any>(entity);
    const loads = sortLoads(relationLoads, populate, meta);
    const rows = (await em.find(entity, where, {
        ...options,
        populate: pathsOutside(populate, loads),
        ...(fields && { fields: ownFields(fields, loads, meta) }),
    } as any)) as Entity[];

    await loadRelations(em, meta, rows as object[], { ...options, relationLoads: loads });

    return rows;
}

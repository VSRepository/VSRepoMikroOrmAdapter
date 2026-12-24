import { EntityMetadata, EntityProperty, ReferenceKind } from "@mikro-orm/sql";
import type { VSRepoEntityFields, VSRepoRelationField } from "vsrepo";

/**
 * Whether the property can be filtered or ordered by directly: a plain column, a formula, or a JSON/enum column.
 * Left out: properties that aren't persisted and have no formula, and the columns an inline embeddable is
 * flattened into (`address_street`), which are reached through the embedded property itself.
 */
const isQueryableScalar = (prop: EntityProperty) =>
    prop.kind === ReferenceKind.SCALAR && !prop.embedded && (prop.persist !== false || !!prop.formula);

/**
 * Relations to other entities. MikroORM lets every one of them be filtered by key (`{ posts: postId }`).
 *
 * Relations with `persist: false` are left out: they have no column nor pivot table of their own. Notably, for a
 * unidirectional `m:n` (only the owning side is declared) MikroORM adds a synthetic `m:n` with that flag to the
 * other entity, named `<Owner>_<property>__inverse` (e.g. `Tag_posts__inverse`), which isn't a field of the entity.
 */
const isEntityRelation = (prop: EntityProperty) =>
    prop.persist !== false &&
    (prop.kind === ReferenceKind.MANY_TO_ONE ||
        prop.kind === ReferenceKind.ONE_TO_ONE ||
        prop.kind === ReferenceKind.ONE_TO_MANY ||
        prop.kind === ReferenceKind.MANY_TO_MANY);

const isRelation = (prop: EntityProperty) => isEntityRelation(prop) || prop.kind === ReferenceKind.EMBEDDED;

function relationKind(prop: EntityProperty): VSRepoRelationField["kind"] {
    switch (prop.kind) {
        case ReferenceKind.MANY_TO_ONE:
        case ReferenceKind.ONE_TO_ONE:
            return "to-one";
        case ReferenceKind.ONE_TO_MANY:
        case ReferenceKind.MANY_TO_MANY:
            return "to-many";
        case ReferenceKind.EMBEDDED:
            // An array of embeddables has no clear cardinality semantics for the relation modifiers: don't check them.
            return prop.array ? undefined : "to-one";
        default:
            return undefined;
    }
}

/** Scalar fields of an entity or embeddable, without its relations. */
function scalarFieldsOf(meta: EntityMetadata): string[] {
    return Object.values(meta.properties)
        .filter(isQueryableScalar)
        .map(prop => prop.name);
}

/**
 * Describes the fields of an entity for `VSRepoAdapter.getEntityFields()`.
 *
 * `scalarFields` has no relation, not even the ones that MikroORM lets you filter by key (`findByAuthor(id)`):
 * those names are accepted because they are in `relations`. The `scalarFields()` of each relation, though, also
 * lists the relations of the related entity (embedded ones aside), since there's no other place to say that
 * `findByBookWithAuthor(id)` or `findByAuthorWithPosts(id)` are valid. Embedded properties are described as to-one
 * relations.
 */
export function describeEntityFields(meta: EntityMetadata): VSRepoEntityFields {
    const relations: Record<string, VSRepoRelationField> = {};

    for (const prop of Object.values(meta.properties)) {
        if (!isRelation(prop) || prop.embedded) continue;

        const target = prop.targetMeta;
        const kind = relationKind(prop);
        const relation: VSRepoRelationField = {};

        if (kind) relation.kind = kind;

        if (target) {
            // An embeddable has no repository, so it can't be referenced.
            if (isEntityRelation(prop)) relation.entityReference = target.class;

            relation.scalarFields = () => [
                ...scalarFieldsOf(target),
                ...Object.values(target.properties)
                    .filter(isEntityRelation)
                    .map(related => related.name),
            ];
        }

        relations[prop.name] = relation;
    }

    return { scalarFields: scalarFieldsOf(meta), relations };
}

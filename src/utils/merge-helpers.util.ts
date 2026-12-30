import {
    Collection,
    EntityManager,
    EntityMetadata,
    EntityProperty,
    Reference,
    ScalarReference,
    Utils,
    wrap,
} from "@mikro-orm/sql";
import type { CollectionLike, DeepPartial } from "vsrepo";
import { primaryKeyOf } from "./primary-key.util.js";

/*
 * Helpers for the `customFn` of `mergeConfig.fields` in `VSRepository.merge()`/`combine()`.
 *
 * VSRepository cannot construct Mikro ORM `Collection`, `Reference`, or entities, so
 * `CollectionLike`/`ReferenceLike` fields only accept `strategy: "custom"`. Each helper below returns a ready-to-use
 * `customFn` for these fields:
 *
 *     mergeConfig: {
 *         fields: {
 *             tags: { strategy: "custom", customFn: mergeCollection({ pk: "id" }) },
 *             author: { strategy: "custom", customFn: mergeReference() },
 *         },
 *     }
 *
 * All helpers are generic over the field type itself, which TypeScript infers from where the helper is used.
 */

type AnyCollection = Collection<any, any>;
type AnyReference = Reference<any>;

/** Item type of a `Collection` field (`any` when the field could not be inferred). */
type CollectionItemOf<F> = 0 extends 1 & F ? any : NonNullable<F> extends Collection<infer I, any> ? I : never;

/** Entity type referenced by a `Reference` field. */
type ReferenceEntityOf<F> = 0 extends 1 & F ? any : NonNullable<F> extends Reference<infer T> ? T : never;

/**
 * Creates the entity for a new item that did not previously exist in the collection/reference.
 *
 * @template T Entity type to create.
 */
type CreateEntityFn<T> = (data: DeepPartial<T>) => T;

/** Merges `source` into `target` and returns the resulting entity. */
type MergeEntityFn<T> = (target: T, source: DeepPartial<T>) => T;

/**
 * Options shared by helpers that may need to create entities from partial objects.
 *
 * @publicApi
 */
export interface CreateEntityOptions<T> {
    /**
     * How to create the entity from a partial object that does not match a record already loaded.
     *
     * By default, an object containing **only the primary key** becomes a reference to an existing record
     * (`em.getReference`), an object with the primary key of a record known by the EntityManager updates it
     * (`em.assign`), and every other object becomes a new entity (`em.create`) inserted by the next `flush`.
     * Use `create` to change this behavior (for example, `data => em.getReference(Tag, data.id)`) or when the
     * EntityManager cannot be discovered from the entity that contains the field.
     */
    create?: CreateEntityFn<T>;
}

/**
 * Options for {@link mergeCollection}.
 *
 * @publicApi
 */
export interface MergeCollectionOptions<F extends AnyCollection | null | undefined = any> extends CreateEntityOptions<
    CollectionItemOf<F>
> {
    /** Item field that identifies entries and matches collection items with items from `source`. */
    pk: keyof CollectionItemOf<F> & string;
    /**
     * How to merge two matched items. Receives the collection item and the `source` item, and may return another
     * instance (which then replaces the old item in the collection).
     *
     * By default, defined fields from `source` overwrite fields on the collection item.
     */
    mergeItem?: MergeEntityFn<CollectionItemOf<F>>;
}

/**
 * Options for {@link concatCollection}.
 *
 * @publicApi
 */
export interface ConcatCollectionOptions<F extends AnyCollection | null | undefined = any> extends CreateEntityOptions<
    CollectionItemOf<F>
> {
    /**
     * When provided, items from `source` whose `deduplicateBy` field already exists in the collection are ignored.
     * Without it, only the same instance is considered duplicated.
     */
    deduplicateBy?: keyof CollectionItemOf<F> & string;
}

/**
 * Options for {@link mergeReference}.
 *
 * @publicApi
 */
export interface MergeReferenceOptions<F extends AnyReference | null | undefined = any> extends CreateEntityOptions<
    ReferenceEntityOf<F>
> {
    /**
     * How to merge `source` into the currently referenced entity. By default, fields defined in `source` overwrite
     * fields on the entity.
     */
    mergeEntity?: MergeEntityFn<ReferenceEntityOf<F>>;
}

/**
 * Executes `target[key] = value` for every field in `source` that is not `undefined`. This follows the same
 * (`undefinedBehavior: "ignore"`) behavior as `VSRepository.merge`.
 */
function assignDefined<T>(target: T, source: DeepPartial<T>): T {
    for (const [key, value] of Object.entries(source as Record<string, unknown>)) {
        if (value !== undefined) {
            (target as Record<string, unknown>)[key] = value;
        }
    }

    return target;
}

function isCollectionLike(value: unknown): value is CollectionLike {
    return typeof value === "object" && value !== null && typeof (value as CollectionLike).getItems === "function";
}

/** Items from a collection `source`: an array or `CollectionLike`, whether initialized or not. */
function sourceItems<I>(source: unknown): DeepPartial<I>[] {
    if (source === null || source === undefined) return [];
    if (Array.isArray(source)) return source;

    if (isCollectionLike(source)) {
        // `false`: Mikro ORM's `Collection` throws when uninitialized, while this helper only needs its stored items.
        return (source as { getItems(check?: boolean): unknown[] }).getItems(false) as DeepPartial<I>[];
    }

    throw new TypeError("The source of a collection field must be an array or a collection.");
}

/**
 * A value of `field` that can be compared with `===`: two equal dates, custom type values, or relations are different
 * instances. Returns `undefined` when there is no value.
 */
function comparableKey(value: unknown, field: string, meta?: EntityMetadata, em?: EntityManager): unknown {
    const prop = (meta?.properties as Record<string, EntityProperty | undefined> | undefined)?.[field];
    let key = Reference.unwrapReference(value as object) as unknown;

    if (prop?.targetMeta && (Utils.isPlainObject(key) || Utils.isEntity(key))) {
        key = primaryKeyOf(key as object, prop.targetMeta);
    }

    if (key === undefined || key === null) return undefined;
    if (prop?.customType && em) key = prop.customType.convertToDatabaseValue(key, em.getPlatform(), {});

    // The hash doesn't tell other objects (e.g. an embeddable) apart.
    const hashable = key instanceof Date || Array.isArray(key) || Buffer.isBuffer(key);

    return hashable ? Utils.getPrimaryKeyHash(Utils.flatten([key as any], true) as any) : key;
}

/** `assignDefined` without the primary keys that `target` already has, which may be another representation of them. */
function assignMatched(meta: EntityMetadata | undefined, em: EntityManager | undefined): MergeEntityFn<object> {
    return (target, source) => {
        const values = { ...source } as Record<string, unknown>;

        for (const key of (meta?.primaryKeys ?? []) as string[]) {
            const current = comparableKey((target as Record<string, unknown>)[key], key, meta, em);

            if (current === comparableKey(values[key], key, meta, em)) delete values[key];
        }

        return assignDefined(target, values);
    };
}

/**
 * Creates the entity for `data`: a reference when it contains only the primary key, the record itself when the
 * EntityManager already knows it, or a new entity otherwise.
 */
function createEntity<T extends object>(
    em: EntityManager | undefined,
    meta: EntityMetadata<T> | undefined,
    data: DeepPartial<T>,
    create: CreateEntityFn<T> | undefined,
    where: string,
): T {
    if (Utils.isEntity(data)) return data as T;
    if (create) return create(data);

    if (!em || !meta) {
        throw new Error(
            `${where}: couldn't find the EntityManager to create the entity from a plain object. ` +
                "Pass the `create` option, or give an entity instance.",
        );
    }

    const pk = primaryKeyOf(data, meta);

    if (pk !== undefined && isOnlyPk(data as Record<string, unknown>, meta)) {
        return em.getReference(meta.class, pk as never) as T;
    }

    // `em.create` merges the data into a known entity without marking it as changed, so nothing would be written.
    const known = pk === undefined ? undefined : em.getUnitOfWork(false).getById<object>(meta.class, pk as never);

    if (known) return em.assign(known, data as never, { ignoreUndefined: true }) as T;

    return em.create(meta.class, data as never) as T;
}

/** The EntityManager and metadata for a managed entity, or `undefined` when the entity is unmanaged. */
function managedContext(entity: object | null | undefined): { em?: EntityManager; meta?: EntityMetadata } {
    if (!entity || !Utils.isEntity(entity)) return {};

    const helper = wrap(entity, true);

    return { em: helper.__em as EntityManager | undefined, meta: helper.__meta };
}

function requireCollection(target: unknown, where: string): AnyCollection {
    if (!Collection.isCollection(target)) {
        throw new TypeError(`${where}: the current value of the field is not a collection (got ${typeof target}).`);
    }

    return target;
}

function collectionItemFactory<F extends AnyCollection | null | undefined = any>(
    collection: AnyCollection,
    options: CreateEntityOptions<CollectionItemOf<F>>,
    where: string,
) {
    const { em } = managedContext(collection.owner);
    const meta = collection.property.targetMeta;

    return (data: DeepPartial<CollectionItemOf<F>>): CollectionItemOf<F> =>
        createEntity(em, meta, data, options.create, where);
}

/**
 * `customFn` for `Collection` fields, equivalent to VSRepository's `"to-many"` strategy: matches collection items
 * with `source` items by the `pk` field.
 *
 * - Matched items are merged (`mergeItem`, or by overwriting defined fields).
 * - Collection-only items are retained.
 * - Source-only items (or items without `pk`) are added and created as described in {@link CreateEntityOptions}.
 *
 * The collection must be loaded (request it in `relations`) because there are no items available to match when it
 * is unloaded. The collection is changed in place and returned, so the next `flush` persists only the difference.
 *
 * @publicApi
 */
export function mergeCollection<F extends AnyCollection | null | undefined = any>(options: MergeCollectionOptions<F>) {
    const where = "mergeCollection";

    return (target: F | undefined, source: DeepPartial<F>): F => {
        const collection = requireCollection(target, where);

        if (!collection.isInitialized()) {
            throw new Error(
                `${where}: the collection '${String(collection.property.name)}' is not loaded, so its items can't be ` +
                    "matched with the source. Load it with `relations`.",
            );
        }

        const toItem = collectionItemFactory<F>(collection, options, where);
        const { em } = managedContext(collection.owner);
        const meta = collection.property.targetMeta;
        const mergeItem = (options.mergeItem ?? assignMatched(meta, em)) as unknown as MergeEntityFn<object>;
        const keyOf = (item: Record<string, unknown>) => comparableKey(item[options.pk], options.pk, meta, em);

        const byPk = new Map<unknown, object>();

        for (const item of collection.getItems() as Record<string, unknown>[]) {
            const key = keyOf(item);

            if (key !== undefined) byPk.set(key, item);
        }

        for (const incoming of sourceItems<CollectionItemOf<F>>(source) as Record<string, unknown>[]) {
            const key = keyOf(incoming);
            const current = key === undefined ? undefined : byPk.get(key);

            if (!current) {
                const created = toItem(incoming as DeepPartial<CollectionItemOf<F>>) as object;

                collection.add(created);

                if (key !== undefined) byPk.set(key, created);

                continue;
            }

            if (current === incoming) continue;

            const merged = mergeItem(current, incoming as DeepPartial<object>);

            if (merged !== current) {
                collection.remove(current);
                collection.add(merged);
                byPk.set(key, merged);
            }
        }

        return target as F;
    };
}

/**
 * `customFn` for `Collection` fields, equivalent to the `"concat"` strategy: adds items from `source` to the
 * collection without removing any items. Duplicate items (the same instance or the same `deduplicateBy`) are ignored.
 *
 * It does not require the collection to be loaded: `Collection.add` works without items, and `flush` persists only
 * what was added (with `deduplicateBy`, only loaded items are checked).
 *
 * @publicApi
 */
export function concatCollection<F extends AnyCollection | null | undefined = any>(
    options: ConcatCollectionOptions<F> = {},
) {
    const where = "concatCollection";

    return (target: F | undefined, source: DeepPartial<F>): F => {
        const collection = requireCollection(target, where);
        const toItem = collectionItemFactory<F>(collection, options, where);
        const field = options.deduplicateBy;
        const { em } = managedContext(collection.owner);
        const keyOf = (item: Record<string, unknown>) =>
            field ? comparableKey(item[field], field, collection.property.targetMeta, em) : undefined;

        const known = new Set<unknown>();

        if (field) {
            for (const item of collection.getItems(false) as Record<string, unknown>[]) known.add(keyOf(item));
        }

        for (const incoming of sourceItems<CollectionItemOf<F>>(source) as Record<string, unknown>[]) {
            const key = keyOf(incoming);

            if (key !== undefined) {
                if (known.has(key)) continue;

                known.add(key);
            }

            collection.add(toItem(incoming as DeepPartial<CollectionItemOf<F>>) as object);
        }

        return target as F;
    };
}

/**
 * `customFn` for `Collection` fields that replaces every collection item with items from `source`
 * (`Collection.set`). Removed items are only detached from the collection; `orphanRemoval` removes them.
 *
 * A `source` collection that is not loaded has unknown items, so the current ones are kept.
 *
 * @publicApi
 */
export function replaceCollection<F extends AnyCollection | null | undefined = any>(
    options: CreateEntityOptions<CollectionItemOf<F>> = {},
) {
    const where = "replaceCollection";

    return (target: F | undefined, source: DeepPartial<F>): F => {
        const collection = requireCollection(target, where);
        const toItem = collectionItemFactory<F>(collection, options, where);

        if (Collection.isCollection(source) && !source.isInitialized()) {
            if (!source.isDirty()) return target as F;

            throw new Error(
                `${where}: the source collection '${String(collection.property.name)}' has pending changes but is not ` +
                    "loaded, so its items are unknown. Load it with `relations`.",
            );
        }

        collection.set(
            sourceItems<CollectionItemOf<F>>(source).map(item => toItem(item as DeepPartial<CollectionItemOf<F>>)),
        );

        return target as F;
    };
}

/** Resolves `source` to an existing entity or `Reference`, or to `undefined` if it is a partial object. */
function referenceOfSource<T extends object>(source: unknown): Reference<T> | undefined {
    if (Reference.isReference(source)) return source as Reference<T>;
    if (Utils.isEntity(source)) return Reference.create(source as T) as unknown as Reference<T>;

    return undefined;
}

/** Whether `data` points to the same entity as `entity`: none of its primary keys differs from the entity's keys. */
function pointsToSameEntity(entity: object, data: Record<string, unknown>, meta: EntityMetadata): boolean {
    const { em } = managedContext(entity);

    return (meta.primaryKeys as string[]).every(key => {
        const value = comparableKey(data[key], key, meta, em);

        return value === undefined || value === comparableKey((entity as Record<string, unknown>)[key], key, meta, em);
    });
}

/** Whether `data` contains only the entity's complete primary key and no other defined fields. */
function isOnlyPk(data: Record<string, unknown>, meta: EntityMetadata): boolean {
    const pkNames = meta.primaryKeys as string[];
    const keys = Object.keys(data).filter(key => data[key] !== undefined);

    return (
        keys.length > 0 &&
        keys.every(key => pkNames.includes(key)) &&
        meta.getPrimaryProps().every(prop => {
            const value = data[prop.name];

            if (value === undefined || value === null) return false;

            // A key that is a relation may come as an object, which must also have only its key.
            return !prop.targetMeta || !Utils.isPlainObject(value) || isOnlyPk(value as any, prop.targetMeta);
        })
    );
}

/**
 * `customFn` for `Reference` fields (`Ref<Entity>`), equivalent to VSRepository's `"to-one"` strategy.
 *
 * - If `source` is already a `Reference` or entity, it replaces the current reference.
 * - If `source` is a partial object that points to the same entity (matching primary key, or no primary key), its
 *   defined fields are merged into the referenced entity (`mergeEntity`) and the reference is retained.
 * - If `source` is a partial object for another entity, it becomes a new reference created as described in
 *   {@link CreateEntityOptions}.
 *
 * Merging into the referenced entity modifies an entity that may not be loaded yet (possibly containing only its
 * primary key). Load it in `relations` when merged fields depend on the entity's current values.
 *
 * @publicApi
 */
export function mergeReference<F extends AnyReference | null | undefined = any>(
    options: MergeReferenceOptions<F> = {},
) {
    const where = "mergeReference";

    return (target: F | undefined, source: DeepPartial<F>): F => {
        const replacement = referenceOfSource<ReferenceEntityOf<F>>(source);

        if (replacement) return replacement as unknown as F;

        const data = source as Record<string, unknown>;
        const current = target ? (target as AnyReference).unwrap() : undefined;
        const { em, meta } = managedContext(current);

        if (current && meta && pointsToSameEntity(current, data, meta)) {
            const mergeEntity = (options.mergeEntity ?? assignMatched(meta, em)) as unknown as MergeEntityFn<object>;
            const merged = mergeEntity(current, data as DeepPartial<object>);

            return (merged === current ? target : Reference.create(merged as object)) as unknown as F;
        }

        const entity = createEntity(em, meta, data as DeepPartial<object>, options.create as never, where);

        return Reference.create(entity) as unknown as F;
    };
}

/**
 * `customFn` for `Reference` fields (`Ref<Entity>`) that replaces the current reference with `source`: a
 * `Reference`, an entity, or a partial object (which becomes a reference as described in
 * {@link CreateEntityOptions}). If `source` already points to the referenced entity, the current reference is retained.
 *
 * @publicApi
 */
export function replaceReference<F extends AnyReference | null | undefined = any>(
    options: CreateEntityOptions<ReferenceEntityOf<F>> = {},
) {
    const where = "replaceReference";

    return (target: F | undefined, source: DeepPartial<F>): F => {
        const replacement = referenceOfSource<ReferenceEntityOf<F>>(source);

        if (replacement) return replacement as unknown as F;

        const data = source as Record<string, unknown>;
        const current = target ? (target as AnyReference).unwrap() : undefined;
        const { em, meta } = managedContext(current);

        if (current && meta && isOnlyPk(data, meta) && pointsToSameEntity(current, data, meta)) return target as F;

        const entity = createEntity(em, meta, data as DeepPartial<object>, options.create as never, where);

        return Reference.create(entity) as unknown as F;
    };
}

/**
 * `customFn` for `ScalarReference` fields (`ScalarRef<V>`, `lazy` columns with `ref: true`): writes the value from
 * `source` (the value itself or another `ScalarReference`) into the current wrapper instead of replacing the wrapper
 * with the raw value, which would lose lazy loading. A `source` wrapper that is not loaded has an unknown value, so the
 * current one is kept.
 *
 * @publicApi
 */
export function replaceScalarReference<F extends ScalarReference<any> | null | undefined = any>() {
    return (target: F | undefined, source: DeepPartial<F>): F => {
        if (ScalarReference.isScalarReference(source) && !source.isInitialized()) return target as F;

        const value = ScalarReference.isScalarReference(source) ? source.unwrap() : source;

        if (target) {
            (target as ScalarReference<unknown>).set(value);

            return target;
        }

        return new ScalarReference(value) as F;
    };
}

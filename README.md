<div align="center">
  <img src="https://res.cloudinary.com/ddbfifdxd/image/upload/w_200,q_auto,f_auto/v1786386427/VS_logo_TextoAbaixo_yev4tq.png" alt="VSRepository Logo" width="200"/>

  <p style="margin-top: 12px;">
    <img src="https://img.shields.io/npm/v/@vsrepo/mikro-orm-adapter?style=flat-square" alt="npm version"/>
    <img src="https://img.shields.io/npm/l/@vsrepo/mikro-orm-adapter?style=flat-square" alt="npm license"/>
    <img src="https://img.shields.io/npm/dt/@vsrepo/mikro-orm-adapter?style=flat-square" alt="npm downloads"/>
    <img src="https://img.shields.io/badge/inspired%20by-Spring%20Data%20JPA-E6DB33F?style=flat-square" alt="inspired by Spring Data JPA"/>
  </p>
</div>

# VSRepoMikroOrmAdapter

🇧🇷 [Ler em português](./README.pt-BR.md)

> 🚧 **In development.** This is the initial version of `@vsrepo/mikro-orm-adapter`, targeting [VSRepository v3](https://github.com/VSRepository/VSRepository), which is also in development. The API may still change.

`VSRepoAdapter` implementation for [VSRepository v3](https://github.com/VSRepository/VSRepository) backed by [Mikro ORM 7](https://mikro-orm.io/) (SQL drivers). It translates every `VSRepository` operation into Mikro ORM calls (`EntityManager`, native queries and the query builder), resolving `VSRepoWhere`, `Ordering`, `Pagination`, `select`, `relations` and `relationsOptions` through dedicated parsers, mapping Mikro ORM and driver errors to `VSRepoAdapterError`, and exporting helpers to merge `Collection`/`Reference` fields.

---

## Table of contents

- [Installation](#installation)
- [Basic usage](#basic-usage)
- [Constructor config](#constructor-config)
- [Global config](#global-config)
- [Reading](#reading)
    - [`where`](#where)
    - [`select` and `relations`](#select-and-relations)
    - [`relationsOptions`](#relationsoptions)
    - [Soft delete in loaded relations](#soft-delete-in-loaded-relations)
    - [Order and pagination](#order-and-pagination)
    - [Validation of dynamic methods](#validation-of-dynamic-methods)
- [Writing](#writing)
    - [How each write method works](#how-each-write-method-works)
    - [Assigning collections on update](#assigning-collections-on-update)
    - [Merging `Collection` and `Reference` fields](#merging-collection-and-reference-fields)
- [Atomic and aggregation methods](#atomic-and-aggregation-methods)
- [Provider-specific limitations](#provider-specific-limitations)
- [Transactions](#transactions)
    - [Nested transactions](#nested-transactions)
    - [Starting a transaction without an adapter instance (`execInTransaction`)](#starting-a-transaction-without-an-adapter-instance-execintransaction)
    - [Working outside of the active transaction (`detachDbClient`)](#working-outside-of-the-active-transaction-detachdbclient)
    - [Locks in `updateManyReturning` and `deleteManyReturning`](#locks-in-updatemanyreturning-and-deletemanyreturning)
- [`adapterOptions`](#adapteroptions)
- [Errors](#errors)
- [Logging](#logging)
- [Requirements](#requirements)
- [Contributing](#contributing)
- [Security](#security)

---

## Installation

```bash
npm install vsrepo@dev @mikro-orm/core @mikro-orm/postgresql @vsrepo/mikro-orm-adapter@dev
```

Replace `@mikro-orm/postgresql` with the driver of your database. The adapter has `@mikro-orm/sql` as a peer dependency, which every SQL driver already brings. While VSRepository v3 is in development, install `vsrepo` and `@vsrepo/mikro-orm-adapter` with the `dev` tag.

## Basic usage

```typescript
import { VSRepository, VSLogLevel } from "vsrepo";
import { MikroOrmAdapter, MikroOrmTypes } from "@vsrepo/mikro-orm-adapter";
import { orm } from "./orm";
import { User } from "./user.entity";

class UserRepository extends VSRepository<User, number, MikroOrmTypes> {
    constructor() {
        super({
            adapter: new MikroOrmAdapter(orm.em, {
                entity: User,
            }),
        });
    }
}

const userRepository = new UserRepository();

const user = await userRepository.get(1, { relations: { posts: true } }); // by primary key
```

- `MikroOrmAdapter` is an alias of `VSRepoMikroOrmAdapter`.
- The primary key is read from the entity metadata, so there's no `pkName` option.
- The adapter resolves `em.getContext()` on every call, so with a `RequestContext` (or any context set up through `em.fork()` in an `AsyncLocalStorage`) each call uses the EntityManager of the current request. A `db` passed in a method's `options` always wins over it (see [Transactions](#transactions)).
- `MikroOrmTypes<Em>` ties `VSRepository`'s `getDbClient()`/`transaction()` return types to your `SqlEntityManager` (by default, Mikro ORM's `SqlEntityManager`). Pass your driver's one to get its specific API: `MikroOrmTypes<PostgreSqlEntityManager>`.

## Constructor config

```typescript
new MikroOrmAdapter(em, {
    entity: User, // required — the entity class, name or schema handled by the adapter
    provider: "postgresql", // optional — detected from the EntityManager's platform when omitted
    escapeLikeWildcards: false, // optional — default: false
    manyReturningLockMode: LockMode.PESSIMISTIC_WRITE, // optional — default: PESSIMISTIC_WRITE
    logLevel: VSLogLevel.WARN, // optional — default: VSLogLevel.WARN
    contextName: "analytics", // optional — default: the default context
});
```

At construction, the adapter reads the entity metadata and resolves the database provider:

- an `entity` that Mikro ORM doesn't know (not discovered) throws Mikro ORM's own `MetadataError`;
- the provider comes from `provider` when set; otherwise it's detected from the platform of the `EntityManager` (`postgresql`, `mysql`, `sqlite`, `mssql` or `oracledb`, including MariaDB, libSQL, SQL.js and PGlite). If the platform isn't recognized (e.g. a custom platform), construction throws `NOT_SUPPORTED` — set `provider` explicitly in that case;
- an invalid `provider` throws `INVALID_ADAPTER_CONFIG`;
- an entity with a composite primary key throws `NOT_SUPPORTED` (see [Composite primary keys](#composite-primary-keys)).

| Option                  | What it does                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `escapeLikeWildcards`   | Escapes `%`, `_` and the escape character itself, `\` (on SQL Server, `[` instead of `\`), in the value of `contains`, `startsWith` and `endsWith`, so they are compared literally (`contains: "100%"` only finds texts with the `%` character). `like` is never escaped; for it, use the exported `escapeLikePattern` helper (on SQL Server, `escapeLikePattern(value, "mssql")`). See [limitations](#provider-specific-limitations). |
| `manyReturningLockMode` | Lock mode of the query that selects the rows in `updateManyReturning`, `deleteManyReturning` and the numeric `*ManyReturning` methods. See [Locks](#locks-in-updatemanyreturning-and-deletemanyreturning). `LockMode.OPTIMISTIC` isn't accepted.                                                                                                                                                                                       |
| `logLevel`              | Minimum log level of the adapter's `VSLogger`. See [Logging](#logging).                                                                                                                                                                                                                                                                                                                                                                |
| `contextName`           | Context the adapter belongs to, for applications with more than one database. It selects the [global config](#global-config) and is the default `contextName` of the repository (see [Contexts](https://github.com/VSRepository/VSRepository/blob/main/docs/base-methods.md#contexts)).                                                                                                                                                |

### Composite primary keys

The adapter **doesn't support entities with a composite primary key**, including a primary key that is a foreign key to one of them: construction throws `NOT_SUPPORTED`. Give the entity a primary key of its own and a unique constraint on the columns:

```typescript
@Entity()
@Unique({ properties: ["user", "team"] })
class Membership {
    @PrimaryKey()
    id!: number;

    @ManyToOne(() => User)
    user!: User;

    @ManyToOne(() => Team)
    team!: Team;
}
```

This is about the entity given to the adapter. Many-to-many relations whose pivot table is managed by Mikro ORM keep working, even though that table has a composite key.

## Global config

`provider`, `escapeLikeWildcards`, `manyReturningLockMode` and `logLevel` can be set once for every adapter, through the static `setGlobalConfig`:

```typescript
import { LockMode } from "@mikro-orm/core";
import { VSLogLevel } from "vsrepo";
import { MikroOrmAdapter } from "@vsrepo/mikro-orm-adapter";

MikroOrmAdapter.setGlobalConfig({ logLevel: VSLogLevel.INFO, manyReturningLockMode: LockMode.NONE });
```

- It only affects adapters created **after** the call, so call it before instantiating your repositories.
- Each call **replaces** the previous global config.
- A value set in an adapter's own config always wins over the global one.
- The optional second argument is the name of a context: `setGlobalConfig(config, "analytics")` only applies to the adapters with `contextName: "analytics"`, which don't inherit anything from the default context.

## Reading

### `where`

The adapter translates `VSRepoWhere` into a Mikro ORM filter. All the operators of `vsrepo` are supported, plus the relation filters `_some`, `_every`, `_none`, `_with` and `_without`.

```typescript
await userRepository.find({
    name: { startsWith: "ma", ignoreCase: true },
    posts: { _some: { published: true } },
});
```

- `ignoreCase` applies to every text operator, comparing `lower(column)` with `lower(?)`, so it works in every database.

### `select` and `relations`

`select` becomes Mikro ORM's `fields`, and `relations` becomes `populate`:

```typescript
const user = await userRepository.get(1, {
    relations: { posts: { comments: true } }, // loads posts and, inside them, comments
});

const names = await userRepository.find({}, { select: { id: true, name: true, posts: { title: true } } });
```

- When `select` is provided, `relations` is ignored.
- A relation with `true` in `select` brings all of its scalar fields, and with a nested `select` only the selected ones.
- Mikro ORM always brings the primary key, even if it isn't selected.

### `relationsOptions`

`relations` (or `select`) decides **which** relations are loaded; `relationsOptions` decides **which records** of them come back. Each key is a relation and accepts `where`, `order` and `pagination` (the last two only on to-many relations), plus a nested `relationsOptions`:

```typescript
const user = await userRepository.get(1, {
    relations: { posts: { comments: true } },
    relationsOptions: {
        posts: {
            where: { published: true },
            order: { createdAt: "desc" },
            pagination: { limit: 10 },
            relationsOptions: { comments: { pagination: { limit: 5 } } },
        },
    },
});
```

A relation with options is loaded by its own `em.populate`, after its parents:

| `relationsOptions`        | Mikro ORM                                                                                |
| ------------------------- | ---------------------------------------------------------------------------------------- |
| `where`                   | `populateFilter`, or `where` in a many-to-many (same operators as the top-level `where`) |
| `order`                   | `populateHints.orderBy`                                                                  |
| `pagination`              | `populateHints.limit`/`offset`, applied **per parent record**                            |
| nested `relationsOptions` | another `em.populate`, on the records of the relation                                    |

Things to know:

- `where` filters the **loaded** records, not the parent ones: every parent still comes back, with only the matching related records. To filter the parents by their relations, use `_some`/`_every`/`_none` in the top-level `where`.
- Because each relation with options is loaded on its own, the options of one never affect the others: a nested `where`, `order` or `pagination` doesn't remove, reorder or limit its parents.
- The options of a relation that isn't being loaded are ignored: `relationsOptions` configures a relation, it doesn't load it.

- Mikro ORM doesn't filter again a relation that the same `EntityManager` has already loaded: a second call with another `where` returns the records of the first one. To load it again, pass `adapterOptions: { refresh: true }` (it discards changes that haven't been flushed) or `{ disableIdentityMap: true }`, or use another fork.

### Soft delete in loaded relations

The `see` of `relationsConfig` and `relationsOptions` (see [Soft-delete in loaded relations](https://github.com/VSRepository/VSRepository/blob/main/docs/base-methods.md#soft-delete-in-loaded-relations)) reaches the adapter as the `where` of the relation, so everything above applies to it, including the relations that the same `EntityManager` has already loaded.

- A soft-deleted to-one relation is loaded as `null` and its parent is still returned. Saving the loaded entity with the same `EntityManager` doesn't unlink the hidden records, neither in to-one nor in to-many relations.
- **With another `EntityManager`, it does.** Saving a copy that has the relation as `null` (e.g. a record sent to the client as JSON and received back in another request) unlinks the hidden record, or deletes it with `orphanRemoval`. Leave the relation out of the data, or load it with `see: "all"` before editing.
- Assigning a list to a collection replaces it (see [Assigning collections on update](#assigning-collections-on-update)). If the collection hadn't been loaded by the same `EntityManager`, the hidden records that aren't in the list are unlinked too (or deleted, with `orphanRemoval`).
- To change a relation without losing the hidden records, see [Saving records with hidden relations](https://github.com/VSRepository/VSRepository/blob/main/docs/base-methods.md#saving-records-with-hidden-relations). When merging a `Collection`, use [`mergeCollection`](#merging-collection-and-reference-fields); after loading it with `see: "all"`, remove items with `collection.remove(item)`.

An entity is identified by its class, even when the adapter receives its name or schema. Embedded properties have no repository, so `see` can't be applied to them.

### Order and pagination

`order` and `pagination` (`limit`/`offset`) are translated to `orderBy`, `limit` and `offset`. SQLite and MySQL/MariaDB don't accept an `OFFSET` without a `LIMIT`, so the adapter adds an unbounded `limit` there when only `offset` is given.

### Validation of dynamic methods

The adapter implements `getEntityFields()`, so `VSRepository` can check, when it resolves the dynamic methods, that the fields in their names exist (see `validateDynamicMethods` in `vsrepo`). It is built from MikroORM's metadata:

- `scalarFields`: columns, enums, JSON and formulas. Properties with `persist: false` and no formula, and the columns an embeddable is flattened into (`address_street`), are left out.
- `relations`: `m:1` and `1:1` are to-one; `1:m` and `m:n` are to-many. **Embedded properties are described as to-one relations** (`findByAddressWithCity`), except arrays of embeddables, whose cardinality isn't checked. Relations with `persist: false` are left out.
- A to-one relation isn't in `scalarFields`, but MikroORM lets you filter it directly by key, so `findByAuthor(authorId)` is valid (the name is accepted because it is a relation). MikroORM does the same for collections (`{ posts: postId }`, `{ tags: [id1, id2] }`) and for the inverse side of a `1:1`, and all of them are accepted too. For the field after a modifier, the scalar fields of the related entity also include its relations (embedded properties aside), so `findByPassportWithUser(userId)` and `findByAuthorWithTags(tagId)` are valid too.

## Writing

### How each write method works

| Method                                                          | How it writes                                                                                                                                                                                                                           |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create` / `save` / `saveMany` / `update` / `upsert`            | Through the Unit of Work: `em.create` or `em.assign` followed by `flush`, in a transaction. Nested relation data follows Mikro ORM's own rules (cascading, `Collection`/`Reference` handling). `undefined` values are ignored on update |
| `delete` / `deleteManyReturning`                                | Through the Unit of Work (`remove` + `flush`), so cascades, orphan removal and lifecycle hooks run                                                                                                                                      |
| `createMany` / `createManyReturning`                            | Native `INSERT` (query builder / `insertMany`): no Unit of Work, no hooks, no cascading. Only columns and foreign keys, not nested objects                                                                                              |
| `updateMany` / `deleteMany`                                     | Native `UPDATE`/`DELETE` on the rows that match the `where`: no Unit of Work, no hooks, no cascading                                                                                                                                    |
| `updateManyReturning`                                           | Selects the primary keys (with the [lock mode](#locks-in-updatemanyreturning-and-deletemanyreturning)), runs a native `UPDATE` on them and re-reads the records                                                                         |
| `incrementManyReturning` and the other numeric `*ManyReturning` | Like `updateManyReturning`, but the native `UPDATE` writes a SQL expression (`column = column + ?`): no Unit of Work, no hooks                                                                                                          |

Other things to know:

- `save` looks the record up by primary key: if it exists, it's updated, otherwise it's created. `upsert(where, create, update)` finds the record by `where` and then updates or creates it with the Unit of Work — it's **not** a native `INSERT ... ON CONFLICT`, so a concurrent insert between the two steps can still fail with a unique violation.
- On update, `undefined` is ignored; to clear a nullable column, send `null`.
- `createManyReturning` doesn't guarantee that the returned records follow the order of the input.

### Assigning collections on update

On `update`, `upsert` and `save` (when the record already exists), a `1:m` or `m:n` field received as an **array replaces** the collection: the items that aren't in the array are removed (the pivot rows are deleted in a `m:n`; in a `1:m` the foreign key is cleared, or the child is deleted with `orphanRemoval`), and an empty array (`[]`) clears it. For that, the adapter loads the collection before assigning it, which costs one extra `SELECT` per collection field in the data.

In a `1:m` whose foreign key is **not nullable**, removing an item without `orphanRemoval: true` fails and nothing is written (Mikro ORM refuses to leave the child without a parent). Set `orphanRemoval: true` on the collection, or `nullable: true` or `deleteRule: "cascade"` on the owning side.

```typescript
// the room now has exactly these amenities; [] would remove all of them
await roomRepository.update({ id }, { amenities: [wifi, projector] });
```

### Merging `Collection` and `Reference` fields

`VSRepository.merge()`/`combine()` can't build Mikro ORM `Collection`, `Reference` or entities, so for a field of those types it only accepts `strategy: "custom"` with a `customFn`. The adapter exports ready-made `customFn` factories:

```typescript
import { mergeCollection, mergeReference, replaceScalarReference } from "@vsrepo/mikro-orm-adapter";

const merged = await bookRepository.merge(
    { id: 1 },
    { tags: [{ id: 1, name: "A" }, { id: 3 }, { name: "new" }], author: { name: "Ann 2" } },
    {
        relations: { tags: true, author: true },
        mergeConfig: {
            fields: {
                tags: { strategy: "custom", customFn: mergeCollection({ pk: "id" }) },
                author: { strategy: "custom", customFn: mergeReference() },
            },
        },
    },
);

await bookRepository.save(merged);
```

| Helper                                          | For                             | What it does                                                                                                                                                                                                                                                           |
| ----------------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mergeCollection({ pk, mergeItem?, create? })`  | `Collection`                    | Like `"to-many"`: items matched by `pk` are merged (`mergeItem`, or overwriting the defined fields), the ones only in the collection are kept and the new ones are added. The collection must be loaded (ask for it in `relations`), otherwise it throws a clear error |
| `concatCollection({ deduplicateBy?, create? })` | `Collection`                    | Like `"concat"`: adds the items of the source, removing nothing. With `deduplicateBy`, items whose value already exists in the **loaded** items are skipped. It doesn't need the collection to be loaded                                                               |
| `replaceCollection({ create? })`                | `Collection`                    | Replaces every item by the ones of the source (`Collection.set`)                                                                                                                                                                                                       |
| `mergeReference({ mergeEntity?, create? })`     | `Ref<Entity>`                   | Like `"to-one"`: a `Reference` or an entity as source replaces the reference; a partial of the same entity (same primary key, or none) is merged into the referenced entity; a partial of another one becomes a new reference                                          |
| `replaceReference({ create? })`                 | `Ref<Entity>`                   | Replaces the reference by the source (a `Reference`, an entity or a partial). A source with only the primary key of the current entity keeps the current reference                                                                                                     |
| `replaceScalarReference()`                      | `ScalarRef<V>` (`lazy` + `ref`) | Writes the value of the source in the existing wrapper, instead of overwriting the wrapper with the raw value, which would lose the lazy loading                                                                                                                       |

How the helpers turn a plain object into an entity (when there's no match):

- an object with **only the primary key** becomes a reference to a record that already exists (`em.getReference`);
- an object with the primary key of a record that the `EntityManager` already knows updates that record (`em.assign`);
- any other object becomes a **new** entity (`em.create`), inserted on the next `flush`;
- an entity instance is used as is;
- pass the `create` option to change it, e.g. `create: data => em.getReference(Tag, data.id)`, or when the `EntityManager` can't be found from the entity that holds the field.

The collection (or reference) is changed in place and returned, so the next `flush` persists only the difference. Nothing is persisted by the merge itself.

A `Collection` or `ScalarRef` given as source that isn't loaded counts as not informed: `replaceCollection` and `replaceScalarReference` keep the current value.

## Atomic and aggregation methods

The adapter implements the 16 abstract methods that `VSRepository`'s `increment`/`decrement`/`multiply`/`divide`, their `*Many` and `*ManyReturning` counterparts, and `sum`/`average`/`min`/`max` delegate to.

- `incrementOne`/`decrementOne`/`multiplyOne`/`divideOne` write a SQL expression (`column = column + ?`), so the operation is evaluated **server-side** against the row's _current_ value, not as a fetch-then-save round trip on the client.
- `incrementMany`/`decrementMany`/`multiplyMany`/`divideMany` apply the same expression to **every** record matching `where`, in a native `UPDATE`, and return the count of affected rows as a `number` (as do `createMany`, `updateMany` and `deleteMany`).
- `incrementManyReturning`/`decrementManyReturning`/`multiplyManyReturning`/`divideManyReturning` do the same and return the **updated records** instead of the count (`[]` when nothing matches). They follow `updateManyReturning`: inside a transaction, they select the primary keys of the matching records (with the [lock mode](#locks-in-updatemanyreturning-and-deletemanyreturning)), run the native `UPDATE` on exactly those keys and re-read the records, honoring `select`/`relations`/`relationsOptions`. There's no database `RETURNING` involved, so they work the same on MySQL, MariaDB, SQL Server and Oracle.
- `sum`/`average`/`min`/`max` run an aggregate query over the records matching an optional `where`. They return `number | null` — `null` over an empty set, as in SQL.
- The field must map to a single column, otherwise they throw `NOT_SUPPORTED`; an unknown field throws `FIELD_NOT_FOUND`.

```typescript
await productRepository.increment("stock", 10, { id: productId });
await accountRepository.decrement("balance", 50, { id: accountId });
const restocked = await productRepository.incrementManyReturning("stock", 10, { active: true }); // Product[]

const total = await productRepository.sum("price"); // number | null
const avgPrice = await productRepository.average("price", { active: true });
```

## Provider-specific limitations

The adapter is covered by integration tests on PostgreSQL, PGlite, MySQL, MariaDB, SQLite, libSQL, SQL.js, SQL Server and Oracle.

| Feature                                                           | Works on                                  | Doesn't work on                                                                                                                                                                 |
| ----------------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ignoreConflicts: true` in `createMany`                           | PostgreSQL, SQLite family, MySQL, MariaDB | SQL Server, Oracle — there's no `ON CONFLICT`/`INSERT IGNORE` in them                                                                                                           |
| `ignoreConflicts: true` in `createManyReturning`                  | PostgreSQL, SQLite family                 | MySQL, MariaDB and SQL Server throw `NOT_SUPPORTED` before touching the database (no `RETURNING`, so the inserted rows can't be told apart); Oracle has no equivalent statement |
| `escapeLikeWildcards`                                             | PostgreSQL, MySQL, MariaDB, SQL Server    | SQLite family, Oracle — construction throws `NOT_SUPPORTED`: they need an `ESCAPE` clause, which Mikro ORM doesn't have                                                         |
| `PESSIMISTIC_PARTIAL_WRITE` and `PESSIMISTIC_WRITE_OR_FAIL` locks | PostgreSQL, PGlite, MySQL, MariaDB        | SQL Server, Oracle. SQLite ignores every lock                                                                                                                                   |
| `timeoutMs` in transactions                                       | every database but Oracle                 | Oracle — its driver doesn't honor the `AbortSignal` that Mikro ORM uses                                                                                                         |

Case sensitivity of `like`, `contains`, `startsWith` and `endsWith` (without `ignoreCase`): case-**insensitive** on SQLite, MySQL, MariaDB and SQL Server with their default collations; case-**sensitive** on PostgreSQL and Oracle. Use `ignoreCase: true` to ignore the case everywhere.

Isolation levels accepted by `runInTransaction`:

| Database               | `isolationLevel`                                                            |
| ---------------------- | --------------------------------------------------------------------------- |
| PostgreSQL             | `ReadCommitted`, `ReadUncommitted`, `RepeatableRead`, `Serializable`        |
| PGlite                 | `ReadCommitted`, `RepeatableRead`, `Serializable`                           |
| MySQL, MariaDB         | `ReadCommitted`, `ReadUncommitted`, `RepeatableRead`, `Serializable`        |
| SQL Server             | the same four (`Snapshot` needs `ALLOW_SNAPSHOT_ISOLATION` on the database) |
| Oracle                 | `ReadCommitted`, `Serializable`                                             |
| SQLite, libSQL, SQL.js | none (an isolation level isn't accepted)                                    |

On Oracle, a batch `INSERT` built by Mikro ORM only keeps the columns of the first row, so `createMany`/`createManyReturning` fill the missing keys of every row with `DEFAULT` (`NULL` for an embedded property stored as JSON) to avoid losing data silently.

## Transactions

**Every** method accepts `options.db` (an `EntityManager`) and runs its operation on it instead of the adapter's one — the difference is in **how** each one treats it:

- Methods that run a single query run directly on `options?.db`: hand them a transaction `EntityManager` and the call participates in that transaction.
- Methods that write through the Unit of Work or need more than one operation (`save`, `saveMany`, `create`, `update`, `upsert`, `delete`, `updateManyReturning`, `deleteManyReturning`, `createManyReturning`, the atomic `*One` and `*ManyReturning`) go through `runTransactional`: if `options.db` (or the adapter's `EntityManager`) is already in a transaction, it's reused; otherwise, a new one is opened and committed at the end.

```typescript
import { VSRepoIsolationLevel } from "vsrepo";

await userRepository.transaction(
    async tx => {
        // Every call made with `{ db: tx }` inside this callback shares the same transaction.
        await userRepository.save(user, { db: tx });
        await userRepository.save(otherUsers, { db: tx }); // an array saves several records
    },
    { isolationLevel: VSRepoIsolationLevel.SERIALIZABLE, timeoutMs: 5000 },
);
```

### Nested transactions

`runInTransaction` (and `repository.transaction`) accepts `db`: the `EntityManager` the transaction is opened on (the adapter's one by default). When `db` is **already a transaction** — the `tx` of an outer callback — a **nested transaction** is opened inside it, as a save point (`SAVEPOINT`):

```typescript
await userRepository.transaction(async tx => {
    await userRepository.save(user, { db: tx });

    try {
        await userRepository.transaction(
            async inner => {
                await auditLogRepository.create({ action: "user.save" }, { db: inner });
                await notificationRepository.create({ userId: user.id }, { db: inner });
            },
            { db: tx },
        );
    } catch {
        // Only the nested transaction was rolled back (to its save point): `user` is still part of `tx`.
    }
});
```

- If the nested callback throws, only its writes are rolled back. The outer transaction stays open and usable; if you let the error go up, the outer one rolls back too.
- If the nested callback ends, its save point is released, but nothing is persisted until the outer transaction commits: if the outer one fails afterwards, the nested writes are rolled back with it.
- Nesting can go as deep as you need, and a `db` that is **not** in a transaction simply opens a regular one.
- `isolationLevel` is ignored in a nested transaction (a save point can't change it), so the outer transaction's level applies. `timeoutMs` still applies to the nested transaction.
- The same applies to the static [`execInTransaction`](#starting-a-transaction-without-an-adapter-instance-execintransaction) when it receives a transaction.

### Starting a transaction without an adapter instance (`execInTransaction`)

`runInTransaction` (and `repository.transaction`) is an instance method — it opens the transaction on the `EntityManager` the adapter was built with, unless you pass another one in `db`. When you don't have an adapter/repository instance at hand, use the **static** `execInTransaction`, which takes the `EntityManager` explicitly (or a transaction, to nest inside it).

### Working outside of the active transaction (`detachDbClient`)

Mikro ORM propagates the active transaction through the async context: `em.getContext()` returns the transaction's `EntityManager` while one is open, and that is what `getDbClient()` returns and what `em.transactional()` starts from. So inside a transaction even the root `EntityManager` keeps running in it, and a `transaction()`/`execInTransaction()` opened from it becomes a save point of the active transaction. The **static** `detachDbClient(db)` returns an `EntityManager` that ignores that context: a fork that takes part in no transaction, runs its queries on a connection of its own and can't see what the active transaction hasn't committed. A transaction opened from it is a new, independent one. It accepts the root `EntityManager` or a transaction one, and its identity map starts empty.

```typescript
await userRepository.transaction(async tx => {
    await userRepository.save(user, { db: tx });

    const detached = VSRepoMikroOrmAdapter.detachDbClient(tx);

    // Commits on its own, even if `tx` rolls back afterwards, and can't see `user` until `tx` commits.
    await VSRepoMikroOrmAdapter.execInTransaction(detached, async independent => {
        await auditLogRepository.create({ action: "user.save.attempt" }, { db: independent });
    });
});
```

It is what [`@vsrepo/nestjs`](https://github.com/VSRepository/VSRepositoryNestJS) uses for the `REQUIRES_NEW` and `NOT_SUPPORTED` propagations of `@Transactional`. On databases with a single connection (SQLite, SQL.js, libSQL, PGlite), a query run on it while a transaction is open waits for that transaction to end, so an independent transaction opened inside another one never starts.

### Locks in `updateManyReturning` and `deleteManyReturning`

These methods — and the numeric `*ManyReturning` ones, which share the `updateManyReturning` flow — first select the records that will be updated/deleted, inside a transaction, and then act on **those same records by primary key** — so a row inserted after the selection is never touched by mistake. `manyReturningLockMode` decides how that first query locks the rows:

- `LockMode.PESSIMISTIC_WRITE` (default): locks the selected rows (`FOR UPDATE`), so other transactions can't change or remove them until the end of the transaction.
- `LockMode.PESSIMISTIC_WRITE_OR_FAIL`: like the above, but fails immediately if a row is already locked.
- `LockMode.PESSIMISTIC_PARTIAL_WRITE`: like the above, but skips the rows that are already locked, so they are not updated/deleted (and not returned by the `*ManyReturning` methods).
- `LockMode.NONE`: doesn't lock. A row changed or removed by another transaction between the selection and the update/delete can still be updated/deleted, or be missing from the result.

Databases without row locks (e.g. SQLite) ignore the lock. To guarantee there are no concurrency issues without locks, run the method inside a `repository.transaction()` at a higher isolation level and pass `{ db: tx }`.

## `adapterOptions`

Every method accepts `adapterOptions` in its options: a Mikro ORM specific object that `VSRepository` forwards untouched to the adapter. Pass `MikroOrmTypes` as the third generic of your repository to get it typed:

```typescript
class BookRepository extends VSRepository<Book, number, MikroOrmTypes> {}

// Optimistic lock: fails with TRANSACTION_CONFLICT if the record is no longer at version 3
await bookRepository.update(
    { id: 1 },
    { title: "New title" },
    { adapterOptions: { lockMode: LockMode.OPTIMISTIC, lockVersion: 3 } },
);

// Disables the soft-delete filter for this call
await bookRepository.find({}, { adapterOptions: { filters: { softDelete: false } } });
```

It is a single object shared by all methods. Each method honors the fields that make sense for it and ignores the rest, so `VSRepository` can send the same object to every query a method runs (for example, to the `findMany` and to the `count` of a `findAndCount*` method).

| Field                                           | What it does                                                                                 | Honored by                                                                                                                                                                                                                                                                                              |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lockMode` (pessimistic)                        | Locks the loaded rows (`FOR UPDATE`, ...). Needs a transaction.                              | `findOne`, `findOneOrThrow`, `findMany`, `update`, `delete`, `upsert`, `save`, `saveMany`, `incrementOne`, `decrementOne`, `multiplyOne`, `divideOne`, `updateManyReturning`, `deleteManyReturning`, `incrementManyReturning`, `decrementManyReturning`, `multiplyManyReturning`, `divideManyReturning` |
| `lockTableAliases`                              | Tables locked by `lockMode`, when there are joins.                                           | the same as `lockMode`                                                                                                                                                                                                                                                                                  |
| `lockMode: LockMode.OPTIMISTIC` + `lockVersion` | Fails with `TRANSACTION_CONFLICT` if the loaded record isn't at `lockVersion`.               | `findOne`, `findOneOrThrow`, `update`, `delete`, `upsert`, `save`, `incrementOne`, `decrementOne`, `multiplyOne`, `divideOne`                                                                                                                                                                           |
| `connectionType`                                | `"read"` runs the query in a read replica.                                                   | `findOne`, `findOneOrThrow`, `findMany`, `count`, `exists`, `sum`, `average`, `min`, `max`                                                                                                                                                                                                              |
| `disableIdentityMap`, `refresh`                 | Doesn't register the entities in the identity map / reloads the ones that are already there. | `findOne`, `findOneOrThrow`, `findMany`                                                                                                                                                                                                                                                                 |
| `filters`                                       | Turns Mikro ORM filters on/off.                                                              | every method that reads or writes records. A written record is always returned, even if the write makes a filter hide it                                                                                                                                                                                |
| `schema`                                        | Schema the query runs against.                                                               | every method that reads or writes records                                                                                                                                                                                                                                                               |
| `logging`                                       | Logging options (e.g. `label`) of the queries.                                               | every method that reads or writes records                                                                                                                                                                                                                                                               |

`runInTransaction` and `query` ignore `adapterOptions`.

### Locks

- **Optimistic lock.** The entity needs a `version` property. In the methods that load a record before changing it (`update`, `delete`, `upsert`, `save`, the atomic `*One`), the check runs before the change, so a stale version never writes. Without `lockVersion`, `OPTIMISTIC` only checks that the entity is versioned.
- **Pessimistic lock.** Needs an open transaction; outside one, the call fails with `TRANSACTION_NOT_STARTED`. In `updateManyReturning`, `deleteManyReturning` and the numeric `*ManyReturning` methods, `lockMode` overrides [`manyReturningLockMode`](#locks-in-updatemanyreturning-and-deletemanyreturning) for the call.
- **Invalid combinations fail before touching the database:** `lockVersion` without `lockMode: LockMode.OPTIMISTIC` fails with `INVALID_QUERY`, and `LockMode.OPTIMISTIC` in a method that works on more than one record (`findMany`, `saveMany`, `updateManyReturning`, `deleteManyReturning`, the numeric `*ManyReturning`) fails with `NOT_SUPPORTED`.

## Errors

Errors thrown by Mikro ORM and by the drivers are converted into `VSRepoAdapterError`, with a stable `AdapterErrorCode` that doesn't depend on the ORM or on the database. The original error stays in `originalError`.

Errors that don't come from Mikro ORM (such as an `UnauthorizedException` thrown by your code inside a transaction) are returned untouched, and a `VSRepoAdapterError` is never wrapped twice.

## Logging

The adapter uses `VSLogger` (from `vsrepo`) internally. Set `logLevel` to control verbosity; it defaults to `VSLogLevel.WARN`.

## Requirements

- `vsrepo` ^3.0.0-dev.15
- `@mikro-orm/sql` ^7.2.17 (and a driver, such as `@mikro-orm/postgresql`)
- Node.js `>=22`
- A PostgreSQL, MySQL, MariaDB, SQLite, SQL Server or Oracle database

## Contributing

Contributions are welcome — bug reports, features and documentation alike. See [CONTRIBUTING.md](./CONTRIBUTING.md) for the scope rules (this repository vs. the [VSRepository core](https://github.com/VSRepository/VSRepository)), how to set up the project and how to open a pull request.

## Security

Please don't open a public issue for a vulnerability. See [SECURITY.md](./SECURITY.md) for how to report it privately.

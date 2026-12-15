import { ConnectionType, FilterOptions, LockMode, LoggingOptions, SqlEntityManager } from "@mikro-orm/sql";

/**
 * Mikro ORM options accepted by the `adapterOptions` option of every method.
 *
 * It is a single object shared by all methods: each method honors only the fields that make sense for it and
 * ignores the others.
 *
 * @publicApi
 */
export type MikroOrmAdapterOptions = {
    /**
     * Lock mode of the query.
     *
     * - Pessimistic modes (`PESSIMISTIC_WRITE`, ...) lock the loaded rows and need an open transaction: outside
     *   one, the call fails with `TRANSACTION_NOT_STARTED`. In `updateManyReturning`, `deleteManyReturning` and the
     *   numeric `*ManyReturning` methods it overrides `MikroOrmConfig.manyReturningLockMode` for the call.
     * - `LockMode.OPTIMISTIC` checks the version of the loaded record (the entity needs a `version` property) and
     *   fails with `TRANSACTION_CONFLICT` when it isn't `lockVersion`. Without `lockVersion`, it only checks that the
     *   entity is versioned. It is not supported by the methods that work on more than one record
     *   (`findMany`, `saveMany`, `updateManyReturning`, `deleteManyReturning`, the numeric `*ManyReturning`),
     *   which fail with `NOT_SUPPORTED`.
     *
     * Honored by (pessimistic): `findOne`, `findOneOrThrow`, `findMany`, `update`, `delete`, `upsert`, `save`, `saveMany`, the atomic `*One`,
     * `updateManyReturning`, `deleteManyReturning`, the numeric `*ManyReturning`
     *
     * Honored by (optimistic): `findOne`, `findOneOrThrow`, `update`, `delete`, `upsert`, `save`, the atomic `*One` (single record only)
     */
    lockMode?: LockMode;
    /**
     * Version the record is expected to have. Requires `lockMode: LockMode.OPTIMISTIC` (otherwise the call fails
     * with `INVALID_QUERY`).
     *
     * Honored by: `findOne`, `findOneOrThrow`, `update`, `delete`, `upsert`, `save`, the atomic `*One` (single record only)
     */
    lockVersion?: number | Date;
    /**
     * Aliases of the tables locked by a pessimistic `lockMode`, when the query has joins.
     *
     * Honored by: `findOne`, `findOneOrThrow`, `findMany`, `update`, `delete`, `upsert`, `save`, `saveMany`, the atomic `*One`,
     * `updateManyReturning`, `deleteManyReturning`, the numeric `*ManyReturning`
     */
    lockTableAliases?: string[];
    /**
     * Connection used by the read: `"read"` goes to a read replica, if there is one.
     *
     * Honored by: `findOne`, `findOneOrThrow`, `findMany`, `count`, `exists`, `sum`, `average`, `min`, `max`
     */
    connectionType?: ConnectionType;
    /**
     * Enables or disables Mikro ORM filters (`@Filter`) for the call, e.g. `{ softDelete: false }`.
     *
     * Honored by: every method that reads or writes records (except for `runInTransaction` and `query`, which
     * ignore the whole adapterOptions)
     */
    filters?: FilterOptions;
    /**
     * Schema the query runs against.
     *
     * Honored by: every method that reads or writes records (except for `runInTransaction` and `query`, which
     * ignore the whole adapterOptions)
     */
    schema?: string;
    /**
     * Doesn't register the loaded entities in the identity map (read-only reads of many records).
     *
     * Honored by: `findOne`, `findOneOrThrow`, `findMany`
     */
    disableIdentityMap?: boolean;
    /**
     * Reloads the entities that are already in the identity map with the values read from the database.
     *
     * Honored by: `findOne`, `findOneOrThrow`, `findMany`
     */
    refresh?: boolean;
    /**
     * Logging options (e.g. a `label`) of the queries of the call.
     *
     * Honored by: every method that reads or writes records (except for `runInTransaction` and `query`, which
     * ignore the whole adapterOptions)
     */
    logging?: LoggingOptions;
};

/**
 * @publicApi
 */
export type MikroOrmTypes<Em extends SqlEntityManager = SqlEntityManager> = {
    dbClient: Em;
    dbTransaction: Em;
    adapterOptions?: MikroOrmAdapterOptions;
};

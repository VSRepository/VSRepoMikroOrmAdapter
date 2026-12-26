import { EntityName, LockMode } from "@mikro-orm/sql";
import type { VSLogLevel } from "vsrepo";
import { MikroOrmProvider } from "./mikro-orm-provider.type.js";

/**
 * Lock modes accepted by `MikroOrmConfig.manyReturningLockMode`. `LockMode.OPTIMISTIC` is not accepted because it
 * needs a version column and can't be used to lock the rows of a query.
 *
 * @publicApi
 */
export type MikroOrmLockMode = Exclude<LockMode, LockMode.OPTIMISTIC>;

/**
 * @publicApi
 */
export interface MikroOrmConfig<T> {
    /** The entity (class, name or schema) handled by the adapter. */
    entity: EntityName<T>;

    /**
     * The database provider. It is detected from the platform of the `EntityManager` when omitted; set it
     * explicitly only when the platform can't be detected (e.g. a custom platform that doesn't extend one of the
     * Mikro ORM platforms), otherwise the constructor throws `NOT_SUPPORTED`.
     */
    provider?: MikroOrmProvider;

    /**
     * Escapes the `LIKE` wildcards (`%`, `_`) and the escape character (`\`) in the value of `contains`,
     * `startsWith` and `endsWith`, so they are compared literally (e.g. `contains: "100%"` only finds texts that
     * have the `%` character).
     *
     * The value of `like` is never escaped. To escape only some values, keep this option off and use the
     * `escapeLikePattern` helper manually.
     *
     * The escape uses `\`, or brackets on SQL Server, where `[` is escaped too. SQLite and Oracle need an `ESCAPE` clause,
     * which Mikro ORM doesn't support, so creating an adapter with this option on throws `NOT_SUPPORTED` on them.
     *
     * @default false
     */
    escapeLikeWildcards?: boolean;

    /**
     * Lock mode used by the first query of `updateManyReturning`, `deleteManyReturning` and the numeric
     * `*ManyReturning` methods, which selects the records that will be updated/deleted. It must run inside a
     * transaction, which these methods always open (or reuse).
     *
     * - `LockMode.PESSIMISTIC_WRITE`: locks the selected rows (`FOR UPDATE`), so other transactions can't change or
     *   remove them until the end of the transaction.
     * - `LockMode.PESSIMISTIC_WRITE_OR_FAIL`: like the above, but fails immediately if a row is already locked.
     * - `LockMode.PESSIMISTIC_PARTIAL_WRITE`: like the above, but skips the rows that are already locked, so they
     *   are not updated/deleted.
     * - `LockMode.NONE`: doesn't lock. A row changed or removed by another transaction between the selection and
     *   the update/delete can still be updated/deleted, or be missing from the result.
     *
     * Databases without row locks (e.g. SQLite) ignore the lock.
     *
     * @default LockMode.PESSIMISTIC_WRITE
     */
    manyReturningLockMode?: MikroOrmLockMode;

    /**
     * Minimum log level for the adapter's internal `VSLogger`. Falls back to the global config
     * (`setGlobalConfig`) when omitted.
     *
     * @default VSLogLevel.WARN
     */
    logLevel?: VSLogLevel;

    /**
     * Name of the context the adapter belongs to, for applications with more than one database. It selects the global
     * config (`setGlobalConfig(config, contextName)`) and is the default `contextName` of the repository.
     *
     * default: The default context
     */
    contextName?: string;
}

/**
 * Default options applied to every `VSRepoMikroOrmAdapter` instance created after they are set through
 * `VSRepoMikroOrmAdapter.setGlobalConfig`. Each property acts as a fallback: a value passed in the per-adapter
 * config always wins, and the built-in default is used only when neither is provided.
 *
 * @publicApi
 */
export interface MikroOrmGlobalConfig {
    /**
     * Default database provider for all adapters. It is only a fallback for the adapter's own `provider` option.
     *
     * When neither this nor the per-adapter option is set, the provider is detected from the platform of the
     * `EntityManager`; set it here only when the platform can't be detected (e.g. a custom platform that doesn't
     * extend one of the Mikro ORM platforms), otherwise the adapter constructor throws `NOT_SUPPORTED`.
     *
     * - `"postgresql"`: PostgreSQL (`@mikro-orm/postgresql`, `@mikro-orm/pglite`)
     * - `"mysql"`: MySQL and MariaDB
     * - `"sqlite"`: SQLite (`@mikro-orm/sqlite`, `better-sqlite`, `libsql`, `sql-js`)
     * - `"mssql"`: SQL Server
     * - `"oracledb"`: Oracle
     */
    provider?: MikroOrmProvider;

    /**
     * Default for escaping the `LIKE` wildcards (`%`, `_`) and the escape character (`\`) in the values of
     * `contains`, `startsWith` and `endsWith`, so they are compared literally (e.g. `contains: "100%"` only finds
     * texts that have the `%` character). Used by every adapter that doesn't set its own `escapeLikeWildcards`.
     *
     * The value of `like` is never escaped. To escape only some values, keep this option off and use the
     * `escapeLikePattern` helper manually.
     *
     * The escape uses `\`, or brackets on SQL Server, where `[` is escaped too. SQLite and Oracle need an `ESCAPE` clause,
     * which Mikro ORM doesn't support, so creating an adapter with this option on throws `NOT_SUPPORTED` on them.
     *
     * @default false
     */
    escapeLikeWildcards?: boolean;

    /**
     * Default lock mode used by the first query of `updateManyReturning`, `deleteManyReturning` and the numeric
     * `*ManyReturning` methods of every adapter that doesn't set its own `manyReturningLockMode`. That query
     * selects the records that will be updated/deleted  and must run inside a transaction, which these methods
     * always open (or reuse).
     *
     * - `LockMode.PESSIMISTIC_WRITE`: locks the selected rows (`FOR UPDATE`), so other transactions can't change or
     *   remove them until the end of the transaction.
     * - `LockMode.PESSIMISTIC_WRITE_OR_FAIL`: like the above, but fails immediately if a row is already locked.
     * - `LockMode.PESSIMISTIC_PARTIAL_WRITE`: like the above, but skips the rows that are already locked, so they
     *   are not updated/deleted.
     * - `LockMode.NONE`: doesn't lock. A row changed or removed by another transaction between the selection and
     *   the update/delete can still be updated/deleted, or be missing from the result.
     *
     * Databases without row locks (e.g. SQLite) ignore the lock.
     *
     * @default LockMode.PESSIMISTIC_WRITE
     */
    manyReturningLockMode?: MikroOrmLockMode;

    /**
     * Default minimum log level for each adapter's internal `VSLogger`. An adapter-level `logLevel` overrides
     * this value.
     *
     * @default VSLogLevel.WARN
     */
    logLevel?: VSLogLevel;
}

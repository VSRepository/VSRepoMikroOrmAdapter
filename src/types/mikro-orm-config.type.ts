import { EntityName, LockMode } from "@mikro-orm/sql";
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
     * The escape uses `\`, which is the default `LIKE` escape character only in PostgreSQL, MySQL and MariaDB.
     * Mikro ORM doesn't support the `ESCAPE` clause, so this option doesn't work as expected in SQLite and SQL Server.
     *
     * @default false
     */
    escapeLikeWildcards?: boolean;

    /**
     * Lock mode used by the first query of `updateManyReturning` and `deleteManyReturning`, which selects the
     * records that will be updated/deleted. It must run inside a transaction, which these methods always open
     * (or reuse).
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
}

/**
 * @publicApi
 */
export interface MikroOrmGlobalConfig {
    provider?: MikroOrmProvider;

    escapeLikeWildcards?: boolean;

    manyReturningLockMode?: MikroOrmLockMode;
}

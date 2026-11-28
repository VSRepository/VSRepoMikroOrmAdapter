/**
 * SQL providers recognized by the adapter.
 *
 * - `postgresql`: PostgreSQL (`@mikro-orm/postgresql`, `@mikro-orm/pglite`)
 * - `mysql`: MySQL and MariaDB (`@mikro-orm/mysql`, `@mikro-orm/mariadb`)
 * - `sqlite`: SQLite (`@mikro-orm/sqlite`, `@mikro-orm/libsql`, `@mikro-orm/sql-js`)
 * - `mssql`: SQL Server
 * - `oracledb`: Oracle
 *
 * @publicApi
 */
export type MikroOrmProvider = "postgresql" | "mysql" | "sqlite" | "mssql" | "oracledb";

/**
 * SQL providers recognized by the adapter.
 *
 * - `postgresql`: PostgreSQL (`@mikro-orm/postgresql`, `@mikro-orm/pglite`)
 * - `mysql`: MySQL and MariaDB
 * - `sqlite`: SQLite (`@mikro-orm/sqlite`, `better-sqlite`, `libsql`, `sql-js`)
 * - `mssql`: SQL Server
 * - `oracledb`: Oracle
 *
 * @publicApi
 */
export type MikroOrmProvider = "postgresql" | "mysql" | "sqlite" | "mssql" | "oracledb";

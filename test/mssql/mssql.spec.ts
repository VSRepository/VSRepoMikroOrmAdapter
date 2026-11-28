import "dotenv/config";
import { defineAdapterIntegrationSuite } from "../shared/adapter-integration.suite.js";

// NOTE: this suite has not been run against a real SQL Server yet, so the capabilities below are conservative
// guesses based on the Mikro ORM platform. Adjust them when it runs (see the `integration-mssql` CI job).
defineAdapterIntegrationSuite({
    name: "SQL Server",
    provider: "mssql",
    requiredEnv: ["SQLSERVER_HOST", "SQLSERVER_USER", "SQLSERVER_PASSWORD", "SQLSERVER_NAME"],
    createOrm: async entities => {
        const { MikroORM } = await import("@mikro-orm/mssql");

        return (await MikroORM.init({
            host: process.env.SQLSERVER_HOST,
            port: Number(process.env.SQLSERVER_PORT ?? 1433),
            user: process.env.SQLSERVER_USER,
            password: process.env.SQLSERVER_PASSWORD,
            dbName: process.env.SQLSERVER_NAME,
            driverOptions: { options: { trustServerCertificate: true } },
            entities,
            allowGlobalContext: true,
        })) as any;
    },
    capabilities: {
        // SQL Server uses `OUTPUT` instead of `RETURNING`, so the Mikro ORM platform doesn't report `RETURNING`.
        returning: false,
        // There's no `ON CONFLICT` / `INSERT IGNORE` in T-SQL.
        insertIgnore: false,
        // Default collation (`SQL_Latin1_General_CP1_CI_AS`) is case-insensitive.
        caseInsensitiveLike: true,
        likeEscape: false,
        // READ COMMITTED without row versioning: a read outside the transaction blocks on its locks.
        isolatedReadsDuringTransaction: false,
        // `Snapshot` needs `ALLOW_SNAPSHOT_ISOLATION` on the database.
        isolationLevels: ["ReadCommitted", "ReadUncommitted", "RepeatableRead", "Serializable"],
        rowLockVariants: false,
        deadlockDetection: false,
        dateMilliseconds: true,
        transactionTimeout: true,
    },
    quote: identifier => `[${identifier}]`,
});

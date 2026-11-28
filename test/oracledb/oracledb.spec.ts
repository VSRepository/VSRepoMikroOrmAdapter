import "dotenv/config";
import { defineAdapterIntegrationSuite } from "../shared/adapter-integration.suite.js";

// NOTE: this suite has not been run against a real Oracle Database yet, so the capabilities below are conservative
// guesses based on the Mikro ORM platform. Adjust them when it runs (see the `integration-oracledb` CI job).
defineAdapterIntegrationSuite({
    name: "Oracle",
    provider: "oracledb",
    requiredEnv: ["ORACLE_CONNECT_STRING", "ORACLE_USER", "ORACLE_PASSWORD", "ORACLE_NAME"],
    createOrm: async entities => {
        const { MikroORM } = await import("@mikro-orm/oracledb");

        return (await MikroORM.init({
            clientUrl: process.env.ORACLE_CONNECT_STRING,
            user: process.env.ORACLE_USER,
            password: process.env.ORACLE_PASSWORD,
            dbName: process.env.ORACLE_NAME,
            entities,
            allowGlobalContext: true,
        })) as any;
    },
    capabilities: {
        returning: true,
        // There's no `ON CONFLICT` / `INSERT IGNORE` in Oracle.
        insertIgnore: false,
        caseInsensitiveLike: false,
        // Oracle has no default `LIKE` escape character, and Mikro ORM has no `ESCAPE` clause.
        likeEscape: false,
        isolatedReadsDuringTransaction: true,
        isolationLevels: ["ReadCommitted", "Serializable"],
        rowLockVariants: false,
        deadlockDetection: false,
        dateMilliseconds: true,
        // The Oracle driver doesn't honor the `AbortSignal` that Mikro ORM passes for `timeoutMs`.
        transactionTimeout: false,
    },
    quote: identifier => `"${identifier}"`,
});

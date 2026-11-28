import { defineAdapterIntegrationSuite } from "../shared/adapter-integration.suite.js";

// PGlite (PostgreSQL compiled to WASM) needs no server: it always runs, in memory (`@mikro-orm/pglite`). It has a
// single connection, so there are no concurrent transactions.
defineAdapterIntegrationSuite({
    name: "PostgreSQL (PGlite)",
    provider: "postgresql",
    createOrm: async entities => {
        const { MikroORM } = await import("@mikro-orm/pglite");

        // `dataDir: "memory://"` keeps it in memory (otherwise `dbName` is used as a directory on disk).
        return (await MikroORM.init({
            dbName: "vsrepo_test",
            driverOptions: { dataDir: "memory://" },
            entities,
            allowGlobalContext: true,
        })) as any;
    },
    capabilities: {
        returning: true,
        insertIgnore: true,
        caseInsensitiveLike: false,
        likeEscape: true,
        isolatedReadsDuringTransaction: false,
        isolationLevels: ["ReadCommitted", "RepeatableRead", "Serializable"],
        rowLockVariants: true,
        deadlockDetection: false,
        dateMilliseconds: true,
        transactionTimeout: true,
    },
    quote: identifier => `"${identifier}"`,
});

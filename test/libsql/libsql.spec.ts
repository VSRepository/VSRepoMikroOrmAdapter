import { defineAdapterIntegrationSuite } from "../shared/adapter-integration.suite.js";

// libSQL needs no server: it always runs, in memory (`@mikro-orm/libsql`).
defineAdapterIntegrationSuite({
    name: "SQLite (libSQL)",
    provider: "sqlite",
    createOrm: async entities => {
        const { MikroORM } = await import("@mikro-orm/libsql");
        const orm = await MikroORM.init({ dbName: ":memory:", entities, allowGlobalContext: true });

        // SQLite doesn't enforce foreign keys unless asked to.
        await orm.em.getConnection().execute("PRAGMA foreign_keys = ON");

        return orm as any;
    },
    capabilities: {
        returning: true,
        insertIgnore: true,
        caseInsensitiveLike: true,
        likeEscape: false,
        isolatedReadsDuringTransaction: false,
        isolationLevels: [],
        rowLockVariants: false,
        deadlockDetection: false,
        dateMilliseconds: true,
        transactionTimeout: true,
    },
    quote: identifier => `"${identifier}"`,
});

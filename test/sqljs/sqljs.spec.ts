import { defineAdapterIntegrationSuite } from "../shared/adapter-integration.suite.js";

// sql.js (SQLite compiled to WASM) needs no server: it always runs, in memory (`@mikro-orm/sql-js`).
defineAdapterIntegrationSuite({
    name: "SQLite (sql.js)",
    provider: "sqlite",
    createOrm: async entities => {
        const { MikroORM } = await import("@mikro-orm/sql-js");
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
    // The sql.js build keeps the legacy double-quoted string literals, so a missing `"column"` would be read as a
    // string instead of failing. Backticks are only identifiers.
    quote: identifier => `\`${identifier}\``,
});

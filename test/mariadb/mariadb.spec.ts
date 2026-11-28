import "dotenv/config";
import { defineAdapterIntegrationSuite } from "../shared/adapter-integration.suite.js";

// MariaDB has its own platform (`@mikro-orm/mariadb`), which the adapter detects as the `mysql` provider.
defineAdapterIntegrationSuite({
    name: "MariaDB",
    provider: "mysql",
    requiredEnv: ["MARIADB_URL"],
    createOrm: async entities => {
        const { MikroORM } = await import("@mikro-orm/mariadb");

        return (await MikroORM.init({
            clientUrl: process.env.MARIADB_URL,
            entities,
            allowGlobalContext: true,
        })) as any;
    },
    capabilities: {
        // The Mikro ORM MariaDB platform doesn't use `RETURNING`.
        returning: false,
        insertIgnore: true,
        caseInsensitiveLike: true,
        likeEscape: true,
        isolatedReadsDuringTransaction: true,
        isolationLevels: ["ReadCommitted", "ReadUncommitted", "RepeatableRead", "Serializable"],
        rowLockVariants: true,
        deadlockDetection: true,
        dateMilliseconds: true,
        transactionTimeout: true,
    },
    quote: identifier => `\`${identifier}\``,
});

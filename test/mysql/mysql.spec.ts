import "dotenv/config";
import { defineAdapterIntegrationSuite } from "../shared/adapter-integration.suite.js";

defineAdapterIntegrationSuite({
    name: "MySQL",
    provider: "mysql",
    requiredEnv: ["MYSQL_URL"],
    createOrm: async entities => {
        const { MikroORM } = await import("@mikro-orm/mysql");

        return (await MikroORM.init({
            clientUrl: process.env.MYSQL_URL,
            entities,
            allowGlobalContext: true,
        })) as any;
    },
    capabilities: {
        // MySQL has no `RETURNING`.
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

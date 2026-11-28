import "dotenv/config";
import { defineAdapterIntegrationSuite } from "../shared/adapter-integration.suite.js";

defineAdapterIntegrationSuite({
    name: "PostgreSQL",
    provider: "postgresql",
    requiredEnv: ["POSTGRES_URL"],
    createOrm: async entities => {
        const { MikroORM } = await import("@mikro-orm/postgresql");

        return (await MikroORM.init({
            clientUrl: process.env.POSTGRES_URL,
            entities,
            allowGlobalContext: true,
        })) as any;
    },
    capabilities: {
        returning: true,
        insertIgnore: true,
        caseInsensitiveLike: false,
        likeEscape: true,
        isolatedReadsDuringTransaction: true,
        isolationLevels: ["ReadCommitted", "ReadUncommitted", "RepeatableRead", "Serializable"],
        rowLockVariants: true,
        deadlockDetection: true,
        dateMilliseconds: true,
        transactionTimeout: true,
    },
    quote: identifier => `"${identifier}"`,
});

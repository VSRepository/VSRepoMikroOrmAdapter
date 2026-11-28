import { SqlEntityManager } from "@mikro-orm/sql";

/**
 * @publicApi
 */
export type MikroOrmTypes<Em extends SqlEntityManager = SqlEntityManager> = {
    dbClient: Em;
    dbTransaction: Em;
};

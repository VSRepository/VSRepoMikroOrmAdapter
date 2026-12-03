import { ConnectionType, FilterOptions, LoggingOptions, SqlEntityManager } from "@mikro-orm/sql";

/**
 * @publicApi
 */
export type MikroOrmAdapterOptions = {
    lockMode?: LockMode;
    lockVersion?: number | Date;
    lockTableAliases?: string[];
    connectionType?: ConnectionType;
    filters?: FilterOptions;
    schema?: string;
    disableIdentityMap?: boolean;
    refresh?: boolean;
    logging?: LoggingOptions;
};

/**
 * @publicApi
 */
export type MikroOrmTypes<Em extends SqlEntityManager = SqlEntityManager> = {
    dbClient: Em;
    dbTransaction: Em;
    adapterOptions?: MikroOrmAdapterOptions;
};

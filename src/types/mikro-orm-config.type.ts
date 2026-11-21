import { EntityName } from "@mikro-orm/core";

export interface MikroOrmConfig<T> {
    entity: EntityName;
    connectionName?: string;
}

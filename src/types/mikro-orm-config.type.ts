import { EntityName } from "@mikro-orm/sql";

export interface MikroOrmConfig<T> {
    entity: EntityName<T>;
}

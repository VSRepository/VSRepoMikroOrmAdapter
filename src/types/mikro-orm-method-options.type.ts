import {
    AdapterMethodOptions,
    AdapterQueryOptions,
    RestrictAdapterMethodOptions,
    SimpleAdapterMethodOptions,
} from "vsrepo";
import { MikroOrmAdapterOptions } from "./mikro-orm-types.type.js";

/**
 * @publicApi
 */
export interface MikroOrmMethodOptions<Entity> extends AdapterMethodOptions<Entity> {
    adapterOptions?: MikroOrmAdapterOptions;
}

/**
 * @publicApi
 */
export interface MikroOrmQueryOptions extends AdapterQueryOptions {
    adapterOptions?: MikroOrmAdapterOptions;
}

/**
 * @publicApi
 */
export interface SimpleMikroOrmMethodOptions<Entity> extends SimpleAdapterMethodOptions<Entity> {
    adapterOptions?: MikroOrmAdapterOptions;
}

/**
 * @publicApi
 */
export interface RestrictMikroOrmMethodOptions<Entity> extends RestrictAdapterMethodOptions<Entity> {
    adapterOptions?: MikroOrmAdapterOptions;
}

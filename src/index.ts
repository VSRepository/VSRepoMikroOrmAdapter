export { VSRepoMikroOrmAdapter, VSRepoMikroOrmAdapter as MikroOrmAdapter } from "./mikro-orm.adapter.js";

export type { MikroOrmConfig, MikroOrmLockMode, MikroOrmGlobalConfig } from "./types/mikro-orm-config.type.js";
export type { MikroOrmProvider } from "./types/mikro-orm-provider.type.js";
export type { MikroOrmTypes, MikroOrmAdapterOptions } from "./types/mikro-orm-types.type.js";
export { escapeLikePattern } from "./utils/escape-like-pattern.util.js";
export {
    mergeCollection,
    concatCollection,
    replaceCollection,
    mergeReference,
    replaceReference,
    replaceScalarReference,
} from "./utils/merge-helpers.util.js";
export type {
    CreateEntityOptions,
    MergeCollectionOptions,
    ConcatCollectionOptions,
    MergeReferenceOptions,
} from "./utils/merge-helpers.util.js";

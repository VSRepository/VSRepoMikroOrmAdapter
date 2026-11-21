import {
    AdapterMethodOptions,
    AdapterQueryOptions,
    CountResult,
    DeepPartial,
    NumericKeys,
    RestrictAdapterMethodOptions,
    SimpleAdapterMethodOptions,
    UnwrapReference,
    VSRepoAdapter,
    VSRepoTransactionOptions,
    VSRepoWhere,
    WithIgnoreConflicts,
} from "vsrepo";
import { MikroOrmConfig } from "./types/mikro-orm-config.type.js";
import { resolveIsolationLevel } from "./resolvers/isolation-level.resolver.js";
import { SqlEntityManager, EntityMetadata, EntityName, EntityProperty, raw, RequestContext } from "@mikro-orm/sql";

export class VSRepoMikroOrmAdapter<
    Entity,
    Em extends SqlEntityManager = SqlEntityManager,
> extends VSRepoAdapter<Entity> {
    declare configType?: MikroOrmConfig<Entity>;

    private readonly defaultEm: Em;
    private readonly entity: EntityName;
    private readonly pkProp: EntityProperty;
    private readonly entityMetadata: EntityMetadata;
    private readonly quotedTableName: string;
    private readonly connectionName?: string;

    constructor(em: Em, config: MikroOrmConfig<Entity>) {
        super();

        this.defaultEm = em;
        this.entity = config.entity;
        this.connectionName = config.connectionName;

        this.entityMetadata = em.getMetadata(this.entity);

        this.pkProp = this.entityMetadata.getPrimaryProp();
        // console.log(this.entityMetadata.getPrimaryProp());
        // console.log(this.entityMetadata.properties);
        this.quotedTableName = this.getQuotedTableName();
    }

    static override setGlobalConfig(config: unknown): void {
        throw new Error("Method not implemented.");
    }

    static override async execInTransaction<R>(
        em: SqlEntityManager,
        fn: (tx: SqlEntityManager) => Promise<R>,
        options?: VSRepoTransactionOptions,
    ): Promise<R> {
        return await em.transactional(fn, {
            isolationLevel: options?.isolationLevel && resolveIsolationLevel(options.isolationLevel),
            signal: options?.timeoutMs ? AbortSignal.timeout(options.timeoutMs) : undefined,
        });
    }

    private getQuotedTableName(): string {
        const platform = this.em.getPlatform();

        const table = platform.quoteIdentifier(this.entityMetadata.tableName);

        return this.entityMetadata.schema ? `${platform.quoteIdentifier(this.entityMetadata.schema)}.${table}` : table;
    }

    private getQuotedColumnName(propertyName: any): string {
        const property = this.entityMetadata.properties[propertyName];
        const platform = this.em.getPlatform();

        if (!property) {
            // Todo: Lançar VSRepoAdapterError
            throw new Error(`Property "${propertyName.toString()}" not found`);
        }
        if (property.fieldNames.length !== 1) {
            throw new Error("Expected a single-column property");
        }

        return platform.quoteIdentifier(property.fieldNames[0]!);
    }

    private get em(): Em {
        return (RequestContext.getEntityManager(this.connectionName) as Em) ?? this.defaultEm;
    }

    private get pkName(): string {
        return this.pkProp.name;
    }

    async runInTransaction<R>(fn: (tx: Em) => Promise<R>, options?: VSRepoTransactionOptions): Promise<R> {
        return await this.em.transactional(fn, {
            isolationLevel: options?.isolationLevel && resolveIsolationLevel(options.isolationLevel),
            signal: options?.timeoutMs ? AbortSignal.timeout(options.timeoutMs) : undefined,
        });
    }

    getDbClient(): Em {
        return this.em;
    }

    async query<R = any>(query: string, options?: AdapterQueryOptions): Promise<R> {
        const em: Em = options?.db ?? this.em;
        const args = options?.args ?? [];
        const modifying = options?.modifying ?? false;

        if (modifying) {
            const result = await em.execute<{
                affectedRows: number;
            }>(query, args, "run");

            return result.affectedRows as R;
        }

        const result = await em.execute(query, args, "all");
        return result as R;
    }

    findOne(where?: VSRepoWhere<Entity>, options?: AdapterMethodOptions<Entity>): Promise<Entity | null> {
        throw new Error("Method not implemented.");
    }

    findOneOrThrow(where?: VSRepoWhere<Entity>, options?: AdapterMethodOptions<Entity>): Promise<Entity> {
        throw new Error("Method not implemented.");
    }

    findMany(where?: VSRepoWhere<Entity>, options?: AdapterMethodOptions<Entity>): Promise<Entity[]> {
        throw new Error("Method not implemented.");
    }

    async save(obj: DeepPartial<Entity>, options?: SimpleAdapterMethodOptions<Entity>): Promise<Entity> {
        throw new Error("Method not implemented.");
    }

    saveMany(objs: DeepPartial<Entity>[], options?: SimpleAdapterMethodOptions<Entity>): Promise<Entity[]> {
        throw new Error("Method not implemented.");
    }

    create(obj: DeepPartial<Entity>, options?: SimpleAdapterMethodOptions<Entity>): Promise<Entity> {
        throw new Error("Method not implemented.");
    }

    async createMany(
        objs: DeepPartial<Entity>[],
        options?: WithIgnoreConflicts<RestrictAdapterMethodOptions<Entity>>,
    ): Promise<CountResult> {
        if (objs.length === 0) {
            return { count: 0 };
        }

        const em: Em = options?.db ?? this.em;

        const qb = em.createQueryBuilder(this.entity).insert(objs);

        if (options?.ignoreConflicts) {
            qb.onConflict().ignore();
        }

        const result = await qb.execute("run");

        return { count: result.affectedRows };
    }

    createManyReturning(
        objs: DeepPartial<Entity>[],
        options?: WithIgnoreConflicts<SimpleAdapterMethodOptions<Entity>>,
    ): Promise<Entity[]> {
        throw new Error("Method not implemented.");
    }

    delete(where: VSRepoWhere<Entity>, options?: SimpleAdapterMethodOptions<Entity>): Promise<Entity> {
        throw new Error("Method not implemented.");
    }

    async deleteMany(where: VSRepoWhere<Entity>, options?: RestrictAdapterMethodOptions<Entity>): Promise<CountResult> {
        const em: Em = options?.db ?? this.em;

        // Todo: Criar parser do where
        const result = await em.nativeDelete(this.entity, {});

        return { count: result };
    }

    deleteManyReturning(where: VSRepoWhere<Entity>, options?: SimpleAdapterMethodOptions<Entity>): Promise<Entity[]> {
        throw new Error("Method not implemented.");
    }

    update(
        where: VSRepoWhere<Entity>,
        obj: DeepPartial<Entity>,
        options?: SimpleAdapterMethodOptions<Entity>,
    ): Promise<Entity> {
        throw new Error("Method not implemented.");
    }

    async updateMany(
        where: VSRepoWhere<Entity>,
        obj: DeepPartial<Entity>,
        options?: RestrictAdapterMethodOptions<Entity>,
    ): Promise<CountResult> {
        const em: Em = options?.db ?? this.em;

        // Todo: Criar parser do where
        const result = await em.nativeUpdate(this.entity, {}, obj as any);

        return { count: result };
    }

    updateManyReturning(
        where: VSRepoWhere<Entity>,
        obj: DeepPartial<Entity>,
        options?: SimpleAdapterMethodOptions<Entity>,
    ): Promise<Entity[]> {
        throw new Error("Method not implemented.");
    }

    async count(where?: VSRepoWhere<Entity>, options?: RestrictAdapterMethodOptions<Entity>): Promise<number> {
        const em: Em = options?.db ?? this.em;

        // Todo: Criar parser do where
        return await em.count(this.entity, {});
    }

    async exists(where?: VSRepoWhere<Entity>, options?: RestrictAdapterMethodOptions<Entity>): Promise<boolean> {
        const em: Em = options?.db ?? this.em;

        // Todo: Criar parser do where
        const result = await em.findOne(this.entity, {}, { fields: [this.pkName] as any });
        return result !== null;
    }

    upsert(
        where: VSRepoWhere<Entity>,
        create: DeepPartial<Entity>,
        update: DeepPartial<Entity>,
        options?: SimpleAdapterMethodOptions<Entity>,
    ): Promise<Entity> {
        throw new Error("Method not implemented.");
    }

    incrementOne<K extends NumericKeys<Entity>>(
        field: K,
        value: NonNullable<UnwrapReference<Entity[K]>>,
        where: VSRepoWhere<Entity>,
        options?: SimpleAdapterMethodOptions<Entity>,
    ): Promise<Entity> {
        throw new Error("Method not implemented.");
    }

    decrementOne<K extends NumericKeys<Entity>>(
        field: K,
        value: NonNullable<UnwrapReference<Entity[K]>>,
        where: VSRepoWhere<Entity>,
        options?: SimpleAdapterMethodOptions<Entity>,
    ): Promise<Entity> {
        throw new Error("Method not implemented.");
    }

    multiplyOne<K extends NumericKeys<Entity>>(
        field: K,
        value: NonNullable<UnwrapReference<Entity[K]>>,
        where: VSRepoWhere<Entity>,
        options?: SimpleAdapterMethodOptions<Entity>,
    ): Promise<Entity> {
        throw new Error("Method not implemented.");
    }

    divideOne<K extends NumericKeys<Entity>>(
        field: K,
        value: NonNullable<UnwrapReference<Entity[K]>>,
        where: VSRepoWhere<Entity>,
        options?: SimpleAdapterMethodOptions<Entity>,
    ): Promise<Entity> {
        throw new Error("Method not implemented.");
    }

    private async atomicUpdateMany<K extends NumericKeys<Entity>>(
        operation: "+" | "-" | "*" | "/",
        field: K,
        value: NonNullable<UnwrapReference<Entity[K]>>,
        where: VSRepoWhere<Entity>,
        options: RestrictAdapterMethodOptions<Entity> | undefined,
    ): Promise<CountResult> {
        const em: Em = options?.db ?? this.em;

        // Todo: Criar parser do where
        const result = await em.nativeUpdate(this.entity, {}, {
            [field]: raw(`${this.getQuotedColumnName(field)} ${operation} ?`, [value]),
        } as any);

        return { count: result };
    }

    async incrementMany<K extends NumericKeys<Entity>>(
        field: K,
        value: NonNullable<UnwrapReference<Entity[K]>>,
        where: VSRepoWhere<Entity>,
        options?: RestrictAdapterMethodOptions<Entity>,
    ): Promise<CountResult> {
        return await this.atomicUpdateMany("+", field, value, where, options);
    }

    async decrementMany<K extends NumericKeys<Entity>>(
        field: K,
        value: NonNullable<UnwrapReference<Entity[K]>>,
        where: VSRepoWhere<Entity>,
        options?: RestrictAdapterMethodOptions<Entity>,
    ): Promise<CountResult> {
        return await this.atomicUpdateMany("-", field, value, where, options);
    }

    async multiplyMany<K extends NumericKeys<Entity>>(
        field: K,
        value: NonNullable<UnwrapReference<Entity[K]>>,
        where: VSRepoWhere<Entity>,
        options?: RestrictAdapterMethodOptions<Entity>,
    ): Promise<CountResult> {
        return await this.atomicUpdateMany("*", field, value, where, options);
    }

    async divideMany<K extends NumericKeys<Entity>>(
        field: K,
        value: NonNullable<UnwrapReference<Entity[K]>>,
        where: VSRepoWhere<Entity>,
        options?: RestrictAdapterMethodOptions<Entity>,
    ): Promise<CountResult> {
        return await this.atomicUpdateMany("/", field, value, where, options);
    }

    private async aggregate(
        operation: "sum" | "avg" | "min" | "max",
        field: NumericKeys<Entity>,
        where: VSRepoWhere<Entity> | undefined,
        options: RestrictAdapterMethodOptions<Entity> | undefined,
    ): Promise<number | null> {
        const em: Em = options?.db ?? this.em;

        // Todo: Criar parser do where
        const result = await em
            .createQueryBuilder(this.entity)
            .select(raw(`${operation}(${this.getQuotedColumnName(field)}) as aggregated`))
            .where({})
            .execute<{ aggregated: unknown }>("get");

        return result.aggregated != null ? Number(result.aggregated) : null;
    }

    async sum(
        field: NumericKeys<Entity>,
        where?: VSRepoWhere<Entity>,
        options?: RestrictAdapterMethodOptions<Entity>,
    ): Promise<number | null> {
        return await this.aggregate("sum", field, where, options);
    }

    async average(
        field: NumericKeys<Entity>,
        where?: VSRepoWhere<Entity>,
        options?: RestrictAdapterMethodOptions<Entity>,
    ): Promise<number | null> {
        return await this.aggregate("avg", field, where, options);
    }

    async min(
        field: NumericKeys<Entity>,
        where?: VSRepoWhere<Entity>,
        options?: RestrictAdapterMethodOptions<Entity>,
    ): Promise<number | null> {
        return await this.aggregate("min", field, where, options);
    }

    async max(
        field: NumericKeys<Entity>,
        where?: VSRepoWhere<Entity>,
        options?: RestrictAdapterMethodOptions<Entity>,
    ): Promise<number | null> {
        return await this.aggregate("max", field, where, options);
    }

    override getPkName(): string {
        return this.pkName;
    }

    getPlaceholder(index: number): string {
        throw new Error("Method not implemented.");
    }
}

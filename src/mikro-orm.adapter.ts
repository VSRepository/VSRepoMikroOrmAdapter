import {
    AdapterErrorCode,
    AdapterMethodOptions,
    AdapterQueryOptions,
    CountResult,
    DeepPartial,
    NumericKeys,
    RestrictAdapterMethodOptions,
    SimpleAdapterMethodOptions,
    UnwrapReference,
    VSRepoAdapter,
    VSRepoAdapterError,
    VSRepoTransactionOptions,
    VSRepoWhere,
    WithIgnoreConflicts,
} from "vsrepo";
import { MikroOrmConfig } from "./types/mikro-orm-config.type.js";
import { resolveIsolationLevel } from "./resolvers/isolation-level.resolver.js";
import { SqlEntityManager, EntityMetadata, EntityName, EntityProperty, raw, LockMode } from "@mikro-orm/sql";

export class VSRepoMikroOrmAdapter<
    Entity,
    Em extends SqlEntityManager = SqlEntityManager,
> extends VSRepoAdapter<Entity> {
    declare configType?: MikroOrmConfig<Entity>;

    private readonly defaultEm: Em;
    private readonly entity: EntityName;
    private readonly pkProp: EntityProperty;
    private readonly entityMetadata: EntityMetadata;

    constructor(em: Em, config: MikroOrmConfig<Entity>) {
        super();

        this.defaultEm = em;
        this.entity = config.entity;

        this.entityMetadata = em.getMetadata(this.entity);

        this.pkProp = this.entityMetadata.getPrimaryProp();

        // Todo: calcular provider e lançar em providers nao suportados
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
        return this.defaultEm.getContext();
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

    async findOne(where?: VSRepoWhere<Entity>, options?: AdapterMethodOptions<Entity>): Promise<Entity | null> {
        const em: Em = options?.db ?? this.em;

        // Todo: respeitar o relations/relationsOptions/select/pagination/order fornecido e criar o parser do where
        return await em.findOne(this.entity, where);
    }

    async findOneOrThrow(where?: VSRepoWhere<Entity>, options?: AdapterMethodOptions<Entity>): Promise<Entity> {
        const em: Em = options?.db ?? this.em;

        // Todo: respeitar o relations/relationsOptions/select/pagination/order fornecido e criar o parser do where
        // Todo: criar mapper de erro para converter erros do Mikro ORM em VSRepoAdapterError
        return await em.findOneOrFail(this.entity, where);
    }

    async findMany(where?: VSRepoWhere<Entity>, options?: AdapterMethodOptions<Entity>): Promise<Entity[]> {
        const em: Em = options?.db ?? this.em;

        // Todo: respeitar o relations/relationsOptions/select/pagination/order fornecido e criar o parser do where
        return await em.find(this.entity, where);
    }

    private async runTransactional<R>(em: Em | undefined, fn: (tx: Em) => Promise<R>): Promise<R> {
        const manager = em ?? this.em;

        return await (manager.isInTransaction() ? fn(manager) : manager.transactional(fn));
    }

    /**
     * `createManyReturning` com `ignoreConflicts` depende de `INSERT ... ON CONFLICT DO NOTHING ... RETURNING`,
     * para devolver apenas as linhas realmente inseridas. Rejeita com `NOT_SUPPORTED` nos bancos sem `RETURNING`
     * (ex: MySQL e SQL Server), em vez de devolver linhas que não foram criadas.
     */
    private assertIgnoreConflictsReturningSupported(db: Em | undefined): void {
        const platform = (db ?? this.em).getPlatform();

        if (platform.usesReturningStatement()) return;

        throw new VSRepoAdapterError(
            "The 'ignoreConflicts' option of 'createManyReturning' is not supported by this database, since it " +
                "requires INSERT ... ON CONFLICT DO NOTHING ... RETURNING to know which rows were actually inserted. " +
                "Remove 'ignoreConflicts' to run it without skipping conflicts.",
            AdapterErrorCode.NOT_SUPPORTED,
            null,
        );
    }

    async save(obj: DeepPartial<Entity>, options?: SimpleAdapterMethodOptions<Entity>): Promise<Entity> {
        const data = obj as any;
        const pk = data[this.pkName];

        return await this.runTransactional(options?.db, async tx => {
            const existing = pk === undefined ? null : await tx.findOne(this.entity, pk);

            let entity;

            if (existing) {
                entity = tx.assign(existing, data, { ignoreUndefined: true });
            } else {
                entity = tx.create(this.entity, data);
            }

            await tx.flush();

            if (options?.relations || options?.select) {
                // Todo: respeitar o relations/relationsOptions/select fornecido
                const found = await tx.findOne(this.entity, entity[this.pkName]);

                if (!found) {
                    // Todo: lançar VSRepoAdapterError
                    throw new Error("Entity not found");
                }

                return found;
            }

            return entity;
        });
    }

    async saveMany(objs: DeepPartial<Entity>[], options?: SimpleAdapterMethodOptions<Entity>): Promise<Entity[]> {
        if (objs.length === 0) return [];

        return await this.runTransactional(options?.db, async tx => {
            const saved: Entity[] = [];

            for (const obj of objs) {
                saved.push(await this.save(obj, { ...options, db: tx }));
            }

            return saved;
        });
    }

    async create(obj: DeepPartial<Entity>, options?: SimpleAdapterMethodOptions<Entity>): Promise<Entity> {
        return await this.runTransactional(options?.db, async tx => {
            const entity = tx.create(this.entity, obj as any);

            await tx.flush();

            if (options?.relations || options?.select) {
                // Todo: respeitar o relations/relationsOptions/select fornecido
                const found = await tx.findOne(this.entity, entity[this.pkName]);

                if (!found) {
                    // Todo: lançar VSRepoAdapterError
                    throw new Error("Entity not found");
                }

                return found;
            }

            // * O fim da transação já faz o flush, então a entidade já volta com id
            return entity;
        });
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

    async createManyReturning(
        objs: DeepPartial<Entity>[],
        options?: WithIgnoreConflicts<SimpleAdapterMethodOptions<Entity>>,
    ): Promise<Entity[]> {
        if (options?.ignoreConflicts) {
            this.assertIgnoreConflictsReturningSupported(options.db);
        }

        if (objs.length === 0) return [];

        return await this.runTransactional(options?.db, async tx => {
            let pks: unknown[];

            if (options?.ignoreConflicts) {
                const rows = await tx
                    .createQueryBuilder(this.entity)
                    .insert(objs)
                    .onConflict()
                    .ignore()
                    .returning([this.pkName])
                    .execute<any[]>("all");

                pks = rows.map(row => row[this.pkName]);
            } else {
                pks = await tx.insertMany(this.entity, objs);
            }

            if (pks.length === 0) return [];

            return await tx.find(this.entity, pks);
        });
    }

    async delete(where: VSRepoWhere<Entity>, options?: SimpleAdapterMethodOptions<Entity>): Promise<Entity> {
        return await this.runTransactional(options?.db, async tx => {
            // Todo: respeitar o relations/relationsOptions/select fornecido e criar o parser do where
            const entity = await tx.findOne(this.entity, where);

            if (!entity) {
                // Todo: lançar VSRepoAdapterError
                throw new Error("Entity not found");
            }

            tx.remove(entity);
            await tx.flush();

            return entity;
        });
    }

    async deleteMany(where: VSRepoWhere<Entity>, options?: RestrictAdapterMethodOptions<Entity>): Promise<CountResult> {
        const em: Em = options?.db ?? this.em;

        // Todo: Criar parser do where
        const result = await em.nativeDelete(this.entity, where);

        return { count: result };
    }

    async deleteManyReturning(
        where: VSRepoWhere<Entity>,
        options?: SimpleAdapterMethodOptions<Entity>,
    ): Promise<Entity[]> {
        return await this.runTransactional(options?.db, async tx => {
            // Todo: Criar parser do where
            const entities = await tx.find(this.entity, where);

            for (const entity of entities) {
                tx.remove(entity);
            }

            await tx.flush();

            return entities;
        });
    }

    async update(
        where: VSRepoWhere<Entity>,
        obj: DeepPartial<Entity>,
        options?: SimpleAdapterMethodOptions<Entity>,
    ): Promise<Entity> {
        return await this.runTransactional(options?.db, async tx => {
            // Todo: respeitar o relations/relationsOptions/select fornecido e criar o parser do where
            const entity = await tx.findOne(this.entity, where);

            if (!entity) {
                // Todo: lançar VSRepoAdapterError
                throw new Error("Entity not found");
            }

            tx.assign(entity, obj as any, { ignoreUndefined: true });

            await tx.flush();

            return entity;
        });
    }

    async updateMany(
        where: VSRepoWhere<Entity>,
        obj: DeepPartial<Entity>,
        options?: RestrictAdapterMethodOptions<Entity>,
    ): Promise<CountResult> {
        const em: Em = options?.db ?? this.em;

        // Todo: Criar parser do where
        const result = await em.nativeUpdate(this.entity, where, obj as any);

        return { count: result };
    }

    async updateManyReturning(
        where: VSRepoWhere<Entity>,
        obj: DeepPartial<Entity>,
        options?: SimpleAdapterMethodOptions<Entity>,
    ): Promise<Entity[]> {
        return await this.runTransactional(options?.db, async tx => {
            // Todo: Criar parser do where
            // ? Avaliar necessidade do PESSIMISTIC_WRITE
            const entities = await tx.find(this.entity, where, { lockMode: LockMode.PESSIMISTIC_WRITE });

            const pks = entities.map(_ => _[this.pkName]);

            if (pks.length === 0) return [];

            await tx.nativeUpdate(this.entity, pks, obj as any);

            // Todo: Respeitar o relations/relationsOptions/select fornecido
            return await tx.find(this.entity, pks, { refresh: true });
        });
    }

    async count(where?: VSRepoWhere<Entity>, options?: RestrictAdapterMethodOptions<Entity>): Promise<number> {
        const em: Em = options?.db ?? this.em;

        // Todo: Criar parser do where
        return await em.count(this.entity, where);
    }

    async exists(where?: VSRepoWhere<Entity>, options?: RestrictAdapterMethodOptions<Entity>): Promise<boolean> {
        const em: Em = options?.db ?? this.em;

        // Todo: Criar parser do where
        const result = await em.findOne(this.entity, where, { fields: [this.pkName] as any });
        return result !== null;
    }

    async upsert(
        where: VSRepoWhere<Entity>,
        create: DeepPartial<Entity>,
        update: DeepPartial<Entity>,
        options?: SimpleAdapterMethodOptions<Entity>,
    ): Promise<Entity> {
        return await this.runTransactional(options?.db, async tx => {
            // Todo: criar parser do where
            const existing = await tx.findOne(this.entity, where);

            const entity = existing
                ? tx.assign(existing, update as any, { ignoreUndefined: true })
                : tx.create(this.entity, create as any);

            await tx.flush();

            if (options?.relations || options?.select) {
                // Todo: respeitar o relations/relationsOptions/select fornecido
                const found = await tx.findOne(this.entity, entity[this.pkName]);

                if (!found) {
                    // Todo: lançar VSRepoAdapterError
                    throw new Error("Entity not found");
                }

                return found;
            }

            return entity;
        });
    }

    private async atomicUpdate<K extends NumericKeys<Entity>>(
        operation: "+" | "-" | "*" | "/",
        field: K,
        value: NonNullable<UnwrapReference<Entity[K]>>,
        where: VSRepoWhere<Entity>,
        options: SimpleAdapterMethodOptions<Entity> | undefined,
    ): Promise<Entity> {
        return await this.runTransactional(options?.db, async tx => {
            // Todo: respeitar o relations/relationsOptions/select fornecido e criar o parser do where
            const entity = await tx.findOne(this.entity, where);

            if (!entity) {
                // Todo: lançar VSRepoAdapterError
                throw new Error("Entity not found");
            }

            entity[field] = raw(`${this.getQuotedColumnName(field)} ${operation} ?`, [value]);

            await tx.flush();

            return entity;
        });
    }

    async incrementOne<K extends NumericKeys<Entity>>(
        field: K,
        value: NonNullable<UnwrapReference<Entity[K]>>,
        where: VSRepoWhere<Entity>,
        options?: SimpleAdapterMethodOptions<Entity>,
    ): Promise<Entity> {
        return await this.atomicUpdate("+", field, value, where, options);
    }

    async decrementOne<K extends NumericKeys<Entity>>(
        field: K,
        value: NonNullable<UnwrapReference<Entity[K]>>,
        where: VSRepoWhere<Entity>,
        options?: SimpleAdapterMethodOptions<Entity>,
    ): Promise<Entity> {
        return await this.atomicUpdate("-", field, value, where, options);
    }

    async multiplyOne<K extends NumericKeys<Entity>>(
        field: K,
        value: NonNullable<UnwrapReference<Entity[K]>>,
        where: VSRepoWhere<Entity>,
        options?: SimpleAdapterMethodOptions<Entity>,
    ): Promise<Entity> {
        return await this.atomicUpdate("*", field, value, where, options);
    }

    async divideOne<K extends NumericKeys<Entity>>(
        field: K,
        value: NonNullable<UnwrapReference<Entity[K]>>,
        where: VSRepoWhere<Entity>,
        options?: SimpleAdapterMethodOptions<Entity>,
    ): Promise<Entity> {
        return await this.atomicUpdate("/", field, value, where, options);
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
        const result = await em.nativeUpdate(this.entity, where, {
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
            .where(where as any)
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
        // Todo: Retornar placeholder baseado no driver
        throw new Error("Method not implemented.");
    }
}

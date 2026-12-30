import {
    AdapterErrorCode,
    DeepPartial,
    NumericKeys,
    Ordering,
    Pagination,
    UnwrapReference,
    VSLogger,
    VSLogLevel,
    VSRepoAdapter,
    VSRepoAdapterError,
    VSRepoEntityFields,
    VSRepoTransactionOptions,
    VSRepoWhere,
    WithIgnoreConflicts,
    getSqlitePlaceholder,
} from "vsrepo";
import { MikroOrmConfig, MikroOrmGlobalConfig, MikroOrmLockMode } from "./types/mikro-orm-config.type.js";
import { MikroOrmProvider } from "./types/mikro-orm-provider.type.js";
import { resolveProvider } from "./resolvers/resolve-provider.resolver.js";
import { openTransaction, runMikroOrmTransaction } from "./utils/run-transaction.util.js";
import { definedKeys, fillInsertRows, isInlineEmbedded } from "./utils/fill-insert-rows.util.js";
import { findWithRelations, loadRelations } from "./utils/load-relations.util.js";
import { withLoggerContext } from "./utils/with-logger-context.util.js";
import { mapMikroOrmError } from "./resolvers/map-mikro-orm-error.resolver.js";
import { parseMikroOrmWhere, usesIgnoreCaseOrToMany, WhereParserOptions } from "./parsers/where.parser.js";
import { parseMikroOrmOrderBy } from "./parsers/order-by.parser.js";
import { resolveRelationsToPopulate } from "./utils/relations-to-populate.util.js";
import { resolveAssignableData } from "./utils/assignable-data.util.js";
import { omitUndefined } from "./utils/omit-undefined.util.js";
import { primaryKeyOf } from "./utils/primary-key.util.js";
import { relationsWithGlobalFilters } from "./utils/relations-with-global-filters.util.js";
import { isStale, loadedEntity, loadedFields, staleCollections } from "./utils/loaded-state.util.js";
import { describeEntityFields } from "./utils/entity-fields.util.js";
import { parseMikroOrmPagination } from "./parsers/pagination.parser.js";
import { MikroOrmReadOptions, ReadInput, resolveMikroOrmReadOptions } from "./resolvers/read-options.resolver.js";
import {
    OptimisticCheck,
    pickCountOptions,
    pickScopeOptions,
    ResolvedAdapterOptions,
    resolveAdapterOptions,
} from "./resolvers/adapter-options.resolver.js";
import {
    QueryHelper,
    Collection,
    EntityKey,
    EntityMetadata,
    EntityName,
    EntityProperty,
    FilterOptions,
    helper,
    isRaw,
    LockMode,
    LoggingOptions,
    QueryFlag,
    raw,
    ReferenceKind,
    ScalarReference,
    SqlEntityManager,
    Utils,
} from "@mikro-orm/sql";
import {
    MikroOrmMethodOptions,
    MikroOrmQueryOptions,
    RestrictMikroOrmMethodOptions,
    SimpleMikroOrmMethodOptions,
} from "./types/mikro-orm-method-options.type.js";
import { MikroOrmTypes } from "./types/mikro-orm-types.type.js";

/** Lock otimista de uma escrita: devolve a versão esperada para a entidade encontrada. Ver `prepareOptimistic`. */
type PreparedOptimisticCheck = (entity: object) => OptimisticCheck;

/**
 * @publicApi
 */
export class VSRepoMikroOrmAdapter<
    Entity,
    Em extends SqlEntityManager = SqlEntityManager,
> extends VSRepoAdapter<Entity> {
    declare configType?: MikroOrmConfig<Entity>;

    private readonly defaultEm: Em;
    private readonly entity: EntityName;
    private readonly pkProp: EntityProperty;
    private readonly entityMetadata: EntityMetadata;
    private readonly escapeLikeWildcards: boolean;
    private readonly manyReturningLockMode: MikroOrmLockMode;
    private readonly provider: MikroOrmProvider;
    private readonly supportsStandaloneOffset: boolean;
    private readonly logger: VSLogger;
    private readonly contextName?: string;

    constructor(em: Em, config: MikroOrmConfig<Entity>) {
        super();

        this.defaultEm = em;
        this.entity = config.entity;
        this.contextName = config.contextName;

        const globalConfig = VSRepoMikroOrmAdapter.globalConfigs.get(this.contextName) ?? {};

        this.entityMetadata = em.getMetadata(this.entity);

        this.pkProp = this.entityMetadata.getPrimaryProp();
        this.assertSinglePrimaryKey();

        this.escapeLikeWildcards = config.escapeLikeWildcards ?? globalConfig.escapeLikeWildcards ?? false;
        this.manyReturningLockMode =
            config.manyReturningLockMode ?? globalConfig.manyReturningLockMode ?? LockMode.PESSIMISTIC_WRITE;

        this.provider = resolveProvider(em.getPlatform(), config.provider ?? globalConfig.provider);
        this.assertLikeEscapeSupported();

        this.logger = new VSLogger(
            config.logLevel ?? globalConfig.logLevel ?? VSLogLevel.WARN,
            `<${this.entityMetadata.className}>` + this.constructor.name + "Logger",
        );

        // SQLite e MySQL/MariaDB não aceitam `OFFSET` sem `LIMIT`; os demais (PostgreSQL, SQL Server, Oracle) aceitam.
        this.supportsStandaloneOffset = this.provider !== "sqlite" && this.provider !== "mysql";

        this.logger.logInfo(
            `${this.constructor.name} initialized (pkName: '${this.pkName}', provider: '${this.provider}')`,
        );
    }

    /** Global configs by context name. The default context has no name (`undefined`). */
    private static readonly globalConfigs = new Map<string | undefined, MikroOrmGlobalConfig>();

    /**
     * Sets defaults (`provider`, `escapeLikeWildcards`, `manyReturningLockMode`, `logLevel`) for every adapter
     * created **after** this call. It replaces the previous global config, and the config passed to each adapter's
     * constructor takes precedence.
     *
     * @param contextName Only applies to the adapters with the same `contextName`. Without it, applies to the ones
     * that don't have a `contextName`.
     */
    static override setGlobalConfig(globalConfig: MikroOrmGlobalConfig, contextName?: string): void {
        this.globalConfigs.set(contextName, globalConfig);
    }

    /**
     * Opens a direct transaction from an `EntityManager`, without requiring an adapter instance. If `db` is already
     * a transaction, it opens a nested transaction (a savepoint) within it.
     */
    static override async execInTransaction<R>(
        db: SqlEntityManager,
        fn: (tx: SqlEntityManager) => Promise<R>,
        options?: Omit<VSRepoTransactionOptions<MikroOrmTypes>, "db">,
    ): Promise<R> {
        return await runMikroOrmTransaction(db, fn, options, "execInTransaction");
    }

    /**
     * Returns an `EntityManager` that works outside of any active transaction, from `db` (the root `EntityManager`
     * or a transaction one).
     *
     * Mikro ORM resolves an `EntityManager` to the transaction active in the async context (`TransactionContext`),
     * so while a transaction is open even the root `EntityManager` keeps running inside it, and its `transactional()`
     * opens a save point in it. The returned one is a fork that ignores that context (and the `RequestContext`): it
     * takes part in no transaction, runs its queries on a connection of its own, can't see what the active
     * transaction hasn't committed, and a transaction opened from it (with `execInTransaction` or
     * `runInTransaction({ db })`) is a new, independent one. Its identity map starts empty, so it never holds
     * uncommitted entities of the active transaction.
     *
     * It is what `@vsrepo/nestjs` uses for the `REQUIRES_NEW` and `NOT_SUPPORTED` propagations. On databases with a
     * single connection (SQLite, SQL.js, libSQL, PGlite), running a query on it while a transaction is open waits for
     * that transaction to end.
     */
    static override detachDbClient(db: SqlEntityManager): SqlEntityManager {
        return db.fork({ disableContextResolution: true, clear: true, useContext: false });
    }

    private getQuotedColumnName(propertyName: any): string {
        const property = this.entityMetadata.properties[propertyName];
        // Sem passar pelo `this.em`, que valida o contexto mesmo quando a chamada recebeu um `db`.
        const platform = this.defaultEm.getPlatform();

        if (!property) {
            throw new VSRepoAdapterError(
                `Property "${propertyName.toString()}" not found on ${this.entityMetadata.className}`,
                AdapterErrorCode.FIELD_NOT_FOUND,
                null,
            );
        }
        if (property.fieldNames.length !== 1) {
            throw new VSRepoAdapterError(
                `Property "${propertyName.toString()}" of ${this.entityMetadata.className} must map to a single column`,
                AdapterErrorCode.NOT_SUPPORTED,
                null,
            );
        }

        return platform.quoteIdentifier(property.fieldNames[0]!);
    }

    /**
     * Roda `fn` e converte qualquer erro do MikroORM (ou do driver) em `VSRepoAdapterError`. Erros que não são do
     * MikroORM (ex: lançados pelo usuário dentro de uma transação) seguem intactos, ver `mapMikroOrmError`.
     */
    private async withErrorMapping<R>(operation: string, fn: () => Promise<R>, signal?: AbortSignal): Promise<R> {
        try {
            return await fn();
        } catch (error) {
            throw mapMikroOrmError(error, operation, signal);
        }
    }

    /**
     * Loga em `DEBUG` o que `build` devolve. O `build` só roda com o nível `DEBUG` ligado, então resolver os
     * argumentos só para logar não custa nada nos demais níveis. Um erro ao montar ou serializar o log (ex: um
     * objeto com referência circular) nunca derruba a operação.
     */
    private debug(build: () => [string, any?]): void {
        if (this.logger.getLogLevel() > VSLogLevel.DEBUG) return;

        try {
            this.logger.logDebug(...build());
        } catch {
            // o log é só informativo
        }
    }

    private get em(): Em {
        return this.defaultEm.getContext();
    }

    private get pkName(): string {
        return this.pkProp.name;
    }

    /** Converte o `Pagination` do usuário em `limit`/`offset` do Mikro ORM. */
    private parsePagination(pagination: Pagination | undefined) {
        return parseMikroOrmPagination(pagination, { supportsStandaloneOffset: this.supportsStandaloneOffset });
    }

    /** Converte o `where` do usuário (`VSRepoWhere`) em um `where` do Mikro ORM. */
    /**
     * O query builder do Oracle no MikroORM monta as colunas de um `INSERT` em lote só com as chaves da PRIMEIRA linha:
     * as colunas que aparecem apenas nas outras linhas são descartadas em silêncio (ex: `author_id` e `published_at`
     * ficam nulos). Para evitar essa perda de dados, completa cada linha com as chaves que faltam, usando `DEFAULT`
     * (o mesmo que os outros bancos já fazem), de modo que a primeira linha tenha todas as colunas, inclusive as dos
     * embeddables. Nos demais bancos as linhas seguem como estão.
     */
    private normalizeInsertRows(objs: DeepPartial<Entity>[]): DeepPartial<Entity>[] {
        if (this.provider !== "oracledb" || objs.length < 2) return objs;

        const { properties } = this.entityMetadata;
        const rows = objs as Record<string, unknown>[];
        const keys = new Set(rows.flatMap(definedKeys));
        const hasEmbedded = [...keys].some(key => isInlineEmbedded(properties[key as EntityKey<Entity>]));

        if (!hasEmbedded && rows.every(row => definedKeys(row).length === keys.size)) return objs;

        return fillInsertRows(rows, properties) as DeepPartial<Entity>[];
    }

    /** Opções do parser de `where`, usadas tanto no `where` principal quanto no de `relationsOptions`. */
    private get whereParserOptions(): WhereParserOptions {
        return {
            escapeLikeWildcards: this.escapeLikeWildcards,
            provider: this.provider,
            quoteIdentifier: identifier => this.defaultEm.getPlatform().quoteIdentifier(identifier),
        };
    }

    private parseWhere(where: VSRepoWhere<Entity> | undefined): any {
        return parseMikroOrmWhere(where, this.entityMetadata, this.whereParserOptions);
    }

    /**
     * `where` do `nativeUpdate`/`nativeDelete`. O MySQL e o MariaDB não aceitam uma subquery direta na tabela que está
     * sendo alterada (erro 1093), então neles um filtro com `ignoreCase` ou em uma relação to-many vai em uma subquery
     * envolvida em outra.
     */
    private async parseBulkWhere(where: VSRepoWhere<Entity>, em: Em, scope: Record<string, unknown>): Promise<any> {
        if (this.provider !== "mysql") return await this.parseBulkWithoutSubquery(where, em, scope);
        if (!usesIgnoreCaseOrToMany(where)) return this.parseWhere(where);

        const qb = em
            .createQueryBuilder(this.entity)
            .select(this.pkName as any)
            .where(this.parseWhere(where));

        if (typeof scope.schema === "string") qb.withSchema(scope.schema);

        // Sem o `distinct`, o otimizador do MariaDB funde as subqueries e, quando a PK tem conversão em SQL, devolve
        // todas as linhas.
        qb.distinct();

        // O `nativeUpdate`/`nativeDelete` não aplica os filtros globais das relações dentro de um SQL cru.
        await qb.applyJoinedFilters(em, scope.filters as FilterOptions | undefined);

        const { sql: rawSql, params } = qb.toRaw();
        const alias = em.getPlatform().quoteIdentifier("vsrepo_matched");
        // Com uma condição constante (ex: `1 = 0`, de um `in: []`), o MySQL dá o erro 1093 mesmo com a subquery dupla.
        // `rand()` dá o mesmo resultado sem ser constante.
        const sql = rawSql.replace(/\b1 = ([01])\b/g, (_, value) => (value === "1" ? "rand() >= 0" : "rand() < 0"));

        return {
            [this.pkName]: {
                $in: raw(`(select ${this.getQuotedColumnName(this.pkName as any)} from (${sql}) ${alias})`, [
                    ...params,
                ]),
            },
        };
    }

    /**
     * O `ignoreCase` cita o alias da tabela, que um `UPDATE`/`DELETE` só tem quando o filtro precisa de um join: nesse
     * caso, o Mikro ORM põe a consulta em uma subquery. Sem o join, a coluna vai sem o alias.
     */
    private async parseBulkWithoutSubquery(
        where: VSRepoWhere<Entity>,
        em: Em,
        scope: Record<string, unknown>,
    ): Promise<any> {
        const options = this.whereParserOptions;
        let ignoreCase = false;

        const mikroWhere = parseMikroOrmWhere(where, this.entityMetadata, {
            ...options,
            onRootIgnoreCase: () => (ignoreCase = true),
        });

        if (!ignoreCase) return mikroWhere;

        // Um filtro global da entidade também pode criar o join.
        const probe = em.createQueryBuilder(this.entity).delete(mikroWhere);
        await probe.applyFilters(scope.filters as FilterOptions | undefined);
        const hasAlias = probe.hasFlag(QueryFlag.DELETE_SUB_QUERY);

        return parseMikroOrmWhere(where, this.entityMetadata, { ...options, rootAlias: hasAlias });
    }

    /**
     * Converte o `select`, o `relations` e o `relationsOptions` nas opções de leitura do Mikro ORM (`fields`,
     * `populate`, ...). Devolve `undefined` quando não há nada a carregar.
     */
    private resolveRead(options: ReadInput<Entity> | undefined): MikroOrmReadOptions | undefined {
        return resolveMikroOrmReadOptions(options, this.entityMetadata, this.whereParserOptions);
    }

    private pkOf(entity: Entity): unknown {
        return (entity as Record<string, unknown>)[this.pkName];
    }

    /** Opções do `em.create`: o `schema` do `adapterOptions`, para a entidade ser persistida no schema pedido. */
    private createOptions(scope: Record<string, unknown>): { schema: string } | undefined {
        return typeof scope.schema === "string" ? { schema: scope.schema } : undefined;
    }

    /**
     * Cria a entidade com `em.create` garantindo que ela vire um `INSERT`. Quando já existe uma entidade com a PK
     * no identity map, o `em.create` não cria nada: reaproveita a que está lá e faz merge dos dados. Dois casos:
     *
     * - Entidade carregada: o merge não gera `INSERT` e o duplicado passaria em silêncio (e a entidade devolvida
     *   ficaria diferente do banco). Falha aqui com `UNIQUE_CONSTRAINT_VIOLATION`, como o banco falharia.
     * - Referência não inicializada (`getReference`): ela não prova que o registro existe, e é comum criar o
     *   registro que já foi referenciado por outro. Mas o `em.create` a reaproveita com o snapshot só da PK, então
     *   o `flush` gera um `UPDATE` que não acha linha nenhuma e nada é gravado. Aqui o snapshot é descartado, e a
     *   mesma instância (que quem a referenciou continua segurando) é gravada como nova. Se a linha já existir, o
     *   banco rejeita o `INSERT` como em qualquer duplicado.
     */
    private createEntity(
        operation: string,
        tx: Em,
        data: Record<string, unknown>,
        scope: Record<string, unknown>,
    ): Entity {
        const pk = primaryKeyOf(data, this.entityMetadata);

        const managed =
            pk === undefined
                ? undefined
                : tx
                      .getUnitOfWork()
                      .getById(this.entity, pk, typeof scope.schema === "string" ? scope.schema : undefined);

        if (managed && helper(managed).__initialized) {
            throw new VSRepoAdapterError(
                `'${operation}' failed: an entity '${this.entityMetadata.className}' with ${this.pkName} ` +
                    `'${typeof pk === "object" ? JSON.stringify(pk) : String(pk as string | number | bigint)}' ` +
                    `is already managed by this EntityManager, so a duplicate would be merged instead of inserted`,
                AdapterErrorCode.UNIQUE_CONSTRAINT_VIOLATION,
                null,
            );
        }

        const entity = tx.create(this.entity, data, this.createOptions(scope));

        // Sem snapshot, o UnitOfWork trata a entidade como nova (INSERT, hooks `beforeCreate`/`onCreate`, versão).
        if (managed) helper(entity).__originalEntityData = undefined;

        return entity;
    }

    private notFound(): VSRepoAdapterError {
        return new VSRepoAdapterError(`${this.entityMetadata.className} not found`, AdapterErrorCode.NOT_FOUND, null);
    }

    /**
     * Busca o primeiro registro que bate com o `where` fornecido pelo usuário, usando `find` com `limit: 1`.
     *
     * Diferente do `findOne` do Mikro ORM, aceita `where` vazio (ou `undefined`) e respeita `order` e `offset`,
     * então devolve o primeiro registro da ordenação pedida. Para buscar por chave primária, use o `findOne`
     * do Mikro ORM, que aproveita o identity map.
     */
    private async findFirst(
        em: Em,
        mikroWhere: any,
        options?: {
            operation?: string;
            order?: Ordering<Entity>;
            offset?: number;
            read?: MikroOrmReadOptions;
            /** Opções extras do `find` (`adapterOptions`: escopo e lock pessimista). */
            find?: Record<string, unknown>;
            /** Lock otimista: confere a versão da entidade lida. */
            optimistic?: OptimisticCheck | PreparedOptimisticCheck;
        },
    ): Promise<Entity | null> {
        // A checagem de versão precisa da coluna de versão, mesmo que o `select` não a peça.
        const version = this.entityMetadata.versionProperty;
        const read =
            version && options?.optimistic && options.read?.fields && !options.read.fields.includes(version)
                ? { ...options.read, fields: [...options.read.fields, version] }
                : options?.read;

        const findOptions = {
            orderBy: parseMikroOrmOrderBy(options?.order) as any,
            ...this.parsePagination({ limit: 1, offset: options?.offset }),
            ...(read as any),
            ...options?.find,
        };

        if (options?.operation) {
            this.debug(() => [`Resolved find args for ${options.operation}:`, { where: mikroWhere, ...findOptions }]);
        }

        const [entity] = await findWithRelations<Entity>(em, this.entity, mikroWhere, findOptions);

        if (entity && options?.optimistic) {
            const check = typeof options.optimistic === "function" ? options.optimistic(entity) : options.optimistic;

            await em.lock(entity, LockMode.OPTIMISTIC, check);
        }

        return (entity as Entity | undefined) ?? null;
    }

    /**
     * Busca de novo os registros de `pks`, dentro da mesma transação, com o que `read` pede.
     *
     * Roda no próprio `tx` (e não num fork), com `refresh`: assim as entidades devolvidas ficam no identity map
     * do EM do usuário (o fim do `transactional` as funde nele), e a instância que o usuário já tinha é a mesma
     * devolvida e já vem atualizada.
     */
    private async readByPks(
        tx: Em,
        pks: unknown[],
        read: MikroOrmReadOptions,
        scope?: Record<string, unknown>,
    ): Promise<Entity[]> {
        // A coluna de versão sempre é relida: se o registro foi escrito por outro EM (o fork do `writeThenRead`), a
        // instância gerenciada ficaria com a versão antiga e o próximo `flush` falharia com `OptimisticLockError`.
        const version = this.entityMetadata.versionProperty;
        const fields =
            read.fields && version && !read.fields.includes(version) ? [...read.fields, version] : read.fields;

        const loaded = await this.fieldsToReload(tx, pks, fields, scope);

        const options = {
            ...(read as any),
            // Sem `fields`, só faltam as colunas lazy, que vão no `populate`.
            ...(!fields && loaded.length > 0 && { populate: [...(read.populate ?? []), ...loaded] }),
            fields: fields && [...new Set([...fields, ...loaded])],
            ...scope,
            refresh: true,
        };
        const found = await findWithRelations<Entity>(tx, this.entity, pks, options);

        if (found.length === pks.length || scope?.filters === false) return found;

        // A escrita pode ter feito o registro cair num filtro global (ex: soft delete), e ele precisa voltar assim mesmo.
        // Os filtros das relations vão no filtro de cada uma: aplicados pelo Mikro ORM, eles juntariam o próprio registro
        // na carga dos filhos e esvaziariam a coleção.
        const relationLoads = await relationsWithGlobalFilters(
            tx,
            this.entityMetadata,
            read,
            scope?.filters as FilterOptions,
        );

        return await findWithRelations<Entity>(tx, this.entity, pks, { ...options, relationLoads, filters: false });
    }

    /**
     * Os campos fora de `fields` que o usuário já tinha carregado nos registros de `pks`, para a releitura também os trazer. Sem eles, a
     * instância ficaria com os valores antigos e a versão nova, e o próximo `flush` desfaria a escrita sem que o lock
     * otimista percebesse.
     *
     * Se os registros têm campos diferentes carregados, cada grupo é relido aqui, e o resultado é vazio: a releitura
     * conjunta traria para uns o que só os outros tinham.
     */
    private async fieldsToReload(
        tx: Em,
        pks: unknown[],
        fields: string[] | undefined,
        scope?: Record<string, unknown>,
    ): Promise<string[]> {
        const schema = typeof scope?.schema === "string" ? scope.schema : undefined;
        const entities = pks.map(pk =>
            loadedEntity(tx, this.entityMetadata, primaryKeyOf({ [this.pkName]: pk }, this.entityMetadata), schema),
        );
        const { properties } = this.entityMetadata;
        const missingIn = (entity: object | undefined) =>
            (entity ? loadedFields(entity) : []).filter(field =>
                fields ? !fields.includes(field) : properties[field as EntityKey<Entity>]?.lazy,
            );
        const missing = entities.map(missingIn);

        if (missing.every(names => names.join() === missing[0]!.join())) return missing[0] ?? [];

        await this.reload(
            tx,
            entities.filter((entity, i) => entity !== undefined && missing[i]!.length > 0) as object[],
            scope,
        );

        return [];
    }

    /** Relê os campos carregados de `entities`, com uma consulta por grupo de mesma classe, schema e campos. */
    private async reload(tx: Em, entities: object[], scope?: Record<string, unknown>): Promise<void> {
        const groups = Map.groupBy(entities, entity => {
            const { __meta: meta, __schema: schema } = helper(entity);

            return JSON.stringify([meta.uniqueName, schema, loadedFields(entity)]);
        });

        for (const group of groups.values()) {
            const { __meta: meta, __schema: schema } = helper(group[0]!);

            await tx.find(meta.class, group.map(entity => helper(entity).getPrimaryKey()) as any, {
                fields: loadedFields(group[0]!) as any,
                logging: scope?.logging as any,
                schema,
                // O registro já está carregado: um filtro só o deixaria desatualizado.
                filters: false,
                refresh: true,
            });
        }
    }

    /**
     * Atualiza em `tx` o que a escrita no `fork` mudou e o usuário já tinha carregado: as entidades relacionadas e as
     * coleções. Os campos de `written` ficam para a releitura do `readByPks`.
     */
    private async syncFromFork(
        tx: Em,
        fork: Em,
        written: Entity,
        read: MikroOrmReadOptions,
        scope?: Record<string, unknown>,
    ): Promise<void> {
        const stale: object[] = [];
        const collections: [mine: object, theirs: object, names: string[]][] = [];

        for (const theirs of fork.getUnitOfWork(false).getIdentityMap() as Iterable<object>) {
            const { __meta: meta, __schema: schema } = helper(theirs);
            const mine = loadedEntity(tx, meta, helper(theirs).getPrimaryKeys(), schema);

            if (!mine) continue;

            const isRoot = theirs === written;

            if (!isRoot && isStale(tx, mine, theirs)) stale.push(mine);

            // As que o `relations` pede já são recarregadas pela releitura.
            const names = staleCollections(mine, theirs).filter(
                name => !isRoot || !(read.populate as string[] | undefined)?.includes(name),
            );

            if (names.length > 0) collections.push([mine, theirs, names]);
        }

        await this.reload(tx, stale, scope);

        for (const [mine, theirs, names] of collections) {
            const sizeOf = (entity: object, name: string) =>
                (entity as Record<string, Collection<object>>)[name]!.getItems(false).length;

            await tx.populate(mine, names as any, { ...scope, refresh: true } as any);

            // Vazia só aqui, a coleção pode ser de um registro que a escrita fez cair num filtro (ver `readByPks`).
            const populate = names.filter(name => sizeOf(mine, name) === 0 && sizeOf(theirs, name) > 0);

            if (populate.length === 0 || scope?.filters === false) continue;

            const { __meta: meta } = helper(mine);
            const relationLoads = await relationsWithGlobalFilters(
                tx,
                meta,
                { populate },
                scope?.filters as FilterOptions,
            );

            await loadRelations(tx, meta, [mine], { ...scope, populate, relationLoads, filters: false, refresh: true });
        }
    }

    /**
     * Prepara o lock otimista de uma escrita, gravando antes o que o usuário deixou pendente. Uma alteração dele na própria
     * entidade avança a versão, então a pedida é comparada com a que ele tinha carregado (e que o `UPDATE` do `flush`
     * conferiu), e não com a que esse `flush` gerou.
     */
    private async prepareOptimistic(
        tx: Em,
        optimistic: OptimisticCheck | undefined,
    ): Promise<PreparedOptimisticCheck | undefined> {
        const version = this.entityMetadata.versionProperty as string | undefined;

        if (!optimistic) return undefined;
        if (!version || optimistic.lockVersion === undefined) return () => optimistic;

        const versionOf = (entity: object) => (entity as Record<string, number | Date | undefined>)[version];
        const before = new Map<object, number | Date | undefined>();

        for (const entity of tx.getUnitOfWork(false).getIdentityMap() as Iterable<object>) {
            const wrapped = helper(entity);

            if (wrapped.__initialized && wrapped.__meta.root === this.entityMetadata.root) {
                before.set(entity, versionOf(entity));
            }
        }

        await tx.flush();

        const flushed = new Map<object, OptimisticCheck>();

        for (const [entity, previous] of before) {
            const current = versionOf(entity);

            if (Number(current) === Number(previous)) continue;

            const wasLoaded = Number(previous) === Number(optimistic.lockVersion);

            // A versão anterior nunca bate com a atual, então recusa a pedida mesmo que ela seja igual à nova.
            flushed.set(entity, { lockVersion: wasLoaded ? current : previous });
        }

        return entity => {
            const { __schema: schema } = helper(entity);
            const mine = loadedEntity(tx, this.entityMetadata, helper(entity).getPrimaryKeys(), schema);

            return (mine && flushed.get(mine)) ?? optimistic;
        };
    }

    private async readOneByPk(
        tx: Em,
        pk: unknown,
        read: MikroOrmReadOptions,
        scope?: Record<string, unknown>,
    ): Promise<Entity> {
        const [entity] = await this.readByPks(tx, [pk], read, scope);

        if (!entity) throw this.notFound();

        return entity;
    }

    /**
     * Carrega as coleções de `data` recebidas como array antes do `assign`, para que `collection.set()` tenha o
     * estado atual para comparar. Ver `resolveRelationsToPopulate`.
     */
    private async populateAssigned(
        em: Em,
        entity: Entity,
        data: unknown,
        scope?: Record<string, unknown>,
    ): Promise<void> {
        const keys = resolveRelationsToPopulate(this.entityMetadata, data as Record<string, unknown>);

        if (keys.length === 0) return;

        this.debug(() => ["Populating collections before assign:", { keys }]);

        await em.populate(entity as object, keys as any, scope);
    }

    /** `assign` de `data` num registro existente. Ver `resolveAssignableData` e `populateAssigned`. */
    private async assignExisting(
        em: Em,
        entity: Entity,
        data: unknown,
        scope?: Record<string, unknown>,
    ): Promise<void> {
        await this.populateAssigned(em, entity, data, scope);

        const assignable = resolveAssignableData(entity as object, data as Record<string, unknown>);

        em.assign(entity as object, assignable as any, {
            ignoreUndefined: true,
            // Os valores de uma entidade já estão convertidos, e o Mikro ORM não a reconhece mais na cópia.
            ...(Utils.isEntity(data) && { convertCustomTypes: false }),
        });
    }

    /**
     * Roda `write` e devolve a entidade escrita como o `select`/`relations` pedem.
     *
     * Sem `select` nem `relations`, `write` roda no próprio `tx` e a entidade que ele devolve é a resposta.
     *
     * Com eles, `write` roda num fork descartável (mesma transação, identity map limpo), e a entidade é lida de
     * novo no `tx`. O fork faz o `write` carregar a entidade inteira, então os hooks (`beforeUpdate`, etc.) e a
     * checagem da coluna de versão funcionam como sem o `select`; já a leitura no `tx` deixa o resultado estreitado
     * pelo `select` e no identity map do usuário.
     */
    private async writeThenRead(
        tx: Em,
        read: MikroOrmReadOptions | undefined,
        write: (em: Em) => Promise<Entity>,
        scope?: Record<string, unknown>,
    ): Promise<Entity> {
        if (!read) return await write(tx);

        // O fork lê o banco e não enxerga o que o `tx` tem pendente (instâncias que o usuário alterou e ainda não
        // persistiu). Persistir antes faz o fork partir do mesmo estado e evita o conflito de versão no `flush` final.
        await tx.flush();

        const fork = tx.fork({ keepTransactionContext: true }) as Em;
        const written = await write(fork);

        await this.syncFromFork(tx, fork, written, read, scope);

        return await this.readOneByPk(tx, this.pkOf(written), read, scope);
    }

    /**
     * Runs `fn` within a transaction. `options.db` determines where it is opened (defaults to the adapter's `EntityManager`);
     * if an existing transaction is provided (the `tx` from another `runInTransaction` call), it opens a nested transaction (savepoint).
     */
    async runInTransaction<R>(
        fn: (tx: Em) => Promise<R>,
        options?: VSRepoTransactionOptions<MikroOrmTypes>,
    ): Promise<R> {
        const { db, ...transactionOptions } = options ?? {};

        return await runMikroOrmTransaction(
            db ?? this.em,
            fn as (tx: SqlEntityManager) => Promise<R>,
            transactionOptions,
            "runInTransaction",
        );
    }

    getDbClient(): Em {
        return this.em;
    }

    async query<R = any>(query: string, options?: MikroOrmQueryOptions): Promise<R> {
        return await this.withErrorMapping("query", async () => {
            const em: Em = options?.db ?? this.em;
            const args = options?.args ?? [];
            const modifying = options?.modifying ?? false;

            this.debug(() => ["Running raw query:", { query, args, modifying }]);

            if (modifying) {
                const result = await em.execute<{
                    affectedRows: number;
                }>(query, args, "run");

                return result.affectedRows as R;
            }

            const result = await em.execute(query, args, "all");
            return result as R;
        });
    }

    async findOne(where?: VSRepoWhere<Entity>, options?: MikroOrmMethodOptions<Entity>): Promise<Entity | null> {
        return await this.withErrorMapping("findOne", async () => {
            const em: Em = options?.db ?? this.em;
            const mikroWhere = this.parseWhere(where);

            const { find, optimistic } = resolveAdapterOptions(options?.adapterOptions, "read");

            return await this.findFirst(em, mikroWhere, {
                operation: "findOne",
                order: options?.order,
                offset: options?.pagination?.offset,
                read: this.resolveRead(options),
                find,
                optimistic,
            });
        });
    }

    async findOneOrThrow(where?: VSRepoWhere<Entity>, options?: MikroOrmMethodOptions<Entity>): Promise<Entity> {
        return await this.withErrorMapping("findOneOrThrow", async () => {
            const em: Em = options?.db ?? this.em;
            const mikroWhere = this.parseWhere(where);

            const { find, optimistic } = resolveAdapterOptions(options?.adapterOptions, "read");

            const entity = await this.findFirst(em, mikroWhere, {
                operation: "findOneOrThrow",
                order: options?.order,
                offset: options?.pagination?.offset,
                read: this.resolveRead(options),
                find,
                optimistic,
            });

            if (!entity) throw this.notFound();

            return entity;
        });
    }

    async findMany(where?: VSRepoWhere<Entity>, options?: MikroOrmMethodOptions<Entity>): Promise<Entity[]> {
        return await this.withErrorMapping("findMany", async () => {
            const em: Em = options?.db ?? this.em;

            const mikroWhere = this.parseWhere(where);
            const { find } = resolveAdapterOptions(options?.adapterOptions, "readMany");
            const findOptions = {
                orderBy: parseMikroOrmOrderBy(options?.order) as any,
                ...this.parsePagination(options?.pagination),
                ...(this.resolveRead(options) as any),
                ...find,
            };

            this.debug(() => ["Resolved find args for findMany:", { where: mikroWhere, ...findOptions }]);

            return await findWithRelations<Entity>(em, this.entity, mikroWhere, findOptions);
        });
    }

    private async runTransactional<R>(
        em: Em | undefined,
        scope: Record<string, unknown>,
        fn: (tx: Em) => Promise<R>,
    ): Promise<R> {
        const manager = em ?? this.em;
        const loggerContext = scope.logging as LoggingOptions | undefined;

        if (manager.isInTransaction()) {
            this.debug(() => ["Reusing an already-active transaction"]);

            return await withLoggerContext(manager.getContext(false), loggerContext, () => fn(manager));
        }

        return await openTransaction(manager, fn, { loggerContext });
    }

    /**
     * O contrato do `vsrepo` (`getPkName`) e o adapter trabalham com uma PK só. Com uma PK composta, usar apenas a primeira
     * coluna alteraria registros errados em silêncio. Uma PK que é FK para uma entidade de PK composta também é composta:
     * é uma propriedade só, mas com várias colunas.
     */
    private assertSinglePrimaryKey(): void {
        if (!this.entityMetadata.compositePK && this.pkProp.fieldNames.length === 1) return;

        throw new VSRepoAdapterError(
            `${this.entityMetadata.className} has a composite primary key, which is not supported by the adapter. ` +
                `Give it a primary key of its own and a unique constraint on the columns of the composite one.`,
            AdapterErrorCode.NOT_SUPPORTED,
            null,
        );
    }

    /** O SQLite e o Oracle só escapam um curinga do `LIKE` com a cláusula `ESCAPE`, que o Mikro ORM não tem. */
    private assertLikeEscapeSupported(): void {
        if (!this.escapeLikeWildcards || (this.provider !== "sqlite" && this.provider !== "oracledb")) return;

        throw new VSRepoAdapterError(
            `The 'escapeLikeWildcards' option is not supported by the '${this.provider}' provider, since it needs an ESCAPE ` +
                `clause there, which Mikro ORM doesn't have. Remove it, or set it to false in the config of this adapter if it comes from 'setGlobalConfig'.`,
            AdapterErrorCode.NOT_SUPPORTED,
            null,
        );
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

    async save(obj: DeepPartial<Entity>, options?: SimpleMikroOrmMethodOptions<Entity>): Promise<Entity> {
        return await this.withErrorMapping("save", async () => {
            const resolved = resolveAdapterOptions(options?.adapterOptions, "write");

            return await this.saveWithoutMapping(
                obj,
                this.resolveRead(options),
                options?.db,
                resolved,
                pickScopeOptions(options?.adapterOptions),
            );
        });
    }

    /** `save` sem o mapeamento de erro, para o `saveMany` reaproveitar sem que um erro seja atribuído a `save`. */
    private async saveWithoutMapping(
        obj: DeepPartial<Entity>,
        read: MikroOrmReadOptions | undefined,
        em: Em | undefined,
        resolved: ResolvedAdapterOptions,
        scope: Record<string, unknown>,
    ): Promise<Entity> {
        const data = obj as any;
        const pk = primaryKeyOf(data, this.entityMetadata);

        return await this.runTransactional(em, scope, async parent => {
            const optimistic = await this.prepareOptimistic(parent, resolved.optimistic);

            return await this.writeThenRead(
                parent,
                read,
                async tx => {
                    this.debug(() => ["Saving a record:", { pk, read }]);

                    const existing =
                        pk === undefined ? null : await tx.findOne(this.entity, { [this.pkName]: pk }, resolved.find);

                    let entity;

                    if (existing) {
                        if (optimistic) await tx.lock(existing, LockMode.OPTIMISTIC, optimistic(existing));

                        await this.assignExisting(tx, existing, data, scope);

                        entity = existing;
                    } else {
                        entity = this.createEntity("save", tx, data, scope);
                    }

                    await tx.flush();

                    return entity;
                },
                scope,
            );
        });
    }

    async saveMany(objs: DeepPartial<Entity>[], options?: SimpleMikroOrmMethodOptions<Entity>): Promise<Entity[]> {
        return await this.withErrorMapping("saveMany", async () => {
            if (objs.length === 0) return [];

            const read = this.resolveRead(options);
            const resolved = resolveAdapterOptions(options?.adapterOptions, "writeMany");
            const scope = pickScopeOptions(options?.adapterOptions);

            return await this.runTransactional(options?.db, scope, async tx => {
                this.debug(() => [`Saving ${objs.length} record(s) individually inside a transaction`]);

                const saved: Entity[] = [];

                for (const obj of objs) {
                    saved.push(await this.saveWithoutMapping(obj, read, tx, resolved, scope));
                }

                return saved;
            });
        });
    }

    async create(obj: DeepPartial<Entity>, options?: SimpleMikroOrmMethodOptions<Entity>): Promise<Entity> {
        return await this.withErrorMapping("create", async () => {
            const read = this.resolveRead(options);
            const scope = pickScopeOptions(options?.adapterOptions);

            return await this.runTransactional(options?.db, scope, async parent =>
                this.writeThenRead(
                    parent,
                    read,
                    async tx => {
                        this.debug(() => ["Creating a record:", { read }]);

                        const entity = this.createEntity("create", tx, obj as Record<string, unknown>, scope);

                        await tx.flush();

                        // * O fim da transação já faz o flush, então a entidade já volta com id
                        return entity;
                    },
                    scope,
                ),
            );
        });
    }

    async createMany(
        objs: DeepPartial<Entity>[],
        options?: WithIgnoreConflicts<RestrictMikroOrmMethodOptions<Entity>>,
    ): Promise<number> {
        return await this.withErrorMapping("createMany", async () => {
            if (objs.length === 0) {
                return 0;
            }

            const em: Em = options?.db ?? this.em;

            const scope = pickScopeOptions(options?.adapterOptions);
            const qb = em
                .createQueryBuilder(this.entity, undefined, undefined, scope.logging as any)
                .insert(this.normalizeInsertRows(objs));

            if (typeof scope.schema === "string") qb.withSchema(scope.schema);

            if (options?.ignoreConflicts) {
                qb.onConflict().ignore();
            }

            this.debug(() => [
                `Inserting ${objs.length} row(s) for createMany (ignoreConflicts: ${options?.ignoreConflicts ?? false})`,
            ]);

            const result = await qb.execute("run");

            return result.affectedRows;
        });
    }

    async createManyReturning(
        objs: DeepPartial<Entity>[],
        options?: WithIgnoreConflicts<SimpleMikroOrmMethodOptions<Entity>>,
    ): Promise<Entity[]> {
        return await this.withErrorMapping("createManyReturning", async () => {
            if (options?.ignoreConflicts) {
                this.assertIgnoreConflictsReturningSupported(options.db);
            }

            if (objs.length === 0) return [];

            const read = this.resolveRead(options);
            const scope = pickScopeOptions(options?.adapterOptions);
            const insertRows = this.normalizeInsertRows(objs);

            return await this.runTransactional(options?.db, scope, async tx => {
                let pks: unknown[];

                if (options?.ignoreConflicts) {
                    this.debug(() => [
                        `Inserting ${objs.length} row(s) for createManyReturning (ignoreConflicts: true)`,
                    ]);

                    const insertQb = tx.createQueryBuilder(this.entity, undefined, undefined, scope.logging as any);

                    if (typeof scope.schema === "string") insertQb.withSchema(scope.schema);

                    const rows = await insertQb
                        .insert(insertRows)
                        .onConflict()
                        .ignore()
                        .returning([this.pkName])
                        .execute<any[]>("all");

                    // O `returning` do query builder devolve o valor do banco, sem a conversão do custom type.
                    const { customType } = this.pkProp;

                    pks = rows.map(({ [this.pkName]: pk }) =>
                        customType ? customType.convertToJSValue(pk, tx.getPlatform()) : pk,
                    );
                } else {
                    this.debug(() => [
                        `Inserting ${objs.length} row(s) for createManyReturning (ignoreConflicts: false)`,
                    ]);

                    pks = await tx.insertMany(this.entity, insertRows, scope);
                }

                if (pks.length === 0) return [];

                this.debug(() => [
                    `Reading back ${pks.length} inserted record(s) for createManyReturning:`,
                    {
                        pks,
                        read,
                    },
                ]);

                return await this.readByPks(tx, pks, read ?? {}, scope);
            });
        });
    }

    async delete(where: VSRepoWhere<Entity>, options?: SimpleMikroOrmMethodOptions<Entity>): Promise<Entity> {
        return await this.withErrorMapping("delete", async () => {
            const read = this.resolveRead(options);
            const mikroWhere = this.parseWhere(where);
            const { find, optimistic } = resolveAdapterOptions(options?.adapterOptions, "write");
            const scope = pickScopeOptions(options?.adapterOptions);

            return await this.runTransactional(options?.db, scope, async tx => {
                const entity = await this.findFirst(tx, mikroWhere, {
                    operation: "delete",
                    read,
                    find,
                    optimistic: await this.prepareOptimistic(tx, optimistic),
                });

                if (!entity) {
                    throw this.notFound();
                }

                tx.remove(entity);
                await tx.flush();

                return entity;
            });
        });
    }

    async deleteMany(where: VSRepoWhere<Entity>, options?: RestrictMikroOrmMethodOptions<Entity>): Promise<number> {
        return await this.withErrorMapping("deleteMany", async () => {
            const em: Em = options?.db ?? this.em;

            const mikroWhere = await this.parseBulkWhere(where, em, pickScopeOptions(options?.adapterOptions));

            this.debug(() => ["Resolved args for deleteMany:", { where: mikroWhere }]);

            const result = await em.nativeDelete(this.entity, mikroWhere, pickScopeOptions(options?.adapterOptions));

            return result;
        });
    }

    /**
     * Deletes every record that matches `where` and returns the deleted records.
     *
     * It is not a single atomic statement. Inside a transaction, it first selects the matching records (`SELECT`)
     * and then deletes exactly the ones that were found, by primary key. This way, records inserted after the
     * selection that start to match `where` are not deleted.
     *
     * The selection locks the matched rows (`SELECT ... FOR UPDATE` by default, see
     * `MikroOrmConfig.manyReturningLockMode`), so other transactions can't change or remove them before they are
     * deleted, and the returned records are exactly what was deleted. With `LockMode.NONE` no lock is used: a row
     * changed by another transaction between the selection and the deletion is deleted anyway, and the returned
     * record may differ from what was actually deleted. A stronger isolation level (e.g. `Serializable`) can be set
     * through `runInTransaction`.
     *
     * Databases without row locks (e.g. SQLite) ignore the lock.
     */
    async deleteManyReturning(
        where: VSRepoWhere<Entity>,
        options?: SimpleMikroOrmMethodOptions<Entity>,
    ): Promise<Entity[]> {
        return await this.withErrorMapping("deleteManyReturning", async () => {
            const mikroWhere = this.parseWhere(where);
            const { find } = resolveAdapterOptions(options?.adapterOptions, "writeMany");
            const scope = pickScopeOptions(options?.adapterOptions);
            const findOptions = {
                lockMode: this.manyReturningLockMode,
                ...(this.resolveRead(options) as any),
                ...find,
            };

            return await this.runTransactional(options?.db, scope, async tx => {
                this.debug(() => [
                    `Resolved find args for deleteManyReturning (lockMode: ${findOptions.lockMode}):`,
                    {
                        where: mikroWhere,
                        ...findOptions,
                    },
                ]);

                const entities = await findWithRelations<Entity>(tx, this.entity, mikroWhere, findOptions);

                for (const entity of entities) {
                    tx.remove(entity as object);
                }

                await tx.flush();

                return entities;
            });
        });
    }

    async update(
        where: VSRepoWhere<Entity>,
        obj: DeepPartial<Entity>,
        options?: SimpleMikroOrmMethodOptions<Entity>,
    ): Promise<Entity> {
        return await this.withErrorMapping("update", async () => {
            const read = this.resolveRead(options);
            const mikroWhere = this.parseWhere(where);
            const { find, optimistic } = resolveAdapterOptions(options?.adapterOptions, "write");
            const scope = pickScopeOptions(options?.adapterOptions);

            return await this.runTransactional(options?.db, scope, async parent => {
                const check = await this.prepareOptimistic(parent, optimistic);

                return await this.writeThenRead(
                    parent,
                    read,
                    async tx => {
                        this.debug(() => ["Resolved args for update:", { read, where: mikroWhere }]);

                        const entity = await this.findFirst(tx, mikroWhere, { find, optimistic: check });

                        if (!entity) {
                            throw this.notFound();
                        }

                        await this.assignExisting(tx, entity, obj, scope);

                        await tx.flush();

                        return entity;
                    },
                    scope,
                );
            });
        });
    }

    /**
     * Dados do `nativeUpdate` do `updateMany` e do `updateManyReturning`: sem as chaves `undefined`, e sem N:N.
     *
     * O `nativeUpdate` do Mikro ORM grava uma relação N:N tirando a PK do dono do `where`, o que só funciona quando ele
     * aponta para um único registro. Nos demais, apaga os vínculos de todos os registros e falha ao inserir os novos.
     */
    private resolveBulkData(operation: string, obj: DeepPartial<Entity>): Record<string, unknown> {
        const data = omitUndefined(this.entityMetadata, obj as object) as Record<string, unknown>;

        for (const key of Object.keys(data)) {
            if (this.entityMetadata.properties[key]?.kind !== ReferenceKind.MANY_TO_MANY) continue;

            throw new VSRepoAdapterError(
                `'${operation}' can't write the many-to-many relation '${key}' of ${this.entityMetadata.className}, ` +
                    `since it runs a native UPDATE. Use 'update' or 'save' instead.`,
                AdapterErrorCode.NOT_SUPPORTED,
                null,
            );
        }

        return data;
    }

    async updateMany(
        where: VSRepoWhere<Entity>,
        obj: DeepPartial<Entity>,
        options?: RestrictMikroOrmMethodOptions<Entity>,
    ): Promise<number> {
        return await this.withErrorMapping("updateMany", async () => {
            const em: Em = options?.db ?? this.em;

            const mikroWhere = await this.parseBulkWhere(where, em, pickScopeOptions(options?.adapterOptions));
            const data = this.resolveBulkData("updateMany", obj);

            this.debug(() => ["Resolved args for updateMany:", { where: mikroWhere }]);

            const result = await em.nativeUpdate(
                this.entity,
                mikroWhere,
                data as any,
                pickScopeOptions(options?.adapterOptions),
            );

            return result;
        });
    }

    /**
     * Updates every record that matches `where` and returns the updated records.
     *
     * It is not a single atomic statement (like `UPDATE ... RETURNING`). Inside a transaction, it runs three
     * steps: a `SELECT` of the primary keys of the matching records, an `UPDATE` of exactly those primary keys and
     * a final `SELECT` (with `refresh`) that returns the updated values. This way, records inserted after the first
     * selection that start to match `where` are not updated.
     *
     * The first selection locks the matched rows (`SELECT ... FOR UPDATE` by default, see
     * `MikroOrmConfig.manyReturningLockMode`), so other transactions can't change or remove them before the update
     * and they keep matching `where`. With `LockMode.NONE` no lock is used: a row changed by another transaction
     * between the selection and the update is updated even if it no longer matches `where`, and a row removed in
     * the meantime is missing from the result. A stronger isolation level (e.g. `Serializable`) can be set through
     * `runInTransaction`.
     *
     * Databases without row locks (e.g. SQLite) ignore the lock.
     */
    async updateManyReturning(
        where: VSRepoWhere<Entity>,
        obj: DeepPartial<Entity>,
        options?: SimpleMikroOrmMethodOptions<Entity>,
    ): Promise<Entity[]> {
        return await this.manyReturningNativeUpdate(
            "updateManyReturning",
            where,
            () => this.resolveBulkData("updateManyReturning", obj),
            options,
        );
    }

    /**
     * O corpo do `updateManyReturning` e dos numéricos `*ManyReturning` (`incrementManyReturning` etc.), que só
     * diferem no `data` do `UPDATE` nativo: o objeto do usuário ou a expressão SQL (`coluna = coluna + ?`). Ver a
     * documentação do `updateManyReturning` para a semântica (transação, lock, releitura com `refresh`).
     *
     * O `data` é uma função para ser montado só depois de validar o `where`, o `adapterOptions` e o
     * `select`/`relations`, e antes de abrir a transação: nos numéricos, montar a expressão é o que valida o campo
     * (`FIELD_NOT_FOUND`/`NOT_SUPPORTED`).
     */
    private async manyReturningNativeUpdate(
        methodName: string,
        where: VSRepoWhere<Entity>,
        data: () => Record<string, unknown>,
        options: SimpleMikroOrmMethodOptions<Entity> | undefined,
        debugArgs?: Record<string, unknown>,
    ): Promise<Entity[]> {
        return await this.withErrorMapping(methodName, async () => {
            const mikroWhere = this.parseWhere(where);
            const { find } = resolveAdapterOptions(options?.adapterOptions, "writeMany");
            const scope = pickScopeOptions(options?.adapterOptions);
            const findOptions = { lockMode: this.manyReturningLockMode, ...find, fields: [this.pkName] as any };
            const read = this.resolveRead(options);
            const update = data();

            return await this.runTransactional(options?.db, scope, async tx => {
                // O `nativeUpdate` não passa pelo identity map e a leitura final usa `refresh`, que sobrescreve os campos
                // relidos. Persistir antes evita descartar em silêncio uma alteração que o usuário ainda não persistiu.
                await tx.flush();

                this.debug(() => [
                    `Resolved find args for ${methodName} (lockMode: ${findOptions.lockMode}):`,
                    {
                        where: mikroWhere,
                        ...debugArgs,
                        read,
                        ...findOptions,
                    },
                ]);

                const entities = await tx.find(this.entity, mikroWhere, findOptions);

                const pks = entities.map(_ => _[this.pkName]);

                if (pks.length === 0) return [];

                await tx.nativeUpdate(this.entity, pks, update as any, scope);

                // Se o `UPDATE` mudou a PK, só pode haver um registro: dois não ficariam com a mesma.
                const newPk = primaryKeyOf(update, this.entityMetadata);
                const updatedPks = newPk === undefined || isRaw(newPk) ? pks : [newPk];

                return await this.readByPks(tx, updatedPks, read ?? {}, scope);
            });
        });
    }

    async count(where?: VSRepoWhere<Entity>, options?: RestrictMikroOrmMethodOptions<Entity>): Promise<number> {
        return await this.withErrorMapping("count", async () => {
            const em: Em = options?.db ?? this.em;

            const mikroWhere = this.parseWhere(where);

            this.debug(() => ["Resolved args for count:", { where: mikroWhere }]);

            return await em.count(this.entity, mikroWhere, pickCountOptions(options?.adapterOptions));
        });
    }

    async exists(where?: VSRepoWhere<Entity>, options?: RestrictMikroOrmMethodOptions<Entity>): Promise<boolean> {
        return await this.withErrorMapping("exists", async () => {
            const em: Em = options?.db ?? this.em;
            const mikroWhere = this.parseWhere(where);

            // O `disableIdentityMap` faz a busca num fork, que não enxerga o que o usuário ainda não persistiu.
            await em.tryFlush(this.entity, {});

            const result = await this.findFirst(em, mikroWhere, {
                operation: "exists",
                read: { fields: [this.pkName] },
                find: { ...pickCountOptions(options?.adapterOptions), disableIdentityMap: true },
            });
            return result !== null;
        });
    }

    async upsert(
        where: VSRepoWhere<Entity>,
        create: DeepPartial<Entity>,
        update: DeepPartial<Entity>,
        options?: SimpleMikroOrmMethodOptions<Entity>,
    ): Promise<Entity> {
        return await this.withErrorMapping("upsert", async () => {
            const read = this.resolveRead(options);
            const mikroWhere = this.parseWhere(where);
            const { find, optimistic } = resolveAdapterOptions(options?.adapterOptions, "write");
            const scope = pickScopeOptions(options?.adapterOptions);

            return await this.runTransactional(options?.db, scope, async parent => {
                const check = await this.prepareOptimistic(parent, optimistic);

                return await this.writeThenRead(
                    parent,
                    read,
                    async tx => {
                        this.debug(() => ["Resolved args for upsert:", { read, where: mikroWhere }]);

                        const existing = await this.findFirst(tx, mikroWhere, { find, optimistic: check });

                        if (existing) {
                            await this.assignExisting(tx, existing, update, scope);
                        }

                        const entity = existing
                            ? existing
                            : this.createEntity("upsert", tx, create as Record<string, unknown>, scope);

                        await tx.flush();

                        return entity;
                    },
                    scope,
                );
            });
        });
    }

    private static readonly atomicOperationNames = {
        "+": "increment",
        "-": "decrement",
        "*": "multiply",
        "/": "divide",
    } as const;

    private async atomicUpdate<K extends NumericKeys<Entity>>(
        operation: "+" | "-" | "*" | "/",
        field: K,
        value: NonNullable<UnwrapReference<Entity[K]>>,
        where: VSRepoWhere<Entity>,
        options: SimpleMikroOrmMethodOptions<Entity> | undefined,
    ): Promise<Entity> {
        const methodName = `${VSRepoMikroOrmAdapter.atomicOperationNames[operation]}One`;

        return await this.withErrorMapping(methodName, async () => {
            const read = this.resolveRead(options);
            const mikroWhere = this.parseWhere(where);
            const { find, optimistic } = resolveAdapterOptions(options?.adapterOptions, "write");
            const scope = pickScopeOptions(options?.adapterOptions);

            return await this.runTransactional(options?.db, scope, async parent => {
                const check = await this.prepareOptimistic(parent, optimistic);

                return await this.writeThenRead(
                    parent,
                    read,
                    async tx => {
                        this.debug(() => [
                            `Resolved args for ${methodName}:`,
                            {
                                where: mikroWhere,
                                field,
                                operation,
                                value,
                                read,
                            },
                        ]);

                        // A expressão substitui o valor do campo na entidade: sem persistir antes, uma alteração pendente
                        // nele seria descartada em silêncio.
                        await tx.flush();

                        const entity = await this.findFirst(tx, mikroWhere, { find, optimistic: check });

                        if (!entity) {
                            throw this.notFound();
                        }

                        const expression: any = raw(`${this.getQuotedColumnName(field)} ${operation} ?`, [value]);
                        const current: unknown = entity[field];
                        const reference = ScalarReference.isScalarReference(current) ? current : undefined;

                        if (reference) reference.set(expression);
                        else entity[field] = expression;

                        await tx.flush();

                        // Sem `RETURNING`, o Mikro ORM não recarrega o valor de um `ScalarReference`.
                        if (reference && isRaw(reference.unwrap())) await reference.load({ refresh: true });

                        return entity;
                    },
                    scope,
                );
            });
        });
    }

    async incrementOne<K extends NumericKeys<Entity>>(
        field: K,
        value: NonNullable<UnwrapReference<Entity[K]>>,
        where: VSRepoWhere<Entity>,
        options?: SimpleMikroOrmMethodOptions<Entity>,
    ): Promise<Entity> {
        return await this.atomicUpdate("+", field, value, where, options);
    }

    async decrementOne<K extends NumericKeys<Entity>>(
        field: K,
        value: NonNullable<UnwrapReference<Entity[K]>>,
        where: VSRepoWhere<Entity>,
        options?: SimpleMikroOrmMethodOptions<Entity>,
    ): Promise<Entity> {
        return await this.atomicUpdate("-", field, value, where, options);
    }

    async multiplyOne<K extends NumericKeys<Entity>>(
        field: K,
        value: NonNullable<UnwrapReference<Entity[K]>>,
        where: VSRepoWhere<Entity>,
        options?: SimpleMikroOrmMethodOptions<Entity>,
    ): Promise<Entity> {
        return await this.atomicUpdate("*", field, value, where, options);
    }

    async divideOne<K extends NumericKeys<Entity>>(
        field: K,
        value: NonNullable<UnwrapReference<Entity[K]>>,
        where: VSRepoWhere<Entity>,
        options?: SimpleMikroOrmMethodOptions<Entity>,
    ): Promise<Entity> {
        return await this.atomicUpdate("/", field, value, where, options);
    }

    private static readonly aggregateOperationNames = { sum: "sum", avg: "average", min: "min", max: "max" } as const;

    private async atomicUpdateMany<K extends NumericKeys<Entity>>(
        operation: "+" | "-" | "*" | "/",
        field: K,
        value: NonNullable<UnwrapReference<Entity[K]>>,
        where: VSRepoWhere<Entity>,
        options: RestrictMikroOrmMethodOptions<Entity> | undefined,
    ): Promise<number> {
        const methodName = `${VSRepoMikroOrmAdapter.atomicOperationNames[operation]}Many`;

        return await this.withErrorMapping(methodName, async () => {
            const em: Em = options?.db ?? this.em;
            const mikroWhere = await this.parseBulkWhere(where, em, pickScopeOptions(options?.adapterOptions));

            this.debug(() => [`Resolved args for ${methodName}:`, { where: mikroWhere, field, operation, value }]);

            const result = await em.nativeUpdate(
                this.entity,
                mikroWhere,
                { [field]: raw(`${this.getQuotedColumnName(field)} ${operation} ?`, [value]) } as any,
                pickScopeOptions(options?.adapterOptions),
            );

            return result;
        });
    }

    /**
     * Como o `atomicUpdateMany`, mas devolvendo os registros atualizados em vez da contagem. Reaproveita o corpo
     * do `updateManyReturning` (`manyReturningNativeUpdate`): seleção das PKs com lock, `UPDATE` nativo com a
     * expressão SQL só nessas PKs e releitura com `refresh`, tudo numa transação — sem `RETURNING` do banco, então
     * funciona igual nos bancos que não têm `RETURNING` (MySQL, MariaDB, SQL Server, Oracle).
     */
    private async atomicUpdateManyReturning<K extends NumericKeys<Entity>>(
        operation: "+" | "-" | "*" | "/",
        field: K,
        value: NonNullable<UnwrapReference<Entity[K]>>,
        where: VSRepoWhere<Entity>,
        options: SimpleMikroOrmMethodOptions<Entity> | undefined,
    ): Promise<Entity[]> {
        const methodName = `${VSRepoMikroOrmAdapter.atomicOperationNames[operation]}ManyReturning`;

        return await this.manyReturningNativeUpdate(
            methodName,
            where,
            () => ({ [field]: raw(`${this.getQuotedColumnName(field)} ${operation} ?`, [value]) }),
            options,
            { field, operation, value },
        );
    }

    async incrementMany<K extends NumericKeys<Entity>>(
        field: K,
        value: NonNullable<UnwrapReference<Entity[K]>>,
        where: VSRepoWhere<Entity>,
        options?: RestrictMikroOrmMethodOptions<Entity>,
    ): Promise<number> {
        return await this.atomicUpdateMany("+", field, value, where, options);
    }

    async incrementManyReturning<K extends NumericKeys<Entity>>(
        field: K,
        value: NonNullable<UnwrapReference<Entity[K]>>,
        where: VSRepoWhere<Entity>,
        options?: SimpleMikroOrmMethodOptions<Entity>,
    ): Promise<Entity[]> {
        return await this.atomicUpdateManyReturning("+", field, value, where, options);
    }

    async decrementMany<K extends NumericKeys<Entity>>(
        field: K,
        value: NonNullable<UnwrapReference<Entity[K]>>,
        where: VSRepoWhere<Entity>,
        options?: RestrictMikroOrmMethodOptions<Entity>,
    ): Promise<number> {
        return await this.atomicUpdateMany("-", field, value, where, options);
    }

    async decrementManyReturning<K extends NumericKeys<Entity>>(
        field: K,
        value: NonNullable<UnwrapReference<Entity[K]>>,
        where: VSRepoWhere<Entity>,
        options?: SimpleMikroOrmMethodOptions<Entity>,
    ): Promise<Entity[]> {
        return await this.atomicUpdateManyReturning("-", field, value, where, options);
    }

    async multiplyMany<K extends NumericKeys<Entity>>(
        field: K,
        value: NonNullable<UnwrapReference<Entity[K]>>,
        where: VSRepoWhere<Entity>,
        options?: RestrictMikroOrmMethodOptions<Entity>,
    ): Promise<number> {
        return await this.atomicUpdateMany("*", field, value, where, options);
    }

    async multiplyManyReturning<K extends NumericKeys<Entity>>(
        field: K,
        value: NonNullable<UnwrapReference<Entity[K]>>,
        where: VSRepoWhere<Entity>,
        options?: SimpleMikroOrmMethodOptions<Entity>,
    ): Promise<Entity[]> {
        return await this.atomicUpdateManyReturning("*", field, value, where, options);
    }

    async divideMany<K extends NumericKeys<Entity>>(
        field: K,
        value: NonNullable<UnwrapReference<Entity[K]>>,
        where: VSRepoWhere<Entity>,
        options?: RestrictMikroOrmMethodOptions<Entity>,
    ): Promise<number> {
        return await this.atomicUpdateMany("/", field, value, where, options);
    }

    async divideManyReturning<K extends NumericKeys<Entity>>(
        field: K,
        value: NonNullable<UnwrapReference<Entity[K]>>,
        where: VSRepoWhere<Entity>,
        options?: SimpleMikroOrmMethodOptions<Entity>,
    ): Promise<Entity[]> {
        return await this.atomicUpdateManyReturning("/", field, value, where, options);
    }

    /**
     * Os filtros globais das relations to-one obrigatórias: o `em.find` e o `em.count` deixam de fora os registros cuja
     * relation obrigatória é excluída por eles (`autoJoinRefsForFilters`).
     */
    private async requiredRelationFilters(em: Em, filters: FilterOptions | undefined): Promise<any> {
        const where: Record<string, unknown> = {};

        if (filters === false || !em.config.get("autoJoinRefsForFilters")) return where;

        for (const prop of this.entityMetadata.relations) {
            const isOwner =
                prop.kind === ReferenceKind.MANY_TO_ONE || (prop.kind === ReferenceKind.ONE_TO_ONE && prop.owner);

            if (!isOwner || prop.nullable || prop.object || prop.polymorphic) continue;

            const active = QueryHelper.mergePropertyFilters(prop.filters, filters);
            const condition = await em.applyFilters(prop.targetMeta!.class, {}, active, "read");

            if (condition && Reflect.ownKeys(condition).length > 0) where[prop.name] = condition;
        }

        return where;
    }

    private async aggregate(
        operation: "sum" | "avg" | "min" | "max",
        field: NumericKeys<Entity>,
        where: VSRepoWhere<Entity> | undefined,
        options: RestrictMikroOrmMethodOptions<Entity> | undefined,
    ): Promise<number | null> {
        const methodName = VSRepoMikroOrmAdapter.aggregateOperationNames[operation];

        return await this.withErrorMapping(methodName, async () => {
            const em: Em = options?.db ?? this.em;
            const mikroWhere = this.parseWhere(where);

            this.debug(() => [`Resolved args for ${methodName}:`, { where: mikroWhere, field, operation }]);

            const { connectionType, schema, logging, filters } = pickCountOptions(options?.adapterOptions);
            const qb = em.createQueryBuilder(this.entity, undefined, connectionType as any, logging as any);

            if (typeof schema === "string") qb.withSchema(schema);

            const column = this.getQuotedColumnName(field);
            const filterOptions = filters as FilterOptions | undefined;

            // O query builder não faz nada disto sozinho, ao contrário do `em.count` e do `em.find`.
            await em.tryFlush(this.entity, {});
            qb.where(mikroWhere);
            await qb.applyFilters(filterOptions);
            qb.andWhere(await this.requiredRelationFilters(em, filterOptions));
            await qb.applyJoinedFilters(em, filterOptions);

            const aggregateOf = (source: string) => raw(`${operation}(${source}) as aggregated`);
            let query = qb.select(aggregateOf(column));

            if (Object.keys(qb.state.joins).length > 0) {
                // Com join, a coluna pode ficar ambígua, registros podem se repetir e o Mikro ORM pode pôr a chave da relation
                // no `select`. Então agrega sobre uma subquery com um registro por PK. O query builder de fora repete a
                // condição do discriminador da herança, que por isso também entra nela.
                const discriminator = this.entityMetadata.root.discriminatorColumn;
                const fields = new Set([this.pkName, field, ...(discriminator ? [discriminator] : [])]);

                qb.select([...fields] as any, true);

                query = em
                    .createQueryBuilder(qb as any, "vsrepo_matched", connectionType as any, logging as any)
                    .select(aggregateOf(`${em.getPlatform().quoteIdentifier("vsrepo_matched")}.${column}`)) as any;
            }

            const result = await query.execute<{ aggregated: unknown }>("get");

            return result.aggregated != null ? Number(result.aggregated) : null;
        });
    }

    async sum(
        field: NumericKeys<Entity>,
        where?: VSRepoWhere<Entity>,
        options?: RestrictMikroOrmMethodOptions<Entity>,
    ): Promise<number | null> {
        return await this.aggregate("sum", field, where, options);
    }

    async average(
        field: NumericKeys<Entity>,
        where?: VSRepoWhere<Entity>,
        options?: RestrictMikroOrmMethodOptions<Entity>,
    ): Promise<number | null> {
        return await this.aggregate("avg", field, where, options);
    }

    async min(
        field: NumericKeys<Entity>,
        where?: VSRepoWhere<Entity>,
        options?: RestrictMikroOrmMethodOptions<Entity>,
    ): Promise<number | null> {
        return await this.aggregate("min", field, where, options);
    }

    async max(
        field: NumericKeys<Entity>,
        where?: VSRepoWhere<Entity>,
        options?: RestrictMikroOrmMethodOptions<Entity>,
    ): Promise<number | null> {
        return await this.aggregate("max", field, where, options);
    }

    override getPkName(): string {
        return this.pkName;
    }

    /**
     * Returns the scalar fields and relations of the entity, from MikroORM's metadata, so `VSRepository` can validate
     * the field names of dynamic methods and apply soft delete to the loaded relations. Embedded properties are
     * described as to-one relations.
     */
    override getEntityFields(): VSRepoEntityFields {
        return describeEntityFields(this.entityMetadata);
    }

    /** Returns the class of the entity, even when the adapter was configured with its name or schema. */
    getEntityReference(): unknown {
        return this.entityMetadata.class;
    }

    /** Returns the `contextName` of the config, which the repository uses when it doesn't have one. */
    override getContextName(): string | undefined {
        return this.contextName;
    }

    /**
     * Returns the parameter placeholder at the zero-based `index`. It is always `?`, regardless of the provider:
     * MikroORM does not send the query with the driver's native parameters (`$1`, `@P1`, etc.); instead, it
     * replaces each `?` with the value escaped by the platform before execution (`em.execute`). To write a literal
     * `?` in SQL, use `\?`; `??` is the placeholder for an identifier.
     */
    getPlaceholder(index: number): string {
        return getSqlitePlaceholder(index);
    }
}

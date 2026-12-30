import { EntityManager, EntitySchema, LockMode, MikroORM, RawQueryFragment } from "@mikro-orm/sqlite";
import { AdapterErrorCode, VSLogLevel, VSRepoAdapterError } from "vsrepo";
import { VSRepoMikroOrmAdapter } from "./mikro-orm.adapter.js";
import { MikroOrmProvider } from "./types/mikro-orm-provider.type.js";
import { parseMikroOrmWhere } from "./parsers/where.parser.js";

describe("adapterOptions", () => {
    class Doc {
        id!: number;
        title!: string;
        hidden = false;
        version!: number;
    }

    class Plain {
        id!: number;
        name!: string;
    }

    const DocSchema = new EntitySchema<Doc>({
        class: Doc,
        properties: {
            id: { type: "number", primary: true },
            title: { type: "string" },
            hidden: { type: "boolean", default: false },
            version: { type: "number", version: true },
        },
        // Filtro global: esconde os registros `hidden` a menos que `filters: { visible: false }` seja passado.
        filters: { visible: { name: "visible", cond: { hidden: false }, default: true } },
    });

    const PlainSchema = new EntitySchema<Plain>({
        class: Plain,
        properties: { id: { type: "number", primary: true }, name: { type: "string" } },
    });

    let orm: MikroORM;

    const docs = () => new VSRepoMikroOrmAdapter<Doc>(orm.em.fork(), { entity: Doc });
    const plains = () => new VSRepoMikroOrmAdapter<Plain>(orm.em.fork(), { entity: Plain });

    const errorOf = async (promise: Promise<unknown>): Promise<VSRepoAdapterError> => {
        try {
            await promise;
        } catch (error) {
            return error as VSRepoAdapterError;
        }

        throw new Error("Expected the promise to reject");
    };

    beforeAll(async () => {
        orm = await MikroORM.init({
            dbName: ":memory:",
            entities: [DocSchema, PlainSchema],
            allowGlobalContext: true,
        });
    });

    afterAll(async () => {
        await orm.close();
    });

    beforeEach(async () => {
        await orm.schema.refresh();
        vi.restoreAllMocks();
    });

    describe("lock otimista (lockMode OPTIMISTIC + lockVersion)", () => {
        const OPTIMISTIC = LockMode.OPTIMISTIC;

        it("should return the record when lockVersion is the current version", async () => {
            const created = await docs().create({ title: "a" });
            const found = await docs().findOne(
                { id: created.id },
                { adapterOptions: { lockMode: OPTIMISTIC, lockVersion: created.version } },
            );

            expect(found?.title).toBe("a");
        });

        it.each(["findOne", "findOneOrThrow"] as const)(
            "should fail %s with TRANSACTION_CONFLICT on a stale version",
            async method => {
                const created = await docs().create({ title: "a" });
                await docs().update({ id: created.id }, { title: "b" });

                const error = await errorOf(
                    docs()[method](
                        { id: created.id },
                        { adapterOptions: { lockMode: OPTIMISTIC, lockVersion: created.version } },
                    ),
                );

                expect(error).toBeInstanceOf(VSRepoAdapterError);
                expect(error.code).toBe(AdapterErrorCode.TRANSACTION_CONFLICT);
            },
        );

        it("should return null (not fail) when no record matches", async () => {
            expect(
                await docs().findOne({ id: 999 }, { adapterOptions: { lockMode: OPTIMISTIC, lockVersion: 1 } }),
            ).toBeNull();
        });

        it("should read the version even when select doesn't ask for it", async () => {
            const created = await docs().create({ title: "a" });

            const found = await docs().findOne(
                { id: created.id },
                {
                    select: { title: true } as any,
                    adapterOptions: { lockMode: OPTIMISTIC, lockVersion: created.version },
                },
            );

            expect(found?.title).toBe("a");
        });

        it("should only check that the entity is versioned when lockVersion is omitted", async () => {
            const created = await docs().create({ title: "a" });

            expect(
                await docs().findOne({ id: created.id }, { adapterOptions: { lockMode: OPTIMISTIC } }),
            ).not.toBeNull();

            const plain = await plains().create({ name: "p" });
            const error = await errorOf(
                plains().findOne({ id: plain.id }, { adapterOptions: { lockMode: OPTIMISTIC } }),
            );

            expect(error.code).toBe(AdapterErrorCode.TRANSACTION_CONFLICT);
        });

        it("should guard update, delete, save, upsert and the atomic *One methods against a stale version", async () => {
            const created = await docs().create({ title: "a" });
            await docs().update({ id: created.id }, { title: "b" });
            const stale = { adapterOptions: { lockMode: OPTIMISTIC, lockVersion: created.version } };

            const calls: Array<[string, () => Promise<unknown>]> = [
                ["update", () => docs().update({ id: created.id }, { title: "x" }, stale)],
                ["delete", () => docs().delete({ id: created.id }, stale)],
                ["save", () => docs().save({ id: created.id, title: "x" }, stale)],
                ["upsert", () => docs().upsert({ id: created.id }, { title: "c" }, { title: "x" }, stale)],
                ["incrementOne", () => docs().incrementOne("id" as any, 0 as any, { id: created.id }, stale)],
            ];

            for (const [name, call] of calls) {
                const error = await errorOf(call());
                expect(error.code, name).toBe(AdapterErrorCode.TRANSACTION_CONFLICT);
            }

            // Nada foi alterado ou removido pelas chamadas que falharam.
            expect((await docs().findOne({ id: created.id }))?.title).toBe("b");
        });

        it("should apply the change when the version matches", async () => {
            const created = await docs().create({ title: "a" });

            const updated = await docs().update(
                { id: created.id },
                { title: "b" },
                { adapterOptions: { lockMode: OPTIMISTIC, lockVersion: created.version } },
            );

            expect(updated.title).toBe("b");
            expect(updated.version).toBe(created.version + 1);

            await docs().delete(
                { id: created.id },
                { adapterOptions: { lockMode: OPTIMISTIC, lockVersion: updated.version } },
            );
            expect(await docs().findOne({ id: created.id })).toBeNull();
        });

        it("should check the version of the existing record in save and upsert, and create when there is none", async () => {
            const saved = await docs().save(
                { title: "new" },
                { adapterOptions: { lockMode: OPTIMISTIC, lockVersion: 99 } },
            );
            expect(saved.title).toBe("new");

            const upserted = await docs().upsert(
                { title: "none" },
                { title: "none" },
                { title: "x" },
                { adapterOptions: { lockMode: OPTIMISTIC, lockVersion: 99 } },
            );
            expect(upserted.title).toBe("none");
        });

        it("should reject lockVersion without lockMode OPTIMISTIC with INVALID_QUERY", async () => {
            const created = await docs().create({ title: "a" });

            for (const adapterOptions of [
                { lockVersion: 1 },
                { lockMode: LockMode.PESSIMISTIC_WRITE, lockVersion: 1 },
            ]) {
                const error = await errorOf(docs().findOne({ id: created.id }, { adapterOptions }));
                expect(error.code).toBe(AdapterErrorCode.INVALID_QUERY);
            }
        });

        it("should reject OPTIMISTIC in methods that work on several records with NOT_SUPPORTED", async () => {
            const adapterOptions = { lockMode: OPTIMISTIC, lockVersion: 1 };
            await docs().create({ title: "a" });

            const calls: Array<() => Promise<unknown>> = [
                () => docs().findMany({}, { adapterOptions }),
                () => docs().saveMany([{ title: "x" }], { adapterOptions }),
                () => docs().updateManyReturning({}, { title: "x" }, { adapterOptions }),
                () => docs().deleteManyReturning({}, { adapterOptions }),
                () => docs().incrementManyReturning("id", 0, {}, { adapterOptions }),
            ];

            for (const call of calls) {
                expect((await errorOf(call())).code).toBe(AdapterErrorCode.NOT_SUPPORTED);
            }

            expect((await docs().findMany({})).length).toBe(1);
        });

        it("should ignore the lock options in methods that don't lock", async () => {
            await docs().create({ title: "a" });
            const adapterOptions = { lockMode: OPTIMISTIC, lockVersion: 99 };

            expect(await docs().count({}, { adapterOptions })).toBe(1);
            expect(await docs().exists({}, { adapterOptions })).toBe(true);
            expect(await docs().updateMany({}, { title: "b" }, { adapterOptions })).toBe(1);
            expect((await docs().create({ title: "c" }, { adapterOptions })).title).toBe("c");
        });
    });

    describe("lock pessimista", () => {
        it("should send lockMode and lockTableAliases to em.find in the reads", async () => {
            const spy = vi.spyOn(EntityManager.prototype, "find");
            const adapter = docs();

            await adapter.runInTransaction(async tx => {
                await adapter.findOne(
                    { id: 1 },
                    { db: tx, adapterOptions: { lockMode: LockMode.PESSIMISTIC_WRITE, lockTableAliases: ["d0"] } },
                );
                await adapter.findMany({}, { db: tx, adapterOptions: { lockMode: LockMode.PESSIMISTIC_READ } });
            });

            expect(spy).toHaveBeenNthCalledWith(
                1,
                Doc,
                { id: 1 },
                expect.objectContaining({ lockMode: LockMode.PESSIMISTIC_WRITE, lockTableAliases: ["d0"] }),
            );
            expect(spy).toHaveBeenNthCalledWith(
                2,
                Doc,
                {},
                expect.objectContaining({ lockMode: LockMode.PESSIMISTIC_READ }),
            );
        });

        it("should not send lock options when none is given", async () => {
            const spy = vi.spyOn(EntityManager.prototype, "find");

            await docs().findMany({});

            expect(Object.keys(spy.mock.calls[0]![2]!)).not.toContain("lockMode");
        });

        it("should fail outside a transaction with TRANSACTION_NOT_STARTED", async () => {
            const error = await errorOf(
                docs().findMany({}, { adapterOptions: { lockMode: LockMode.PESSIMISTIC_WRITE } }),
            );

            expect(error.code).toBe(AdapterErrorCode.TRANSACTION_NOT_STARTED);
        });

        it("should lock the record that update and delete load", async () => {
            const created = await docs().create({ title: "a" });
            const spy = vi.spyOn(EntityManager.prototype, "find");

            await docs().update(
                { id: created.id },
                { title: "b" },
                { adapterOptions: { lockMode: LockMode.PESSIMISTIC_WRITE } },
            );
            await docs().delete({ id: created.id }, { adapterOptions: { lockMode: LockMode.PESSIMISTIC_WRITE } });

            expect(
                spy.mock.calls.filter(call => call[2] && (call[2] as any).lockMode === LockMode.PESSIMISTIC_WRITE),
            ).toHaveLength(2);
        });

        it("should let lockMode override manyReturningLockMode for a call", async () => {
            await docs().create({ title: "a" });
            const spy = vi.spyOn(EntityManager.prototype, "find");

            await docs().updateManyReturning({}, { title: "b" });
            await docs().updateManyReturning({}, { title: "c" }, { adapterOptions: { lockMode: LockMode.NONE } });
            await docs().deleteManyReturning({}, { adapterOptions: { lockMode: LockMode.PESSIMISTIC_WRITE_OR_FAIL } });
            await docs().create({ title: "d" });
            await docs().incrementManyReturning("id", 0, {}, { adapterOptions: { lockMode: LockMode.NONE } });

            const lockModes = spy.mock.calls.map(call => call[2]?.lockMode).filter(mode => mode !== undefined);

            expect(lockModes).toEqual([
                LockMode.PESSIMISTIC_WRITE,
                LockMode.NONE,
                LockMode.PESSIMISTIC_WRITE_OR_FAIL,
                LockMode.NONE,
            ]);
        });
    });

    describe("escopo (filters, schema, connectionType, logging, ...)", () => {
        const seed = async () => {
            await docs().create({ title: "visible", hidden: false });
            await docs().create({ title: "secret", hidden: true });
        };

        it("should apply the default filter without adapterOptions and let filters turn it off", async () => {
            await seed();

            expect((await docs().findMany({})).map(d => d.title)).toEqual(["visible"]);
            expect(
                (await docs().findMany({}, { adapterOptions: { filters: { visible: false } } }))
                    .map(d => d.title)
                    .sort(),
            ).toEqual(["secret", "visible"]);
        });

        it("should pass filters to findOne, count, exists", async () => {
            await seed();
            const adapterOptions = { filters: { visible: false } };

            expect(await docs().findOne({ title: "secret" })).toBeNull();
            expect((await docs().findOne({ title: "secret" }, { adapterOptions }))?.title).toBe("secret");
            expect(await docs().count({}, { adapterOptions })).toBe(2);
            expect(await docs().count({})).toBe(1);
            expect(await docs().exists({ title: "secret" })).toBe(false);
            expect(await docs().exists({ title: "secret" }, { adapterOptions })).toBe(true);
        });

        it("should pass filters to deleteMany, updateMany and the atomic *Many methods", async () => {
            await seed();
            const adapterOptions = { filters: { visible: false } };

            expect(await docs().updateMany({}, { title: "t" })).toBe(1);
            expect(await docs().updateMany({}, { title: "t" }, { adapterOptions })).toBe(2);
            expect(await docs().incrementMany("id" as any, 0 as any, {}, { adapterOptions })).toBe(2);
            expect(await docs().deleteMany({}, { adapterOptions })).toBe(2);
        });

        it("should find and change a record hidden by a filter and read it back with the same filters", async () => {
            await seed();
            const adapterOptions = { filters: { visible: false } };

            expect(await errorOf(docs().update({ title: "secret" }, { title: "s2" })).then(e => e.code)).toBe(
                AdapterErrorCode.NOT_FOUND,
            );

            const updated = await docs().update(
                { title: "secret" },
                { title: "s2" },
                { select: { title: true } as any, adapterOptions },
            );
            expect(updated.title).toBe("s2");

            const returned = await docs().updateManyReturning(
                { title: "s2" },
                { title: "s3" },
                { select: { title: true } as any, adapterOptions },
            );
            expect(returned.map(d => d.title)).toEqual(["s3"]);

            const deleted = await docs().deleteManyReturning({ title: "s3" }, { adapterOptions });
            expect(deleted).toHaveLength(1);

            await docs().create({ title: "secret", hidden: true });
            const incremented = await docs().incrementManyReturning(
                "id",
                0,
                { title: "secret" },
                { select: { title: true }, adapterOptions },
            );
            expect(incremented.map(d => d.title)).toEqual(["secret"]);
        });

        it("should forward connectionType, disableIdentityMap, refresh and logging to em.find", async () => {
            await seed();
            const spy = vi.spyOn(EntityManager.prototype, "find");
            const adapterOptions = {
                connectionType: "read",
                disableIdentityMap: true,
                refresh: true,
                logging: { label: "x" },
            } as const;

            await docs().findMany({}, { adapterOptions });

            expect(spy).toHaveBeenCalledWith(Doc, {}, expect.objectContaining(adapterOptions));
        });

        it("should not put the entities in the identity map with disableIdentityMap", async () => {
            const created = await docs().create({ title: "a" });
            const adapter = docs();
            const em = adapter.getDbClient();

            const [found] = await adapter.findMany(
                { id: created.id },
                { adapterOptions: { disableIdentityMap: true } },
            );

            expect(found?.title).toBe("a");
            expect(em.getUnitOfWork().getById(Doc, created.id)).toBeUndefined();
        });

        it("should not put the record in the identity map on exists", async () => {
            const created = await docs().create({ title: "a" });
            const adapter = docs();
            const em = adapter.getDbClient();

            expect(await adapter.exists({ id: created.id }, { adapterOptions: { disableIdentityMap: false } })).toBe(
                true,
            );
            expect(em.getUnitOfWork().getById(Doc, created.id)).toBeUndefined();
        });

        it("should send connectionType to count and the aggregates", async () => {
            await seed();
            const count = vi.spyOn(EntityManager.prototype, "count");
            const createQueryBuilder = vi.spyOn(EntityManager.prototype, "createQueryBuilder");

            await docs().count({}, { adapterOptions: { connectionType: "read" } });
            await docs()
                .sum("id" as any, {}, { adapterOptions: { connectionType: "read", schema: "other" } })
                .catch(() => undefined);

            expect(count).toHaveBeenCalledWith(Doc, {}, expect.objectContaining({ connectionType: "read" }));
            expect(createQueryBuilder).toHaveBeenCalledWith(Doc, undefined, "read", undefined);
        });

        it("should send schema to the creation and the native operations", async () => {
            const create = vi.spyOn(EntityManager.prototype, "create");
            const nativeUpdate = vi.spyOn(EntityManager.prototype, "nativeUpdate");
            const nativeDelete = vi.spyOn(EntityManager.prototype, "nativeDelete");
            const adapterOptions = { schema: "other" };

            await docs()
                .create({ title: "a" }, { adapterOptions })
                .catch(() => undefined);
            await docs()
                .updateMany({}, { title: "b" }, { adapterOptions })
                .catch(() => undefined);
            await docs()
                .deleteMany({}, { adapterOptions })
                .catch(() => undefined);

            expect(create).toHaveBeenCalledWith(Doc, expect.anything(), { schema: "other" });
            expect(nativeUpdate).toHaveBeenCalledWith(
                Doc,
                {},
                expect.anything(),
                expect.objectContaining({ schema: "other" }),
            );
            expect(nativeDelete).toHaveBeenCalledWith(Doc, {}, expect.objectContaining({ schema: "other" }));
        });

        it("should leave the options of the calls untouched when adapterOptions isn't given", async () => {
            const find = vi.spyOn(EntityManager.prototype, "find");
            const count = vi.spyOn(EntityManager.prototype, "count");

            await docs().findMany({});
            await docs().count({});

            expect(Object.keys(find.mock.calls[0]![2]!)).toEqual(
                expect.not.arrayContaining(["filters", "schema", "connectionType"]),
            );
            expect(count).toHaveBeenCalledWith(Doc, {}, {});
        });
    });
});

describe("configuração global", () => {
    class Book {
        id!: number;
        title!: string;
    }

    const BookSchema = new EntitySchema<Book>({
        class: Book,
        properties: {
            id: { type: "number", primary: true },
            title: { type: "string" },
        },
    });

    let orm: MikroORM;

    const repo = (config: Partial<ConstructorParameters<typeof VSRepoMikroOrmAdapter<Book>>[1]> = {}) =>
        new VSRepoMikroOrmAdapter<Book>(orm.em.fork(), { entity: Book, ...config });

    /** `escapeLikeWildcards` isn't supported on SQLite, and the filter is only inspected, so the provider is replaced. */
    const postgresRepo: typeof repo = config => repo({ provider: "postgresql", ...config });

    /** An `EntityManager` whose platform can't be detected, to make the provider be required by config. */
    const emWithUndetectablePlatform = () => {
        const em = orm.em.fork();
        const platform = em.getPlatform();

        return new Proxy(em, {
            get: (target, prop) =>
                prop === "getPlatform"
                    ? () => Object.create(Object.getPrototypeOf(Object.getPrototypeOf(platform)))
                    : (target as any)[prop],
        }) as unknown as EntityManager;
    };

    /** The `where` that a `findMany({ title: { contains: "100%" } })` sends to the Mikro ORM. */
    async function likeSentBy(adapter: VSRepoMikroOrmAdapter<Book>): Promise<string> {
        vi.restoreAllMocks();
        const spy = vi.spyOn(EntityManager.prototype, "find");

        await adapter.findMany({ title: { contains: "100%" } });

        return (spy.mock.calls[0]![1] as any).title.$like;
    }

    /** The lock mode of the first query of `updateManyReturning`, which selects the rows. */
    async function lockModeUsedBy(adapter: VSRepoMikroOrmAdapter<Book>): Promise<LockMode | undefined> {
        vi.restoreAllMocks();
        const spy = vi.spyOn(EntityManager.prototype, "find");

        await adapter.updateManyReturning({ title: "x" }, { title: "y" });

        return spy.mock.calls.find(call => (call[2] as any)?.lockMode !== undefined)?.[2]?.lockMode;
    }

    beforeAll(async () => {
        orm = await MikroORM.init({
            dbName: ":memory:",
            entities: [BookSchema],
            allowGlobalContext: true,
        });
        await orm.schema.refresh();
    });

    afterAll(async () => {
        await orm.close();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        VSRepoMikroOrmAdapter.setGlobalConfig({});
        VSRepoMikroOrmAdapter.setGlobalConfig({}, "analytics");
    });

    describe("MikroOrmGlobalConfig", () => {
        describe("defaults (no global config)", () => {
            it("should not escape the LIKE wildcards", async () => {
                expect(await likeSentBy(repo())).toBe("%100%%");
            });

            it("should lock with PESSIMISTIC_WRITE", async () => {
                expect(await lockModeUsedBy(repo())).toBe(LockMode.PESSIMISTIC_WRITE);
            });

            it("should detect the provider from the platform", () => {
                expect(() => repo()).not.toThrow();
            });
        });

        describe("escapeLikeWildcards", () => {
            it("should be used when the adapter config doesn't set it", async () => {
                VSRepoMikroOrmAdapter.setGlobalConfig({ escapeLikeWildcards: true });

                expect(await likeSentBy(postgresRepo())).toBe("%100\\%%");
            });

            it("should be overridden by the adapter config, even by `false`", async () => {
                VSRepoMikroOrmAdapter.setGlobalConfig({ escapeLikeWildcards: true });

                expect(await likeSentBy(repo({ escapeLikeWildcards: false }))).toBe("%100%%");
            });

            it("should be overridden the other way around too", async () => {
                VSRepoMikroOrmAdapter.setGlobalConfig({ escapeLikeWildcards: false });

                expect(await likeSentBy(postgresRepo({ escapeLikeWildcards: true }))).toBe("%100\\%%");
            });

            it("should escape with brackets on SQL Server", async () => {
                expect(await likeSentBy(repo({ provider: "mssql", escapeLikeWildcards: true }))).toBe("%100[%]%");
            });

            it.each(["sqlite", "oracledb"] as const)("should throw NOT_SUPPORTED on %s", provider => {
                VSRepoMikroOrmAdapter.setGlobalConfig({ escapeLikeWildcards: true });

                expect(() => repo({ provider })).toThrow(
                    expect.objectContaining({ code: AdapterErrorCode.NOT_SUPPORTED }),
                );
                expect(() => repo({ provider, escapeLikeWildcards: false })).not.toThrow();
            });
        });

        describe("manyReturningLockMode", () => {
            it("should be used when the adapter config doesn't set it", async () => {
                VSRepoMikroOrmAdapter.setGlobalConfig({ manyReturningLockMode: LockMode.NONE });

                expect(await lockModeUsedBy(repo())).toBe(LockMode.NONE);
            });

            it("should be overridden by the adapter config", async () => {
                VSRepoMikroOrmAdapter.setGlobalConfig({ manyReturningLockMode: LockMode.NONE });

                expect(await lockModeUsedBy(repo({ manyReturningLockMode: LockMode.PESSIMISTIC_WRITE_OR_FAIL }))).toBe(
                    LockMode.PESSIMISTIC_WRITE_OR_FAIL,
                );
            });
        });

        describe("logLevel", () => {
            const levelOf = (adapter: VSRepoMikroOrmAdapter<Book>): VSLogLevel => (adapter as any).logger.getLogLevel();

            it("should default to WARN", () => {
                expect(levelOf(repo())).toBe(VSLogLevel.WARN);
            });

            it("should be used when the adapter config doesn't set it", () => {
                vi.spyOn(console, "log").mockImplementation(() => {});
                VSRepoMikroOrmAdapter.setGlobalConfig({ logLevel: VSLogLevel.DEBUG });

                expect(levelOf(repo())).toBe(VSLogLevel.DEBUG);
            });

            it("should be overridden by the adapter config", () => {
                VSRepoMikroOrmAdapter.setGlobalConfig({ logLevel: VSLogLevel.DEBUG });

                expect(levelOf(repo({ logLevel: VSLogLevel.NONE }))).toBe(VSLogLevel.NONE);
            });

            it("should log the initialization at INFO and the resolved operations at DEBUG", async () => {
                const log = vi.spyOn(console, "log").mockImplementation(() => {});

                const adapter = repo({ logLevel: VSLogLevel.DEBUG });
                await adapter.query("select 1");

                const output = log.mock.calls.map(call => String(call[0]));

                expect(output.some(line => line.includes("[INFO]") && line.includes("initialized"))).toBe(true);
                expect(output.some(line => line.includes("[DEBUG]") && line.includes("Running raw query:"))).toBe(true);
            });

            it("should not log anything with NONE", async () => {
                const log = vi.spyOn(console, "log").mockImplementation(() => {});

                await repo({ logLevel: VSLogLevel.NONE }).query("select 1");

                expect(log).not.toHaveBeenCalled();
            });
        });

        describe("provider", () => {
            it("should be used when the platform can't be detected and the adapter config doesn't set it", () => {
                expect(() => new VSRepoMikroOrmAdapter<Book>(emWithUndetectablePlatform(), { entity: Book })).toThrow(
                    expect.objectContaining({ code: AdapterErrorCode.NOT_SUPPORTED }),
                );

                VSRepoMikroOrmAdapter.setGlobalConfig({ provider: "sqlite" });

                expect(
                    () => new VSRepoMikroOrmAdapter<Book>(emWithUndetectablePlatform(), { entity: Book }),
                ).not.toThrow();
            });

            it("should be overridden by the adapter config", () => {
                VSRepoMikroOrmAdapter.setGlobalConfig({ provider: "mongodb" as any });

                expect(() => repo()).toThrow(
                    expect.objectContaining({ code: AdapterErrorCode.INVALID_ADAPTER_CONFIG }),
                );
                expect(() => repo({ provider: "sqlite" })).not.toThrow();
            });
        });

        describe("contextName", () => {
            const levelOf = (adapter: VSRepoMikroOrmAdapter<Book>): VSLogLevel => (adapter as any).logger.getLogLevel();

            it("should be returned by getContextName", () => {
                expect(repo().getContextName()).toBeUndefined();
                expect(repo({ contextName: "analytics" }).getContextName()).toBe("analytics");
            });

            it("should keep the global config of each context apart", () => {
                VSRepoMikroOrmAdapter.setGlobalConfig({ logLevel: VSLogLevel.ERROR });
                VSRepoMikroOrmAdapter.setGlobalConfig({ logLevel: VSLogLevel.NONE }, "analytics");

                expect(levelOf(repo())).toBe(VSLogLevel.ERROR);
                expect(levelOf(repo({ contextName: "analytics" }))).toBe(VSLogLevel.NONE);
            });

            it("should not inherit from the default context", () => {
                VSRepoMikroOrmAdapter.setGlobalConfig({ logLevel: VSLogLevel.ERROR });

                expect(levelOf(repo({ contextName: "other" }))).toBe(VSLogLevel.WARN);
            });
        });

        describe("setGlobalConfig", () => {
            it("should replace the previous config instead of merging it", async () => {
                VSRepoMikroOrmAdapter.setGlobalConfig({ escapeLikeWildcards: true });
                VSRepoMikroOrmAdapter.setGlobalConfig({ manyReturningLockMode: LockMode.NONE });

                expect(await likeSentBy(repo())).toBe("%100%%");
                expect(await lockModeUsedBy(repo())).toBe(LockMode.NONE);
            });

            it("should reset to the built-in defaults when called with `{}`", async () => {
                VSRepoMikroOrmAdapter.setGlobalConfig({
                    escapeLikeWildcards: true,
                    manyReturningLockMode: LockMode.NONE,
                });
                VSRepoMikroOrmAdapter.setGlobalConfig({});

                expect(await likeSentBy(repo())).toBe("%100%%");
                expect(await lockModeUsedBy(repo())).toBe(LockMode.PESSIMISTIC_WRITE);
            });

            it("should not affect adapters created before the call", async () => {
                const before = repo();

                VSRepoMikroOrmAdapter.setGlobalConfig({
                    escapeLikeWildcards: true,
                    manyReturningLockMode: LockMode.NONE,
                });

                expect(await likeSentBy(before)).toBe("%100%%");
                expect(await lockModeUsedBy(before)).toBe(LockMode.PESSIMISTIC_WRITE);
                expect(await likeSentBy(postgresRepo())).toBe("%100\\%%");
            });

            it("should apply the same config to every adapter created afterwards", async () => {
                VSRepoMikroOrmAdapter.setGlobalConfig({ escapeLikeWildcards: true });

                expect(await likeSentBy(postgresRepo())).toBe("%100\\%%");
                expect(await likeSentBy(postgresRepo())).toBe("%100\\%%");
            });
        });
    });
});

describe("compatibilidade com Oracle", () => {
    class Author {
        id!: number;
        name!: string;
        books?: Book[];
    }

    class Book {
        id!: number;
        title!: string;
        pages!: number;
        published?: boolean;
        author?: Author | null;
    }

    class Geo {
        lat?: number | null;
        lng?: number | null;
    }

    class Address {
        street?: string | null;
        city?: string | null;
        geo?: Geo | null;
    }

    class Shop {
        id!: number;
        address?: Address | null;
        extra?: Address | null;
    }

    const optional = { type: "string", nullable: true } as const;
    const GeoSchema = new EntitySchema<Geo>({
        class: Geo,
        embeddable: true,
        properties: { lat: { type: "number", nullable: true }, lng: { type: "number", nullable: true } },
    });
    const AddressSchema = new EntitySchema<Address>({
        class: Address,
        embeddable: true,
        properties: {
            street: optional,
            city: optional,
            geo: { kind: "embedded", entity: () => Geo, nullable: true },
        },
    });
    const ShopSchema = new EntitySchema<Shop>({
        class: Shop,
        properties: {
            id: { type: "number", primary: true },
            address: { kind: "embedded", entity: () => Address, nullable: true },
            extra: { kind: "embedded", entity: () => Address, nullable: true, object: true },
        },
    });

    const AuthorSchema = new EntitySchema<Author>({
        class: Author,
        properties: {
            id: { type: "number", primary: true },
            name: { type: "string" },
            books: { kind: "1:m", entity: () => Book, mappedBy: "author" },
        },
    });

    const BookSchema = new EntitySchema<Book>({
        class: Book,
        properties: {
            id: { type: "number", primary: true },
            title: { type: "string" },
            pages: { type: "number" },
            published: { type: "boolean", nullable: true },
            author: { kind: "m:1", entity: () => Author, nullable: true },
        },
    });

    let orm: MikroORM;

    // The Oracle provider is forced on a SQLite connection: only the pure logic that depends on the provider is exercised.
    const repo = (provider?: "oracledb") => new VSRepoMikroOrmAdapter<Book>(orm.em.fork(), { entity: Book, provider });
    const normalize = (adapter: VSRepoMikroOrmAdapter<Book>, rows: any[]): any[] =>
        (adapter as any).normalizeInsertRows(rows);

    describe("bulk where", () => {
        /** Whether the filter goes in the double subquery that MySQL and MariaDB need. */
        async function isWrapped(provider: MikroOrmProvider, where: any): Promise<boolean> {
            vi.restoreAllMocks();
            const spy = vi.spyOn(EntityManager.prototype, "nativeDelete").mockResolvedValue(0);

            await new VSRepoMikroOrmAdapter<any>(orm.em.fork(), { entity: Author, provider }).deleteMany(where);

            return String((spy.mock.calls[0]![1] as any).id?.$in?.sql).includes("vsrepo_matched");
        }

        const ignoreCase = { name: { equals: "a", ignoreCase: true } };
        const toMany = { books: { _some: { title: "a" } } };

        it("should be wrapped only on MySQL, with ignoreCase or a to-many filter", async () => {
            expect(await isWrapped("mysql", ignoreCase)).toBe(true);
            expect(await isWrapped("mysql", { OR: [toMany] })).toBe(true);
            expect(await isWrapped("mysql", { name: "a" })).toBe(false);
        });

        it("should select distinct keys, so MariaDB doesn't merge the subqueries", async () => {
            const spy = vi.spyOn(EntityManager.prototype, "nativeDelete").mockResolvedValue(0);

            await new VSRepoMikroOrmAdapter<any>(orm.em.fork(), { entity: Author, provider: "mysql" }).deleteMany(
                toMany,
            );

            expect(String((spy.mock.calls.at(-1)![1] as any).id.$in.sql)).toContain("from (select distinct ");
        });

        it.each(["postgresql", "sqlite", "mssql", "oracledb"] as const)(
            "should not be wrapped on %s",
            async provider => {
                expect(await isWrapped(provider, ignoreCase)).toBe(false);
                expect(await isWrapped(provider, toMany)).toBe(false);
            },
        );
    });

    beforeAll(async () => {
        orm = await MikroORM.init({
            dbName: ":memory:",
            entities: [AuthorSchema, BookSchema, GeoSchema, AddressSchema, ShopSchema],
            allowGlobalContext: true,
        });
        await orm.schema.refresh();
    });

    afterAll(async () => {
        await orm.close();
    });

    describe("normalizeInsertRows", () => {
        const rows = () => [{ title: "a", pages: 1 }, { title: "b", pages: 2, published: true }, { title: "c" }];

        it("should leave the rows untouched outside of Oracle", () => {
            const input = rows();

            expect(normalize(repo(), input)).toBe(input);
        });

        describe("on Oracle", () => {
            it("should give every row the same keys, filling the missing ones with DEFAULT", () => {
                const result = normalize(repo("oracledb"), rows());

                expect(result.map(row => Object.keys(row))).toEqual(Array(3).fill(["title", "pages", "published"]));
                expect(result[1]).toMatchObject({ title: "b", pages: 2, published: true });
                expect(result[0].published).toBeInstanceOf(RawQueryFragment);
                expect(result[2].pages).toBeInstanceOf(RawQueryFragment);
                expect(result[0]).toMatchObject({ title: "a", pages: 1 });
            });

            it("should treat an undefined value as a missing one", () => {
                const result = normalize(repo("oracledb"), [
                    { title: "a", pages: undefined },
                    { title: "b", pages: 2 },
                ]);

                expect(result[0].pages).toBeInstanceOf(RawQueryFragment);
                expect(result[1].pages).toBe(2);
            });

            it("should not copy the rows when they already have the same keys", () => {
                const input = [
                    { title: "a", pages: 1 },
                    { title: "b", pages: 2 },
                ];

                expect(normalize(repo("oracledb"), input)).toBe(input);
            });

            describe("with inline embeddables", () => {
                const isDefault = (value: unknown) => value instanceof RawQueryFragment;
                /** Shows `DEFAULT` in place of the raw fragment. */
                const readable = (value: any): any =>
                    isDefault(value)
                        ? "DEFAULT"
                        : value && typeof value === "object" && !Array.isArray(value)
                          ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, readable(item)]))
                          : value;
                const fill = (rows: any[]) =>
                    normalize(
                        new VSRepoMikroOrmAdapter<any>(orm.em.fork(), { entity: Shop, provider: "oracledb" }),
                        rows,
                    ).map(readable);

                it("should fill the columns that only another row has", () => {
                    expect(fill([{ address: { street: "s1" } }, { address: { street: "s2", city: "c2" } }])).toEqual([
                        { address: { street: "s1", city: "DEFAULT" } },
                        { address: { street: "s2", city: "c2" } },
                    ]);
                });

                it("should fill a missing embeddable with DEFAULT and a null one with null", () => {
                    const geo = { lat: null, lng: null };

                    expect(fill([{ id: 1 }, { id: 2, address: null }, { id: 3, address: { city: "c" } }])).toEqual([
                        {
                            id: 1,
                            address: { street: "DEFAULT", city: "DEFAULT", geo: { lat: "DEFAULT", lng: "DEFAULT" } },
                        },
                        { id: 2, address: { street: null, city: null, geo } },
                        { id: 3, address: { street: "DEFAULT", city: "c", geo: { lat: "DEFAULT", lng: "DEFAULT" } } },
                    ]);
                });

                it("should fill a nested embeddable", () => {
                    expect(fill([{ address: { geo: { lat: 1 } } }, { address: { geo: { lng: 2 } } }])).toEqual([
                        { address: { geo: { lat: 1, lng: "DEFAULT" } } },
                        { address: { geo: { lat: "DEFAULT", lng: 2 } } },
                    ]);
                });

                it("should fill a missing embeddable stored as JSON with null, as Mikro ORM would write the raw DEFAULT as data", () => {
                    expect(fill([{ extra: { street: "s" } }, { extra: { city: "c" } }, {}])).toEqual([
                        { extra: { street: "s" } },
                        { extra: { city: "c" } },
                        { extra: null },
                    ]);
                });

                it("should not change the given rows", () => {
                    const input = [{ address: { street: "s1" } }, { address: { city: "c2" } }];

                    fill(input);

                    expect(input).toEqual([{ address: { street: "s1" } }, { address: { city: "c2" } }]);
                });
            });

            it("should not touch a single row or an empty list", () => {
                const single = [{ title: "a" }];
                const empty: any[] = [];

                expect(normalize(repo("oracledb"), single)).toBe(single);
                expect(normalize(repo("oracledb"), empty)).toBe(empty);
            });
        });
    });

    describe("ignoreCase alias quoting", () => {
        const sqlOf = (options: Parameters<typeof parseMikroOrmWhere>[2]) => {
            const em = orm.em.fork();
            const where = parseMikroOrmWhere(
                { title: { contains: "A", ignoreCase: true } } as any,
                orm.getMetadata().get(Book),
                options,
            );

            return em.createQueryBuilder(Book, "b0").select("*").where(where).getFormattedQuery();
        };

        it("should quote the alias with the given function (Oracle creates the aliases between quotes)", () => {
            expect(sqlOf({ quoteIdentifier: identifier => `"${identifier}"` })).toContain('lower("b0".`title`)');
        });

        it("should keep the alias as it is without it", () => {
            expect(sqlOf({})).toContain("lower(b0.`title`)");
        });

        it("should be given by the adapter, using the quoting of the platform", async () => {
            const result = await repo().findMany({ title: { contains: "A", ignoreCase: true } });

            expect(result).toEqual([]);
        });
    });

    describe("ignoreCase alias quoting in relationsOptions", () => {
        /** The SQL of every raw fragment (the keys of `populateFilter` are the ones of `ignoreCase`). */
        const rawSqlOf = (value: unknown, found: string[] = []): string[] => {
            if (Array.isArray(value)) {
                value.forEach(item => rawSqlOf(item, found));
            } else if (value && typeof value === "object") {
                for (const symbol of Object.getOwnPropertySymbols(value)) {
                    const sql = RawQueryFragment.getKnownFragment(symbol)?.sql;

                    if (sql) found.push(sql);
                }

                Object.values(value).forEach(item => rawSqlOf(item, found));
            }

            return found;
        };

        it("should quote the alias of the where of a relation, like the main where does", () => {
            const adapter = new VSRepoMikroOrmAdapter<Author>(orm.em.fork(), { entity: Author });

            const read = (adapter as any).resolveRead({
                relations: { books: true },
                relationsOptions: { books: { where: { title: { contains: "a", ignoreCase: true } } } },
            });
            const sqls = rawSqlOf(read);

            expect(sqls.length).toBeGreaterThan(0);
            // The placeholder of the alias, quoted by the platform (SQLite uses backticks).
            expect(sqls.every(sql => sql.includes("`[::alias::]`"))).toBe(true);
        });
    });

    describe("ignoreCase alias placeholder quoting", () => {
        const meta: any = { properties: { title: { fieldNames: ["title_col"] } } };

        const fragmentSql = (quoteIdentifier: (identifier: string) => string) => {
            const where: any = parseMikroOrmWhere({ title: { contains: "A", ignoreCase: true } } as any, meta, {
                quoteIdentifier,
            });
            const symbol = Object.getOwnPropertySymbols(where.$and[0])[0]!;

            return RawQueryFragment.getKnownFragment(symbol)?.sql;
        };

        it.each([
            [
                "double quotes (PostgreSQL, Oracle)",
                (id: string) => `"${id.replaceAll('"', '""')}"`,
                'lower("[::alias::]".??)',
            ],
            [
                "backticks (MySQL, MariaDB, SQLite)",
                (id: string) => `\`${id.replaceAll("`", "``")}\``,
                "lower(`[::alias::]`.??)",
            ],
            // SQL Server escapes `]` as `]]`, which used to turn the alias placeholder into a broken identifier.
            ["brackets (SQL Server)", (id: string) => `[${id.replaceAll("]", "]]")}]`, "lower([[::alias::]].??)"],
        ])("should quote the alias placeholder with %s", (_name, quote, expected) => {
            expect(fragmentSql(quote)).toBe(expected);
        });
    });
});

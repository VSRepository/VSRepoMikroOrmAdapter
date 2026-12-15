import { EntityManager, EntitySchema, LockMode, MikroORM } from "@mikro-orm/sqlite";
import { AdapterErrorCode, VSRepoAdapterError } from "vsrepo";
import { VSRepoMikroOrmAdapter } from "./mikro-orm.adapter.js";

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

describe("adapterOptions: lock otimista (lockMode OPTIMISTIC + lockVersion)", () => {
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
            { select: { title: true } as any, adapterOptions: { lockMode: OPTIMISTIC, lockVersion: created.version } },
        );

        expect(found?.title).toBe("a");
    });

    it("should only check that the entity is versioned when lockVersion is omitted", async () => {
        const created = await docs().create({ title: "a" });

        expect(await docs().findOne({ id: created.id }, { adapterOptions: { lockMode: OPTIMISTIC } })).not.toBeNull();

        const plain = await plains().create({ name: "p" });
        const error = await errorOf(plains().findOne({ id: plain.id }, { adapterOptions: { lockMode: OPTIMISTIC } }));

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

        for (const adapterOptions of [{ lockVersion: 1 }, { lockMode: LockMode.PESSIMISTIC_WRITE, lockVersion: 1 }]) {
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

describe("adapterOptions: lock pessimista", () => {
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
        const error = await errorOf(docs().findMany({}, { adapterOptions: { lockMode: LockMode.PESSIMISTIC_WRITE } }));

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

describe("adapterOptions: escopo (filters, schema, connectionType, logging, ...)", () => {
    const seed = async () => {
        await docs().create({ title: "visible", hidden: false });
        await docs().create({ title: "secret", hidden: true });
    };

    it("should apply the default filter without adapterOptions and let filters turn it off", async () => {
        await seed();

        expect((await docs().findMany({})).map(d => d.title)).toEqual(["visible"]);
        expect(
            (await docs().findMany({}, { adapterOptions: { filters: { visible: false } } })).map(d => d.title).sort(),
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

        const [found] = await adapter.findMany({ id: created.id }, { adapterOptions: { disableIdentityMap: true } });

        expect(found?.title).toBe("a");
        expect(em.getUnitOfWork().getById(Doc, created.id)).toBeUndefined();
    });

    it("should not put the record in the identity map on exists", async () => {
        const created = await docs().create({ title: "a" });
        const adapter = docs();
        const em = adapter.getDbClient();

        expect(await adapter.exists({ id: created.id }, { adapterOptions: { disableIdentityMap: false } })).toBe(true);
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

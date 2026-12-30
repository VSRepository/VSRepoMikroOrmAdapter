import { Collection, EntitySchema, FlushMode, MikroORM } from "@mikro-orm/sqlite";
import { AdapterErrorCode } from "vsrepo";
import { VSRepoMikroOrmAdapter } from "./mikro-orm.adapter.js";

class Team {
    id!: number;
    name!: string;
}

class Tag {
    id!: number;
}

class User {
    id!: number;
    name!: string;
    age!: number;
    deleted!: boolean;
    team?: Team | null;
    tags = new Collection<Tag>(this);
}

const TeamSchema = new EntitySchema<Team>({
    class: Team,
    properties: { id: { type: "number", primary: true }, name: { type: "string" } },
});

const TagSchema = new EntitySchema<Tag>({
    class: Tag,
    properties: { id: { type: "number", primary: true } },
});

const UserSchema = new EntitySchema<User>({
    class: User,
    filters: {
        alive: { name: "alive", cond: { deleted: false }, default: true },
        adult: { name: "adult", cond: { age: { $gte: 18 } }, default: false },
    },
    properties: {
        id: { type: "number", primary: true },
        name: { type: "string" },
        age: { type: "number" },
        deleted: { type: "boolean" },
        team: { kind: "m:1", entity: () => Team, nullable: true },
        tags: { kind: "m:n", entity: () => Tag, owner: true },
    },
});

describe("alignment of the native queries with the EntityManager", () => {
    let orm: MikroORM;

    const setup = () => {
        const em = orm.em.fork();

        return { em, repo: new VSRepoMikroOrmAdapter<User>(em, { entity: User }) };
    };

    const query = (sql: string) => orm.em.getConnection().execute(sql);
    const storedAge = async () => (await query("select age from user where id = 1"))[0]?.age;

    beforeAll(async () => {
        orm = await MikroORM.init({ dbName: ":memory:", entities: [TeamSchema, TagSchema, UserSchema] });
    });

    afterAll(async () => {
        await orm.close();
    });

    beforeEach(async () => {
        await orm.schema.refresh();

        const em = orm.em.fork();

        em.create(Team, { id: 1, name: "Red" });
        em.create(Tag, { id: 1 });
        em.create(Tag, { id: 2 });
        em.create(User, { id: 1, name: "Ana", age: 10, deleted: false, team: 1, tags: [1] });
        em.create(User, { id: 2, name: "Bob", age: 20, deleted: false, tags: [1] });
        em.create(User, { id: 3, name: "Cy", age: 100, deleted: true, team: 1 });

        await em.flush();
    });

    describe.each(["updateMany", "updateManyReturning"] as const)("many-to-many in %s", method => {
        it.each([
            ["primary keys", [2]],
            ["an empty array", []],
            ["null", null],
        ])("should reject %s without writing anything", async (_case, tags) => {
            const { repo } = setup();

            await expect(repo[method]({ id: { in: [1, 2] } }, { name: "z", tags } as any)).rejects.toMatchObject({
                code: AdapterErrorCode.NOT_SUPPORTED,
                message: expect.stringContaining("'tags'"),
            });

            expect(await query("select name from user where id < 3 order by id")).toEqual([
                { name: "Ana" },
                { name: "Bob" },
            ]);
            expect(await query("select user_id, tag_id from user_tags order by user_id")).toEqual([
                { user_id: 1, tag_id: 1 },
                { user_id: 2, tag_id: 1 },
            ]);
        });

        it("should ignore an undefined many-to-many and still write a many-to-one", async () => {
            const { repo } = setup();

            await repo[method]({ id: 1 }, { team: null, tags: undefined } as any);

            expect(await query("select team_id from user where id = 1")).toEqual([{ team_id: null }]);
        });
    });

    it("exists should see what the EntityManager has pending, as count does", async () => {
        const { em, repo } = setup();
        em.persist(em.create(User, { id: 9, name: "New", age: 1, deleted: false }));

        expect(await repo.exists({ name: "New" })).toBe(true);
    });

    it("exists should respect FlushMode.COMMIT, as count does", async () => {
        const em = orm.em.fork({ flushMode: FlushMode.COMMIT });
        em.persist(em.create(User, { id: 9, name: "New", age: 1, deleted: false }));

        expect(await new VSRepoMikroOrmAdapter<User>(em, { entity: User }).exists({ name: "New" })).toBe(false);
    });

    describe("db given to an adapter of the global EntityManager", () => {
        const ana = { name: { equals: "ANA", ignoreCase: true } } as const;

        it.each<[string, (repo: VSRepoMikroOrmAdapter<User>, db: any) => Promise<unknown>]>([
            ["findMany with ignoreCase", (repo, db) => repo.findMany(ana, { db })],
            [
                "relationsOptions with ignoreCase",
                (repo, db) =>
                    repo.findMany({}, {
                        db,
                        relations: { team: true },
                        relationsOptions: { team: { where: ana } },
                    } as any),
            ],
            ["updateMany with ignoreCase", (repo, db) => repo.updateMany(ana, { age: 1 }, { db })],
            ["deleteMany with ignoreCase", (repo, db) => repo.deleteMany(ana, { db })],
            ["sum", (repo, db) => repo.sum("age", {}, { db })],
            ["incrementOne", (repo, db) => repo.incrementOne("age", 1, { id: 1 }, { db })],
            ["incrementMany", (repo, db) => repo.incrementMany("age", 1, {}, { db })],
            ["incrementManyReturning", (repo, db) => repo.incrementManyReturning("age", 1, {}, { db })],
        ])("should be enough for %s", async (_case, run) => {
            const repo = new VSRepoMikroOrmAdapter<User>(orm.em as any, { entity: User });

            await expect(run(repo, orm.em.fork())).resolves.toBeDefined();
        });
    });

    describe("aggregations", () => {
        it("should apply the default filters", async () => {
            const { repo } = setup();

            expect(await repo.sum("age")).toBe(30);
            expect(await repo.average("age")).toBe(15);
            expect(await repo.min("age")).toBe(10);
            expect(await repo.max("age")).toBe(20);
        });

        it("should follow the 'filters' of adapterOptions", async () => {
            const { repo } = setup();
            const sum = (filters: any) => repo.sum("age", {}, { adapterOptions: { filters } });

            expect(await sum(false)).toBe(130);
            expect(await sum({ alive: false })).toBe(130);
            expect(await sum({ adult: true })).toBe(20);
        });

        it("should combine the filters with a where, including an OR and a relation", async () => {
            const { repo } = setup();

            expect(await repo.sum("age", { team: { _with: { name: "Red" } } })).toBe(10);
            expect(await repo.sum("age", { OR: [{ id: 1 }, { id: 3 }] })).toBe(10);
        });

        it("should see a new entity that was not flushed yet, like count", async () => {
            const { em, repo } = setup();
            em.create(User, { name: "New", age: 5, deleted: false });

            expect(await repo.sum("age")).toBe(35);
            expect(await repo.count()).toBe(3);
        });

        it("should not flush with FlushMode.COMMIT", async () => {
            const { em, repo } = setup();
            em.setFlushMode(FlushMode.COMMIT);
            em.create(User, { name: "New", age: 5, deleted: false });

            expect(await repo.sum("age")).toBe(30);
        });
    });

    describe.each([
        ["incrementOne", 52],
        ["decrementOne", 48],
        ["multiplyOne", 100],
        ["divideOne", 25],
    ] as const)("%s", (method, expected) => {
        it.each([undefined, { select: { id: true, age: true } }] as const)(
            "should start from a change that was not flushed yet (options: %j)",
            async options => {
                const { em, repo } = setup();
                const user = await em.findOneOrFail(User, 1);
                user.age = 50;

                expect((await repo[method]("age", 2, { id: 1 }, options as any)).age).toBe(expected);
                expect(await storedAge()).toBe(expected);
            },
        );
    });
});

describe("aggregations with relations", () => {
    class Owner {
        id!: number;
        name!: string;
        price!: number;
        deleted!: boolean;
        shelves = new Collection<Shelf>(this);
    }

    class Shelf {
        id!: number;
        deleted!: boolean;
        owner?: Owner | null;
    }

    class Item {
        id!: number;
        price!: number;
        name!: string;
        owner!: Owner;
        backup?: Owner | null;
        parent?: Item | null;
        badge?: Badge | null;
        parts = new Collection<Part>(this);
        tags = new Collection<Owner>(this);
    }

    class Part {
        id!: number;
        name!: string;
        price!: number;
        deleted!: boolean;
        item!: Item;
    }

    class Badge {
        id!: number;
        price!: number;
        item!: Item;
    }

    const id = { type: "number", primary: true } as const;
    const number = { type: "number" } as const;
    const text = { type: "string" } as const;
    const deleted = { type: "boolean", default: false } as const;
    const filters = { alive: { name: "alive", cond: { deleted: false }, default: true } };

    const entities = [
        new EntitySchema<Owner>({
            class: Owner,
            filters,
            properties: {
                id,
                name: text,
                price: number,
                deleted,
                shelves: { kind: "1:m", entity: () => Shelf, mappedBy: "owner" },
            },
        }),
        new EntitySchema<Shelf>({
            class: Shelf,
            filters,
            properties: { id, deleted, owner: { kind: "m:1", entity: () => Owner, nullable: true } },
        }),
        new EntitySchema<Item>({
            class: Item,
            properties: {
                id,
                price: number,
                name: text,
                owner: { kind: "m:1", entity: () => Owner },
                backup: { kind: "m:1", entity: () => Owner, nullable: true },
                parent: { kind: "m:1", entity: () => Item, nullable: true },
                badge: { kind: "1:1", entity: () => Badge, mappedBy: "item", nullable: true },
                parts: { kind: "1:m", entity: () => Part, mappedBy: "item" },
                tags: { kind: "m:n", entity: () => Owner, owner: true },
            },
        }),
        new EntitySchema<Part>({
            class: Part,
            filters,
            properties: {
                id,
                name: text,
                price: number,
                deleted,
                item: { kind: "m:1", entity: () => Item },
            },
        }),
        new EntitySchema<Badge>({
            class: Badge,
            properties: { id, price: number, item: { kind: "1:1", entity: () => Item, owner: true } },
        }),
    ];

    let orm: MikroORM;
    let queries: string[];

    const items = () => new VSRepoMikroOrmAdapter<Item>(orm.em.fork(), { entity: Item });

    beforeAll(async () => {
        queries = [];
        orm = await MikroORM.init({
            dbName: ":memory:",
            entities,
            debug: ["query"],
            colors: false,
            logger: message => queries.push(message),
        });
        await orm.schema.create();

        const em = orm.em.fork();
        await em.insertMany(Owner, [
            { id: 1, name: "o", price: 1000 },
            { id: 2, name: "o", price: 1000, deleted: true },
        ] as any);
        await em.insertMany(Item, [
            { id: 1, price: 10, name: "a", owner: 1, backup: 2 },
            { id: 2, price: 10, name: "b", owner: 1, parent: 1 },
            { id: 3, price: 40, name: "c", owner: 1, parent: 1 },
            { id: 4, price: 500, name: "d", owner: 2, parent: 1 },
        ] as any);
        await em.insertMany(Part, [
            { id: 1, name: "p", price: 7, item: 1 },
            { id: 2, name: "p", price: 7, item: 1 },
            { id: 3, name: "p", price: 7, item: 2 },
            { id: 4, name: "p", price: 7, item: 3, deleted: true },
        ] as any);
        await em.insertMany(Owner, [{ id: 3, name: "x", price: 5 }] as any);
        await em.insertMany(Shelf, [
            { id: 1, owner: 1 },
            { id: 2, owner: 3, deleted: true },
        ] as any);
        await em.insertMany(Badge, [
            { id: 7, price: 3, item: 1 },
            { id: 8, price: 3, item: 3 },
        ] as any);

        const item = await em.findOneOrFail(Item, 1, { populate: ["tags"] });
        item.tags.add(em.getReference(Owner, 1), em.getReference(Owner, 2));
        await em.flush();
    });

    afterAll(async () => {
        await orm.close();
    });

    it.each([
        ["no where", undefined, [1, 2, 3]],
        ["a column of the entity", { price: 10 }, [1, 2]],
        ["ignoreCase", { name: { contains: "A", ignoreCase: true } }, [1]],
        ["_with on a many-to-one", { owner: { _with: { name: "o" } } }, [1, 2, 3]],
        ["_with on a filtered optional relation", { backup: { _with: { name: "o" } } }, []],
        ["_with on a self relation", { parent: { _with: { price: 10 } } }, [2, 3]],
        ["a nested _with", { parent: { _with: { owner: { _with: { price: 1000 } } } } }, [2, 3]],
        ["_some", { parts: { _some: { name: "p" } } }, [1, 2]],
        ["_none", { parts: { _none: { name: "p" } } }, [3]],
        ["_some on a many-to-many", { tags: { _some: { name: "o" } } }, [1]],
        ["the key of an inverse one-to-one", { badge: 7 }, [1]],
        ["_with on an inverse one-to-one", { badge: { _with: { price: 3 } } }, [1, 3]],
        ["_without on an inverse one-to-one", { badge: { _without: {} } }, [2]],
        ["OR with a relation", { OR: [{ id: 3 }, { badge: { _with: { id: 7 } } }] }, [1, 3]],
        ["NOT with a relation", { NOT: { parent: { _with: { price: 10 } } } }, null],
    ] as [string, any, number[] | null][])(
        "should aggregate the records of findMany with %s",
        async (_, where, ids) => {
            const found = await items().findMany(where);
            const prices = found.map(item => item.price);
            const total = prices.reduce((sum, price) => sum + price, 0);

            if (ids) expect(found.map(item => item.id).sort((a, b) => a - b)).toEqual(ids);

            expect(await items().count(where)).toBe(prices.length);
            expect(await items().sum("price", where)).toBe(prices.length ? total : null);
            expect(await items().average("price", where)).toBe(prices.length ? total / prices.length : null);
            expect(await items().min("price", where)).toBe(prices.length ? Math.min(...prices) : null);
            expect(await items().max("price", where)).toBe(prices.length ? Math.max(...prices) : null);
        },
    );

    it("should follow the 'filters' of adapterOptions on the relations", async () => {
        const options = { adapterOptions: { filters: false } } as any;

        expect(await items().sum("price", undefined, options)).toBe(560);
        expect(await items().sum("price", { parts: { _some: { name: "p" } } } as any, options)).toBe(60);
    });

    it("should apply the filters of a to-many relation when there is no join", async () => {
        const owners = new VSRepoMikroOrmAdapter<Owner>(orm.em.fork(), { entity: Owner });

        expect(await owners.sum("price", { shelves: { _some: {} } })).toBe(1000);
        expect(await owners.sum("price", { shelves: { _none: {} } })).toBe(5);
    });

    it("should only use a subquery when there is a join", async () => {
        const owners = new VSRepoMikroOrmAdapter<Owner>(orm.em.fork(), { entity: Owner });
        queries.length = 0;
        await owners.min("price", { name: "o" });

        expect(queries).toHaveLength(1);
        expect(queries[0]).not.toMatch(/distinct|\(select/);
    });
});

describe("adapterOptions.logging on the writes", () => {
    let orm: MikroORM;
    const logs: string[] = [];

    const label = (name: string) => ({ adapterOptions: { logging: { label: name } } });
    const repo = (em = orm.em.fork()) => new VSRepoMikroOrmAdapter<Team>(em, { entity: Team });
    const writes = () => logs.splice(0).filter(log => /insert|update|delete/.test(log));

    beforeAll(async () => {
        orm = await MikroORM.init({
            dbName: ":memory:",
            entities: [TeamSchema],
            logger: message => logs.push(message),
            debug: ["query"],
            colors: false,
        });
    });

    afterAll(async () => {
        await orm.close();
    });

    beforeEach(async () => {
        await orm.schema.refresh();
        await orm.em.fork().insertMany(Team, [
            { id: 1, name: "Red" },
            { id: 2, name: "Blue" },
        ]);
        logs.length = 0;
    });

    const cases: [string, (repo: VSRepoMikroOrmAdapter<Team>, options: any) => Promise<unknown>][] = [
        ["create", (r, o) => r.create({ id: 3, name: "x" }, o)],
        ["create with select", (r, o) => r.create({ id: 3, name: "x" }, { ...o, select: { id: true } })],
        ["createMany", (r, o) => r.createMany([{ id: 3, name: "x" }], o)],
        ["createManyReturning", (r, o) => r.createManyReturning([{ id: 3, name: "x" }], o)],
        ["save", (r, o) => r.save({ id: 1, name: "x" }, o)],
        ["saveMany", (r, o) => r.saveMany([{ id: 1, name: "x" }], o)],
        ["update", (r, o) => r.update({ id: 1 }, { name: "x" }, o)],
        ["updateMany", (r, o) => r.updateMany({ id: 1 }, { name: "x" }, o)],
        ["updateManyReturning", (r, o) => r.updateManyReturning({ id: 1 }, { name: "x" }, o)],
        ["upsert", (r, o) => r.upsert({ id: 1 }, { name: "x" }, { name: "x" }, o)],
        ["delete", (r, o) => r.delete({ id: 1 }, o)],
        ["deleteManyReturning", (r, o) => r.deleteManyReturning({ id: 1 }, o)],
        ["incrementOne", (r, o) => r.incrementOne("id", 5, { id: 2 }, o).catch(() => undefined)],
    ];

    it.each(cases)("should reach the write of %s", async (_case, run) => {
        await run(repo(), label("LBL"));

        const own = writes();

        expect(own.length).toBeGreaterThan(0);
        expect(own.every(log => log.includes("LBL"))).toBe(true);

        // The same inside a transaction of the user, whose own writes don't get the label.
        await orm.schema.refresh();
        await orm.em.fork().insertMany(Team, [
            { id: 1, name: "Red" },
            { id: 2, name: "Blue" },
        ]);
        logs.length = 0;

        await repo().runInTransaction(async tx => {
            await run(repo(), { db: tx, ...label("LBL") });

            const inside = writes();

            expect(inside.length).toBeGreaterThan(0);
            expect(inside.every(log => log.includes("LBL"))).toBe(true);

            await repo().create({ id: 9, name: "y" }, { db: tx });

            expect(writes().some(log => log.includes("LBL"))).toBe(false);
        });
    });

    it("should not keep a label after parallel writes in the same transaction", async () => {
        await repo().runInTransaction(async tx => {
            tx.setLoggerContext({ label: "USER" });

            await Promise.all([
                repo().update({ id: 1 }, { name: "a" }, { db: tx, ...label("ONE") }),
                repo().update({ id: 2 }, { name: "b" }, { db: tx, ...label("TWO") }),
            ]);

            expect(tx.getLoggerContext()).toEqual({ label: "USER" });
        });
    });

    it("should not keep a label when the global EntityManager and the transaction are used in parallel", async () => {
        const global = repo(orm.em as any);

        await orm.em.transactional(async tx => {
            tx.setLoggerContext({ label: "USER" });

            await Promise.all([
                global.update({ id: 1 }, { name: "a" }, { db: orm.em as any, ...label("ONE") }),
                // Longer than the first one, so it ends last.
                global.saveMany(
                    [
                        { id: 2, name: "b" },
                        { id: 3, name: "c" },
                        { id: 4, name: "d" },
                    ],
                    { db: tx, ...label("TWO") },
                ),
            ]);

            expect(tx.getLoggerContext()).toEqual({ label: "USER" });
        });
    });

    it("should not keep the label after a write that fails", async () => {
        await repo().runInTransaction(async tx => {
            await repo()
                .update({ id: 99 }, { name: "a" }, { db: tx, ...label("LBL") })
                .catch(() => undefined);

            expect(tx.getLoggerContext()).toEqual({});
        });
    });
});

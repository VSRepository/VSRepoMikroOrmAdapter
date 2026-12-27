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

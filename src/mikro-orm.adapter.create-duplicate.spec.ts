import { EntitySchema, MikroORM } from "@mikro-orm/sqlite";
import { AdapterErrorCode, VSRepoAdapterError } from "vsrepo";
import { VSRepoMikroOrmAdapter } from "./mikro-orm.adapter.js";

class Passkey {
    id!: string;
    name!: string;
}

class Account {
    id!: string;
    email!: string;
    name!: string;
}

const PasskeySchema = new EntitySchema<Passkey>({
    class: Passkey,
    properties: {
        id: { type: "string", primary: true },
        name: { type: "string" },
    },
});

const AccountSchema = new EntitySchema<Account>({
    class: Account,
    properties: {
        id: { type: "string", primary: true },
        email: { type: "string", unique: true },
        name: { type: "string" },
    },
});

let orm: MikroORM;

const repoOn = (em = orm.em.fork()) => new VSRepoMikroOrmAdapter<Passkey>(em, { entity: Passkey });
const rowsInDb = () => orm.em.fork().find(Passkey, {}, { orderBy: { id: "asc" } });

async function codeOf(promise: Promise<unknown>): Promise<AdapterErrorCode | undefined> {
    try {
        await promise;
    } catch (error) {
        return error instanceof VSRepoAdapterError ? error.code : undefined;
    }

    return undefined;
}

beforeAll(async () => {
    orm = await MikroORM.init({
        dbName: ":memory:",
        entities: [PasskeySchema, AccountSchema],
        allowGlobalContext: true,
    });
});

afterAll(async () => {
    await orm.close();
});

beforeEach(async () => {
    await orm.schema.refresh();
});

describe("create with a primary key that is already managed by the EntityManager", () => {
    it("should reject a duplicate created twice in the same EntityManager", async () => {
        const repo = repoOn();

        await repo.create({ id: "a", name: "first" });

        expect(await codeOf(repo.create({ id: "a", name: "second" }))).toBe(
            AdapterErrorCode.UNIQUE_CONSTRAINT_VIOLATION,
        );
        expect(await rowsInDb()).toEqual([expect.objectContaining({ id: "a", name: "first" })]);
    });

    it("should reject it the same way when select is given (the already-existing behavior)", async () => {
        const repo = repoOn();

        await repo.create({ id: "a", name: "first" });

        expect(await codeOf(repo.create({ id: "a", name: "second" }, { select: { id: true, name: true } }))).toBe(
            AdapterErrorCode.UNIQUE_CONSTRAINT_VIOLATION,
        );
    });

    it("should reject a record that was loaded by a find before the create", async () => {
        await repoOn().create({ id: "a", name: "first" });

        const em = orm.em.fork();
        await em.findOneOrFail(Passkey, "a");

        expect(await codeOf(repoOn(em).create({ id: "a", name: "second" }))).toBe(
            AdapterErrorCode.UNIQUE_CONSTRAINT_VIOLATION,
        );
    });

    it("should reject a duplicate inside the same transaction", async () => {
        const repo = repoOn();

        const code = await codeOf(
            repo.runInTransaction(async tx => {
                await repo.create({ id: "a", name: "first" }, { db: tx });
                await repo.create({ id: "a", name: "second" }, { db: tx });
            }),
        );

        expect(code).toBe(AdapterErrorCode.UNIQUE_CONSTRAINT_VIOLATION);
        expect(await rowsInDb()).toEqual([]);
    });

    it("should still reject a duplicate created from a new EntityManager (database error)", async () => {
        await repoOn().create({ id: "a", name: "first" });

        expect(await codeOf(repoOn().create({ id: "a", name: "second" }))).toBe(
            AdapterErrorCode.UNIQUE_CONSTRAINT_VIOLATION,
        );
    });

    it("should create different records in the same EntityManager", async () => {
        const repo = repoOn();

        await repo.create({ id: "a", name: "first" });
        await repo.create({ id: "b", name: "second" });

        expect((await rowsInDb()).map(row => row.id)).toEqual(["a", "b"]);
    });
});

describe("upsert whose create branch has a primary key that is already managed", () => {
    const accountRepo = (em = orm.em.fork()) => new VSRepoMikroOrmAdapter<Account>(em, { entity: Account });

    async function seedAndLoad() {
        const seed = orm.em.fork();

        seed.create(Account, { id: "u1", email: "old@x", name: "Old" });
        await seed.flush();

        const em = orm.em.fork();

        await em.findOneOrFail(Account, "u1");

        return em;
    }

    it("should reject it when the where matches nothing but the create id is already loaded", async () => {
        const em = await seedAndLoad();

        const code = await codeOf(
            accountRepo(em).upsert({ email: "new@x" }, { id: "u1", email: "new@x", name: "New" }, { name: "Updated" }),
        );

        expect(code).toBe(AdapterErrorCode.UNIQUE_CONSTRAINT_VIOLATION);
        expect(await orm.em.fork().find(Account, {})).toEqual([expect.objectContaining({ email: "old@x" })]);
    });

    it("should still update when the where matches the loaded record", async () => {
        const em = await seedAndLoad();

        const result = await accountRepo(em).upsert(
            { id: "u1" },
            { id: "u1", email: "old@x", name: "New" },
            { name: "Updated" },
        );

        expect(result.name).toBe("Updated");
        expect(await orm.em.fork().find(Account, {})).toEqual([expect.objectContaining({ name: "Updated" })]);
    });

    it("should still create and then update on repeated upserts by id", async () => {
        const repo = accountRepo();
        const args = [{ id: "u9" }, { id: "u9", email: "c@c", name: "C" }, { name: "C2" }] as const;

        await repo.upsert(...args);
        await repo.upsert(...args);

        expect(await orm.em.fork().find(Account, {})).toEqual([expect.objectContaining({ id: "u9", name: "C2" })]);
    });
});

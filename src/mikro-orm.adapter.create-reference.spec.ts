import { EntitySchema, MikroORM } from "@mikro-orm/sqlite";
import { AdapterErrorCode, VSRepoAdapterError } from "vsrepo";
import { VSRepoMikroOrmAdapter } from "./mikro-orm.adapter.js";

class Writer {
    id!: string;
    name!: string;
    createdBy!: string;
    version!: number;
    hookRan = false;
}

class Novel {
    id!: string;
    title!: string;
    writer!: Writer;
}

const WriterSchema = new EntitySchema<Writer>({
    class: Writer,
    properties: {
        id: { type: "string", primary: true },
        name: { type: "string" },
        createdBy: { type: "string", onCreate: () => "system" },
        version: { type: "number", version: true },
        hookRan: { type: "boolean", persist: false },
    },
    hooks: {
        beforeCreate: [
            ({ entity }: { entity: Writer }) => {
                entity.hookRan = true;
            },
        ],
    },
});

const NovelSchema = new EntitySchema<Novel>({
    class: Novel,
    properties: {
        id: { type: "string", primary: true },
        title: { type: "string" },
        writer: { kind: "m:1", entity: () => Writer },
    },
});

let orm: MikroORM;

const writerRepo = (em = orm.em.fork()) => new VSRepoMikroOrmAdapter<Writer>(em, { entity: Writer });
const writersInDb = () => orm.em.fork().find(Writer, {}, { orderBy: { id: "asc" } });

async function codeOf(promise: Promise<unknown>): Promise<AdapterErrorCode | undefined> {
    try {
        await promise;
    } catch (error) {
        return error instanceof VSRepoAdapterError ? error.code : undefined;
    }

    return undefined;
}

beforeAll(async () => {
    orm = await MikroORM.init({ dbName: ":memory:", entities: [WriterSchema, NovelSchema], allowGlobalContext: true });
});

afterAll(async () => {
    await orm.close();
});

beforeEach(async () => {
    await orm.schema.refresh();
});

describe("creating a record whose primary key only exists as an uninitialized reference", () => {
    it("should insert it in create, keeping the same instance", async () => {
        const em = orm.em.fork();
        const reference = em.getReference(Writer, "w1");

        const created = await writerRepo(em).create({ id: "w1", name: "Ana" });

        expect(created).toBe(reference);
        expect(await writersInDb()).toEqual([expect.objectContaining({ id: "w1", name: "Ana" })]);
    });

    it("should run the create hooks and defaults and set the version", async () => {
        const em = orm.em.fork();

        em.getReference(Writer, "w1");

        const created = await writerRepo(em).create({ id: "w1", name: "Ana" });

        expect(created.hookRan).toBe(true);
        expect(await writersInDb()).toEqual([expect.objectContaining({ createdBy: "system", version: 1 })]);
    });

    it("should keep working as a managed entity afterwards", async () => {
        const em = orm.em.fork();

        em.getReference(Writer, "w1");

        const created = await writerRepo(em).create({ id: "w1", name: "Ana" });

        created.name = "Ana 2";
        await em.flush();

        expect(await writersInDb()).toEqual([expect.objectContaining({ name: "Ana 2", version: 2 })]);
    });

    it("should keep the records that point to the reference valid", async () => {
        const em = orm.em.fork();
        const reference = em.getReference(Writer, "w1");
        const novel = em.create(Novel, { id: "n1", title: "Book", writer: reference });

        await writerRepo(em).create({ id: "w1", name: "Ana" });
        await em.flush();

        expect(novel.writer.name).toBe("Ana");
        expect(await orm.em.fork().find(Novel, {})).toEqual([
            expect.objectContaining({ id: "n1", writer: expect.objectContaining({ id: "w1" }) }),
        ]);
    });

    it("should insert it when select is given", async () => {
        const em = orm.em.fork();

        em.getReference(Writer, "w1");

        const created = await writerRepo(em).create({ id: "w1", name: "Ana" }, { select: { id: true, name: true } });

        expect(created.name).toBe("Ana");
        expect(await writersInDb()).toEqual([expect.objectContaining({ id: "w1", name: "Ana" })]);
    });

    it("should insert it in upsert when the where finds nothing", async () => {
        const em = orm.em.fork();

        em.getReference(Writer, "w1");

        await writerRepo(em).upsert({ id: "w1" }, { id: "w1", name: "Ana" }, { name: "Updated" });

        expect(await writersInDb()).toEqual([expect.objectContaining({ id: "w1", name: "Ana" })]);
    });

    it("should insert it in save and saveMany", async () => {
        const em = orm.em.fork();

        em.getReference(Writer, "w1");
        em.getReference(Writer, "w2");

        await writerRepo(em).save({ id: "w1", name: "Ana" });
        await writerRepo(em).saveMany([{ id: "w2", name: "Bob" }]);

        expect((await writersInDb()).map(row => row.name)).toEqual(["Ana", "Bob"]);
    });

    it("should reject it with UNIQUE_CONSTRAINT_VIOLATION when the row already exists", async () => {
        const seed = orm.em.fork();

        seed.create(Writer, { id: "w1", name: "Old" } as Writer);
        await seed.flush();

        const em = orm.em.fork();

        em.getReference(Writer, "w1");

        expect(await codeOf(writerRepo(em).create({ id: "w1", name: "Ana" }))).toBe(
            AdapterErrorCode.UNIQUE_CONSTRAINT_VIOLATION,
        );
        expect(await writersInDb()).toEqual([expect.objectContaining({ name: "Old" })]);
    });
});

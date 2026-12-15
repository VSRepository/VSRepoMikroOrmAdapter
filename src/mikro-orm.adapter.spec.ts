import { Collection, EntityManager, EntitySchema, LockMode, MikroORM } from "@mikro-orm/sqlite";
import { AdapterErrorCode, VSRepoAdapterError } from "vsrepo";
import { VSRepoMikroOrmAdapter } from "./mikro-orm.adapter.js";

class Author {
    id!: number;
    name!: string;
    books = new Collection<Book>(this);
}

class Book {
    id!: number;
    title!: string;
    pages!: number;
    author?: Author | null;
}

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
        author: { kind: "m:1", entity: () => Author, nullable: true },
    },
});

let orm: MikroORM;

const bookRepo = () => new VSRepoMikroOrmAdapter<Book>(orm.em.fork(), { entity: Book });
const authorRepo = () => new VSRepoMikroOrmAdapter<Author>(orm.em.fork(), { entity: Author });
const bookRepoWithLock = (manyReturningLockMode: LockMode.NONE | LockMode.PESSIMISTIC_WRITE_OR_FAIL) =>
    new VSRepoMikroOrmAdapter<Book>(orm.em.fork(), { entity: Book, manyReturningLockMode });

const titles = (books: Book[]) => books.map(b => b.title);
const names = (authors: Author[]) => authors.map(a => a.name);

beforeAll(async () => {
    orm = await MikroORM.init({
        dbName: ":memory:",
        entities: [AuthorSchema, BookSchema],
        allowGlobalContext: true,
    });
});

afterAll(async () => {
    await orm.close();
});

beforeEach(async () => {
    await orm.schema.refresh();

    const em = orm.em.fork();

    em.create(Author, {
        name: "Ana",
        books: [
            { title: "Alpha", pages: 100 },
            { title: "beta", pages: 300 },
        ],
    });
    em.create(Author, { name: "Bob", books: [{ title: "Gamma", pages: 50 }] });
    em.create(Author, { name: "Cy" });
    em.create(Book, { title: "Orphan", pages: 10 });
    em.create(Book, { title: "Sale 100% off", pages: 20 });
    em.create(Book, { title: "Sale 1000 off", pages: 30 });

    await em.flush();
});

describe("findMany", () => {
    it("should find everything without where", async () => {
        expect(await bookRepo().findMany(undefined, { order: { id: "ASC" } })).toHaveLength(6);
    });

    it("should order by the given fields", async () => {
        const result = await bookRepo().findMany(undefined, { order: { pages: "DESC" } });

        expect(titles(result).slice(0, 2)).toEqual(["beta", "Alpha"]);
    });

    it("should order by multiple fields", async () => {
        const result = await bookRepo().findMany({ pages: { lte: 50 } }, { order: [{ pages: "asc" }, { id: "desc" }] });

        expect(titles(result)).toEqual(["Orphan", "Sale 100% off", "Sale 1000 off", "Gamma"]);
    });

    it("should order by a to-one relation field", async () => {
        const result = await bookRepo().findMany({ author: { _with: {} } }, { order: { author: { name: "DESC" } } });

        expect(result[0]!.title).toBe("Gamma");
    });

    it("should apply limit and offset", async () => {
        const result = await bookRepo().findMany(undefined, {
            order: { pages: "asc" },
            pagination: { limit: 2, offset: 1 },
        });

        expect(titles(result)).toEqual(["Sale 100% off", "Sale 1000 off"]);
    });

    it("should apply an offset without limit", async () => {
        const result = await bookRepo().findMany(undefined, { order: { pages: "asc" }, pagination: { offset: 4 } });

        expect(titles(result)).toEqual(["Alpha", "beta"]);
    });

    it("should return nothing with limit 0", async () => {
        expect(await bookRepo().findMany(undefined, { pagination: { limit: 0 } })).toEqual([]);
    });
});

describe("findOne / findOneOrThrow / exists / count", () => {
    it("should accept an undefined where", async () => {
        const result = await bookRepo().findOne(undefined, { order: { pages: "DESC" } });

        expect(result?.title).toBe("beta");
    });

    it("should respect order and offset", async () => {
        const result = await bookRepo().findOne(undefined, { order: { pages: "DESC" }, pagination: { offset: 1 } });

        expect(result?.title).toBe("Alpha");
    });

    it("should return null when nothing matches", async () => {
        expect(await bookRepo().findOne({ title: "nope" })).toBeNull();
    });

    it("should throw NOT_FOUND on findOneOrThrow", async () => {
        const error = await bookRepo()
            .findOneOrThrow({ title: "nope" })
            .catch(e => e);

        expect(error).toBeInstanceOf(VSRepoAdapterError);
        expect(error.code).toBe(AdapterErrorCode.NOT_FOUND);
    });

    it("should find on findOneOrThrow", async () => {
        expect((await bookRepo().findOneOrThrow({ title: "Gamma" })).pages).toBe(50);
    });

    it("should check existence with and without where", async () => {
        expect(await bookRepo().exists()).toBe(true);
        expect(await bookRepo().exists({ title: "Gamma" })).toBe(true);
        expect(await bookRepo().exists({ title: "nope" })).toBe(false);
    });

    it("should count with and without where", async () => {
        expect(await bookRepo().count()).toBe(6);
        expect(await bookRepo().count({ pages: { gt: 50 } })).toBe(2);
    });
});

describe("where operators", () => {
    const find = async (where: any) => titles(await bookRepo().findMany(where, { order: { title: "asc" } }));

    it("should filter with comparison operators", async () => {
        expect(await find({ pages: { gt: 100 } })).toEqual(["beta"]);
        expect(await find({ pages: { gte: 100, lt: 300 } })).toEqual(["Alpha"]);
        expect(await find({ pages: { between: [30, 100] } })).toEqual(["Alpha", "Gamma", "Sale 1000 off"]);
        expect(await find({ pages: { equals: 50 } })).toEqual(["Gamma"]);
    });

    it("should filter with in, notIn and not", async () => {
        expect(await find({ pages: { in: [50, 100] } })).toEqual(["Alpha", "Gamma"]);
        expect(await find({ pages: { in: [] } })).toEqual([]);
        expect(await find({ pages: { notIn: [10, 20, 30, 50, 300] } })).toEqual(["Alpha"]);
        expect(await find({ pages: { not: 100 } })).toHaveLength(5);
        expect(await find({ pages: { not: { in: [10, 20, 30, 50] } } })).toEqual(["Alpha", "beta"]);
    });

    it("should filter with the string operators", async () => {
        expect(await find({ title: { contains: "lph" } })).toEqual(["Alpha"]);
        expect(await find({ title: { startsWith: "Sale" } })).toEqual(["Sale 100% off", "Sale 1000 off"]);
        expect(await find({ title: { endsWith: "off" } })).toEqual(["Sale 100% off", "Sale 1000 off"]);
        expect(await find({ title: { like: "G%a" } })).toEqual(["Gamma"]);
    });

    it("should treat the wildcards as wildcards by default", async () => {
        expect(await find({ title: { contains: "100%" } })).toEqual(["Sale 100% off", "Sale 1000 off"]);
    });

    it("should filter without case using lower()", async () => {
        expect(await find({ title: { contains: "ALPHA", ignoreCase: true } })).toEqual(["Alpha"]);
        expect(await find({ title: { startsWith: "BE", ignoreCase: true } })).toEqual(["beta"]);
        expect(await find({ title: { endsWith: "MA", ignoreCase: true } })).toEqual(["Gamma"]);
        expect(await find({ title: { like: "G%A", ignoreCase: true } })).toEqual(["Gamma"]);
    });

    it("should combine several operators on the same field", async () => {
        expect(await find({ title: { contains: "a", startsWith: "G" } })).toEqual(["Gamma"]);
        expect(await find({ title: { contains: "A", startsWith: "g", ignoreCase: true } })).toEqual(["Gamma"]);
        expect(await find({ pages: { between: [10, 100], gte: 50 } })).toEqual(["Alpha", "Gamma"]);
    });

    it("should filter with AND, OR and NOT", async () => {
        expect(await find({ OR: [{ pages: { lt: 20 } }, { title: "beta" }] })).toEqual(["Orphan", "beta"]);
        expect(await find({ AND: [{ pages: { gt: 20 } }, { pages: { lt: 100 } }] })).toEqual([
            "Gamma",
            "Sale 1000 off",
        ]);
        expect(await find({ NOT: { pages: { gte: 20 } } })).toEqual(["Orphan"]);
        expect(await find({ NOT: [{ pages: { gte: 20 } }, { title: "Orphan" }] })).toEqual([]);
        expect(await find({ NOT: [] })).toHaveLength(6);
        expect(await find({ OR: [], pages: 50 })).toEqual([]);
    });

    it("should filter by a to-one relation", async () => {
        expect(await find({ author: { _with: { name: "Bob" } } })).toEqual(["Gamma"]);
        expect(await find({ author: { _with: { name: { contains: "BO", ignoreCase: true } } } })).toEqual(["Gamma"]);
        expect(await find({ author: { _without: { name: "Bob" } } })).toEqual([
            "Alpha",
            "Orphan",
            "Sale 100% off",
            "Sale 1000 off",
            "beta",
        ]);
        expect(await find({ author: null })).toEqual(["Orphan", "Sale 100% off", "Sale 1000 off"]);
    });

    it("should filter by a to-many relation", async () => {
        const find = async (where: any) => names(await authorRepo().findMany(where, { order: { id: "asc" } }));

        expect(await find({ books: { _some: { pages: { gt: 200 } } } })).toEqual(["Ana"]);
        expect(await find({ books: { _some: { title: { contains: "ALPHA", ignoreCase: true } } } })).toEqual(["Ana"]);
        expect(await find({ books: { _none: { pages: { gt: 200 } } } })).toEqual(["Bob", "Cy"]);
        expect(await find({ books: { _every: { pages: { gt: 60 } } } })).toEqual(["Ana", "Cy"]);
    });

    it("should treat empty relation filters as existence checks", async () => {
        const findAuthors = async (where: any) => names(await authorRepo().findMany(where, { order: { id: "asc" } }));

        expect(await find({ author: { _with: {} } })).toEqual(["Alpha", "Gamma", "beta"]);
        expect(await find({ author: { _without: {} } })).toEqual(["Orphan", "Sale 100% off", "Sale 1000 off"]);
        expect(await findAuthors({ books: { _some: {} } })).toEqual(["Ana", "Bob"]);
        expect(await findAuthors({ books: { _none: {} } })).toEqual(["Cy"]);
        expect(await findAuthors({ books: { _every: {} } })).toEqual(["Ana", "Bob", "Cy"]);
    });
});

describe("methods that receive a where", () => {
    it("should update one record found by the where", async () => {
        const result = await bookRepo().update({ title: { startsWith: "Gam" } }, { pages: 51 });

        expect(result.pages).toBe(51);
    });

    it("should delete one record found by the where", async () => {
        await bookRepo().delete({ pages: { gt: 200 } });

        expect(await bookRepo().count()).toBe(5);
    });

    it("should increment one record found by the where", async () => {
        expect((await bookRepo().incrementOne("pages", 5, { title: "Gamma" })).pages).toBe(55);
    });

    it("should upsert using the where", async () => {
        const repo = bookRepo();

        expect((await repo.upsert({ title: "Gamma" }, { title: "Gamma", pages: 1 }, { pages: 60 })).pages).toBe(60);
        expect((await bookRepo().upsert({ title: "New" }, { title: "New", pages: 1 }, { pages: 2 })).pages).toBe(1);
    });

    it("should updateMany, deleteMany and the increments with the where", async () => {
        expect(await bookRepo().updateMany({ pages: { lt: 25 } }, { pages: 1 })).toEqual(2);
        expect(await bookRepo().incrementMany("pages", 1, { pages: 1 })).toEqual(2);
        expect(await bookRepo().deleteMany({ pages: 2 })).toEqual(2);
        expect(await bookRepo().count()).toBe(4);
    });

    it("should updateManyReturning the matching records", async () => {
        const result = await bookRepo().updateManyReturning({ title: { startsWith: "Sale" } }, { pages: 1 });

        expect(titles(result).sort()).toEqual(["Sale 100% off", "Sale 1000 off"]);
        expect(result.every(b => b.pages === 1)).toBe(true);
        expect(await bookRepo().updateManyReturning({ title: "nope" }, { pages: 1 })).toEqual([]);
    });

    it("should increment, decrement, multiply and divide many records returning them", async () => {
        const sale = { title: { startsWith: "Sale" } };
        const pagesOf = (books: Book[]) => books.map(b => b.pages).sort((a, b) => a - b);

        const incremented = await bookRepo().incrementManyReturning("pages", 10, sale);

        expect(titles(incremented).sort()).toEqual(["Sale 100% off", "Sale 1000 off"]);
        expect(pagesOf(incremented)).toEqual([30, 40]);
        expect(pagesOf(await bookRepo().decrementManyReturning("pages", 10, sale))).toEqual([20, 30]);
        expect(pagesOf(await bookRepo().multiplyManyReturning("pages", 2, sale))).toEqual([40, 60]);
        expect(pagesOf(await bookRepo().divideManyReturning("pages", 2, sale))).toEqual([20, 30]);
        // Os registros devolvidos são os gravados, não uma cópia calculada no cliente.
        expect(pagesOf(await bookRepo().findMany(sale))).toEqual([20, 30]);
    });

    it("should return [] from the numeric *ManyReturning when nothing matches", async () => {
        const nope = { title: "nope" };

        expect(await bookRepo().incrementManyReturning("pages", 1, nope)).toEqual([]);
        expect(await bookRepo().decrementManyReturning("pages", 1, nope)).toEqual([]);
        expect(await bookRepo().multiplyManyReturning("pages", 2, nope)).toEqual([]);
        expect(await bookRepo().divideManyReturning("pages", 2, nope)).toEqual([]);
    });

    it("should deleteManyReturning the matching records", async () => {
        const result = await bookRepo().deleteManyReturning({ pages: { lte: 20 } });

        expect(titles(result).sort()).toEqual(["Orphan", "Sale 100% off"]);
        expect(await bookRepo().count()).toBe(4);
    });

    it("should deleteMany and updateMany with a where on a relation", async () => {
        expect(await bookRepo().updateMany({ author: { _with: { name: "Bob" } } }, { pages: 1 })).toEqual(1);
        expect(await bookRepo().deleteMany({ author: { _with: { name: "Bob" } } })).toEqual(1);
    });

    it("should aggregate with and without where", async () => {
        expect(await bookRepo().sum("pages")).toBe(510);
        expect(await bookRepo().sum("pages", { pages: { gt: 50 } })).toBe(400);
        expect(await bookRepo().sum("pages", { author: { _with: { name: "Ana" } } })).toBe(400);
        expect(await bookRepo().max("pages", { title: { startsWith: "Sale" } })).toBe(30);
        expect(await bookRepo().min("pages", { title: "nope" })).toBeNull();
    });
});

describe("options.db in the write methods", () => {
    it("should run save on the given EntityManager instead of the adapter's", async () => {
        const main = orm.em.fork();
        const other = orm.em.fork();
        const adapter = new VSRepoMikroOrmAdapter<Book>(main, { entity: Book });

        const created = await adapter.save({ title: "New", pages: 1 }, { db: other });

        expect(other.getUnitOfWork().getById(Book, [created.id])).toBe(created);
        expect(main.getUnitOfWork().getById(Book, [created.id])).toBeUndefined();

        const existing = await other.findOneOrFail(Book, { title: "Gamma" });
        const updated = await adapter.save({ id: existing.id, pages: 51 }, { db: other });

        expect(updated).toBe(existing);
        expect(updated.pages).toBe(51);
    });

    it("should roll back save, saveMany and create together with the given transaction", async () => {
        const adapter = bookRepo();

        await expect(
            orm.em.fork().transactional(async tx => {
                await adapter.save({ title: "Rolled save", pages: 1 }, { db: tx });
                await adapter.saveMany([{ title: "Rolled saveMany", pages: 1 }], { db: tx });
                await adapter.create({ title: "Rolled create", pages: 1 }, { db: tx });

                throw new Error("rollback");
            }),
        ).rejects.toThrow("rollback");

        expect(await bookRepo().count({ title: { startsWith: "Rolled" } })).toBe(0);
    });
});

describe("lock mode of updateManyReturning, deleteManyReturning and the numeric *ManyReturning", () => {
    const lockedFinds = (spy: { mock: { calls: any[][] } }) =>
        spy.mock.calls.filter(call => call[2]?.lockMode !== undefined);

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("should lock the selected rows with PESSIMISTIC_WRITE by default", async () => {
        const spy = vi.spyOn(EntityManager.prototype, "find");

        await bookRepo().updateManyReturning({ title: { startsWith: "Sale" } }, { pages: 1 });
        await bookRepo().deleteManyReturning({ title: "Orphan" });
        await bookRepo().incrementManyReturning("pages", 1, { title: "Gamma" });

        const calls = lockedFinds(spy);

        expect(calls).toHaveLength(3);
        expect(calls.map(call => call[2].lockMode)).toEqual([
            LockMode.PESSIMISTIC_WRITE,
            LockMode.PESSIMISTIC_WRITE,
            LockMode.PESSIMISTIC_WRITE,
        ]);
    });

    it("should use the lock mode configured in the constructor", async () => {
        const spy = vi.spyOn(EntityManager.prototype, "find");

        await bookRepoWithLock(LockMode.NONE).updateManyReturning({ title: "Gamma" }, { pages: 1 });
        await bookRepoWithLock(LockMode.PESSIMISTIC_WRITE_OR_FAIL).deleteManyReturning({ title: "Orphan" });
        await bookRepoWithLock(LockMode.NONE).decrementManyReturning("pages", 1, { title: "Gamma" });

        expect(lockedFinds(spy).map(call => call[2].lockMode)).toEqual([
            LockMode.NONE,
            LockMode.PESSIMISTIC_WRITE_OR_FAIL,
            LockMode.NONE,
        ]);
    });

    it("should select only the primary keys on the first query of updateManyReturning", async () => {
        const spy = vi.spyOn(EntityManager.prototype, "find");

        const result = await bookRepo().updateManyReturning({ title: { startsWith: "Sale" } }, { pages: 1 });

        expect(lockedFinds(spy)[0]![2].fields).toEqual(["id"]);
        expect(result.map(book => ({ title: book.title, pages: book.pages }))).toEqual(
            expect.arrayContaining([
                { title: "Sale 100% off", pages: 1 },
                { title: "Sale 1000 off", pages: 1 },
            ]),
        );
    });

    it("should select only the primary keys on the first query of the numeric *ManyReturning", async () => {
        const spy = vi.spyOn(EntityManager.prototype, "find");

        const result = await bookRepo().multiplyManyReturning("pages", 2, { title: { startsWith: "Sale" } });

        expect(lockedFinds(spy)[0]![2].fields).toEqual(["id"]);
        expect(result.map(book => ({ title: book.title, pages: book.pages }))).toEqual(
            expect.arrayContaining([
                { title: "Sale 100% off", pages: 40 },
                { title: "Sale 1000 off", pages: 60 },
            ]),
        );
    });

    it("should select the whole records on the first query of deleteManyReturning", async () => {
        const spy = vi.spyOn(EntityManager.prototype, "find");

        const result = await bookRepo().deleteManyReturning({ title: "Gamma" });

        expect(lockedFinds(spy)[0]![2].fields).toBeUndefined();
        expect(result).toHaveLength(1);
        expect(result[0]!.pages).toBe(50);
    });

    it("should work with every lock mode", async () => {
        expect(await bookRepoWithLock(LockMode.NONE).updateManyReturning({ title: "nope" }, { pages: 1 })).toEqual([]);
        expect(
            await bookRepoWithLock(LockMode.PESSIMISTIC_WRITE_OR_FAIL).updateManyReturning(
                { title: "Gamma" },
                { pages: 2 },
            ),
        ).toHaveLength(1);
        expect(
            await bookRepoWithLock(LockMode.PESSIMISTIC_WRITE_OR_FAIL).divideManyReturning("pages", 2, {
                title: "Gamma",
            }),
        ).toHaveLength(1);
    });
});

describe("provider e getPlaceholder", () => {
    it("detecta o provider sem precisar de config (SQLite) e rejeita plataformas desconhecidas", () => {
        expect(() => new VSRepoMikroOrmAdapter<Book>(orm.em.fork(), { entity: Book })).not.toThrow();

        const em = orm.em.fork();
        const platform = em.getPlatform();
        const unknown = new Proxy(em, {
            get: (target, prop) =>
                prop === "getPlatform"
                    ? () => Object.create(Object.getPrototypeOf(Object.getPrototypeOf(platform)))
                    : (target as any)[prop],
        });

        expect(() => new VSRepoMikroOrmAdapter<Book>(unknown as any, { entity: Book })).toThrowError(
            expect.objectContaining({ code: AdapterErrorCode.NOT_SUPPORTED }),
        );
        expect(
            () => new VSRepoMikroOrmAdapter<Book>(unknown as any, { entity: Book, provider: "sqlite" }),
        ).not.toThrow();
    });

    it("getPlaceholder devolve sempre `?`, independente do índice", () => {
        const repo = bookRepo();

        expect([0, 1, 5, 20].map(i => repo.getPlaceholder(i))).toEqual(["?", "?", "?", "?"]);
    });

    it("os placeholders funcionam numa query com args", async () => {
        const repo = bookRepo();

        const rows = await repo.query<{ title: string }[]>(
            `select title from book where pages > ${repo.getPlaceholder(0)} and title like ${repo.getPlaceholder(1)} order by title`,
            { args: [150, "%a"] },
        );

        expect(rows.map(r => r.title)).toEqual(["beta"]);
    });
});

describe("assigning collections to an existing record", () => {
    const idOf = async (name: string) => (await authorRepo().findMany({ name }))[0]!.id;
    const bookIdOf = async (title: string) => (await bookRepo().findMany({ title }))[0]!.id;

    it("should keep changing a to-one relation received as a primary key without touching the related record", async () => {
        const cy = await idOf("Cy");

        await bookRepo().update({ title: "Gamma" }, { author: cy } as any);

        expect((await bookRepo().findMany({ title: "Gamma" }, { relations: { author: true } }))[0]!.author?.name).toBe(
            "Cy",
        );
        expect(await authorRepo().count({ name: "Bob" })).toBe(1);
    });

    it.each([
        ["without relations", undefined],
        ["with relations", { relations: { books: true } }],
    ] as const)("should replace a collection received as objects of existing records, %s", async (_label, options) => {
        const alpha = await bookIdOf("Alpha");

        const ana = await authorRepo().update(
            { name: "Ana" },
            { books: [{ id: alpha, title: "Alpha 2", pages: 100 }] } as any,
            options,
        );

        expect(ana.name).toBe("Ana");
        expect(titles(await bookRepo().findMany({ title: { startsWith: "Alpha" } }))).toEqual(["Alpha 2"]);
        // "beta" saiu da coleção, então perdeu o autor
        expect((await bookRepo().findMany({ title: "beta" }, { relations: { author: true } }))[0]!.author).toBeNull();
    });

    it.each([
        ["without relations", undefined],
        ["with relations", { relations: { books: true } }],
    ] as const)("should clear a collection received as an empty array, %s", async (_label, options) => {
        await authorRepo().update({ name: "Ana" }, { books: [] } as any, options);

        const ana = (await authorRepo().findMany({ name: "Ana" }, { relations: { books: true } }))[0]!;

        expect(ana.books.getItems()).toEqual([]);
    });
});

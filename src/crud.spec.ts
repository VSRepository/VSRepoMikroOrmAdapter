import {
    Collection,
    EntityManager,
    EntitySchema,
    LockMode,
    MikroORM,
    raw,
    ScalarReference,
    Type,
} from "@mikro-orm/sqlite";
import { AdapterErrorCode, VSRepoAdapterError } from "vsrepo";
import { VSRepoMikroOrmAdapter } from "./mikro-orm.adapter.js";

describe("base", () => {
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
            const result = await bookRepo().findMany(
                { pages: { lte: 50 } },
                { order: [{ pages: "asc" }, { id: "desc" }] },
            );

            expect(titles(result)).toEqual(["Orphan", "Sale 100% off", "Sale 1000 off", "Gamma"]);
        });

        it("should order by a to-one relation field", async () => {
            const result = await bookRepo().findMany(
                { author: { _with: {} } },
                { order: { author: { name: "DESC" } } },
            );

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
            expect(await find({ author: { _with: { name: { contains: "BO", ignoreCase: true } } } })).toEqual([
                "Gamma",
            ]);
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
            expect(await find({ books: { _some: { title: { contains: "ALPHA", ignoreCase: true } } } })).toEqual([
                "Ana",
            ]);
            expect(await find({ books: { _none: { pages: { gt: 200 } } } })).toEqual(["Bob", "Cy"]);
            expect(await find({ books: { _every: { pages: { gt: 60 } } } })).toEqual(["Ana", "Cy"]);
        });

        it("should treat empty relation filters as existence checks", async () => {
            const findAuthors = async (where: any) =>
                names(await authorRepo().findMany(where, { order: { id: "asc" } }));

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
            expect(await bookRepoWithLock(LockMode.NONE).updateManyReturning({ title: "nope" }, { pages: 1 })).toEqual(
                [],
            );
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

            expect(
                (await bookRepo().findMany({ title: "Gamma" }, { relations: { author: true } }))[0]!.author?.name,
            ).toBe("Cy");
            expect(await authorRepo().count({ name: "Bob" })).toBe(1);
        });

        it.each([
            ["without relations", undefined],
            ["with relations", { relations: { books: true } }],
        ] as const)(
            "should replace a collection received as objects of existing records, %s",
            async (_label, options) => {
                const alpha = await bookIdOf("Alpha");

                const ana = await authorRepo().update(
                    { name: "Ana" },
                    { books: [{ id: alpha, title: "Alpha 2", pages: 100 }] } as any,
                    options,
                );

                expect(ana.name).toBe("Ana");
                expect(titles(await bookRepo().findMany({ title: { startsWith: "Alpha" } }))).toEqual(["Alpha 2"]);
                // "beta" saiu da coleção, então perdeu o autor
                expect(
                    (await bookRepo().findMany({ title: "beta" }, { relations: { author: true } }))[0]!.author,
                ).toBeNull();
            },
        );

        it.each([
            ["without relations", undefined],
            ["with relations", { relations: { books: true } }],
        ] as const)("should clear a collection received as an empty array, %s", async (_label, options) => {
            await authorRepo().update({ name: "Ana" }, { books: [] } as any, options);

            const ana = (await authorRepo().findMany({ name: "Ana" }, { relations: { books: true } }))[0]!;

            expect(ana.books.getItems()).toEqual([]);
        });
    });
});

describe("create com chave primária já gerenciada", () => {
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
                accountRepo(em).upsert(
                    { email: "new@x" },
                    { id: "u1", email: "new@x", name: "New" },
                    { name: "Updated" },
                ),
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
});

describe("create com chave primária só referenciada", () => {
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
        orm = await MikroORM.init({
            dbName: ":memory:",
            entities: [WriterSchema, NovelSchema],
            allowGlobalContext: true,
        });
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

            const created = await writerRepo(em).create(
                { id: "w1", name: "Ana" },
                { select: { id: true, name: true } },
            );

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
});

describe("chave primária nula ou que é chave estrangeira", () => {
    class User {
        id!: number;
        name!: string;
        profile?: Profile | null;
    }

    /** A PK é a FK `user`, e `name` existe nas duas entidades. */
    class Profile {
        user!: User;
        bio!: string;
        name?: string | null;
    }

    class Note {
        id: string | null = null;
        title!: string;
        deletedAt?: Date | null;
    }

    const entities = [
        new EntitySchema<User>({
            class: User,
            properties: {
                id: { type: "number", primary: true },
                name: { type: "string" },
                profile: { kind: "1:1", entity: () => Profile, mappedBy: "user", nullable: true },
            },
        }),
        new EntitySchema<Profile>({
            class: Profile,
            properties: {
                user: { kind: "1:1", entity: () => User, primary: true, inversedBy: "profile" },
                bio: { type: "string" },
                name: { type: "string", nullable: true },
            },
        }),
        new EntitySchema<Note>({
            class: Note,
            filters: { notDeleted: { name: "notDeleted", cond: { deletedAt: null }, default: true } },
            properties: {
                id: { type: "uuid", primary: true, onCreate: () => crypto.randomUUID() },
                title: { type: "string" },
                deletedAt: { type: "datetime", nullable: true },
            },
        }),
    ];

    let orm: MikroORM;

    const profileRepo = (em = orm.em.fork()) => new VSRepoMikroOrmAdapter<Profile>(em, { entity: Profile });
    const profilesInDb = async () =>
        (await orm.em.fork().find(Profile, {}, { populate: ["user"], orderBy: { user: { id: "asc" } } })).map(
            ({ user, bio }) => [user.id, user.name, bio],
        );

    beforeAll(async () => {
        orm = await MikroORM.init({ dbName: ":memory:", entities });
    });

    afterAll(async () => {
        await orm.close();
    });

    beforeEach(async () => {
        await orm.schema.refresh();

        const em = orm.em.fork();
        const ana = em.create(User, { id: 1, name: "Ana" });
        em.create(User, { id: 2, name: "Bob" });
        em.create(Profile, { user: ana, bio: "bio da Ana", name: "Ana" });
        await em.flush();
    });

    it("should filter by a not on a primary key that is a foreign key, inside a relation", async () => {
        const find = async (not: object) =>
            (
                await new VSRepoMikroOrmAdapter<User>(orm.em.fork(), { entity: User }).findMany({
                    profile: { _with: { user: { not } } },
                } as any)
            ).map(user => user.id);

        expect(await find({ in: [2] })).toEqual([1]);
        expect(await find({ in: [1] })).toEqual([]);
    });

    describe("save", () => {
        it("should create the record with a new nested user, without touching the profile of another one", async () => {
            await profileRepo().save({ user: { name: "Ana" }, bio: "outra Ana" });

            expect(await profilesInDb()).toEqual([
                [1, "Ana", "bio da Ana"],
                [3, "Ana", "outra Ana"],
            ]);
        });

        it.each([
            ["id", () => 1],
            ["object", () => ({ id: 1 })],
            ["entity", (em: EntityManager) => em.getReference(User, 1)],
        ])("should update the existing record when the foreign key is given as %s", async (_, userOf) => {
            const em = orm.em.fork();

            await profileRepo(em).save({ user: userOf(em), bio: "nova" } as any);

            expect(await profilesInDb()).toEqual([[1, "Ana", "nova"]]);
        });

        it("should insert a record that was only referenced when the foreign key is given as object", async () => {
            const em = orm.em.fork();
            em.getReference(Profile, 2 as any);

            await profileRepo(em).save({ user: { id: 2 }, bio: "bio do Bob" });

            expect(await profilesInDb()).toEqual([
                [1, "Ana", "bio da Ana"],
                [2, "Bob", "bio do Bob"],
            ]);
        });

        it.each([
            ["with the global filter", undefined],
            ["without the global filter", { filters: false as const }],
        ])("should create a record for each null primary key %s", async (_, adapterOptions) => {
            const noteRepo = () => new VSRepoMikroOrmAdapter<Note>(orm.em.fork(), { entity: Note });

            await noteRepo().save({ id: null, title: "a" }, { adapterOptions });
            await noteRepo().save({ id: null, title: "b" }, { adapterOptions });

            const notes = await orm.em.fork().find(Note, {}, { orderBy: { title: "asc" } });

            expect(notes.map(note => [note.title, typeof note.id])).toEqual([
                ["a", "string"],
                ["b", "string"],
            ]);
        });
    });

    describe("create", () => {
        const users = [
            ["id", (_em: EntityManager, id: number) => id],
            ["object", (_em: EntityManager, id: number) => ({ id })],
            ["entity", (em: EntityManager, id: number) => em.getReference(User, id)],
        ] as const;

        it.each(users)("should insert a record that was only referenced, with the user as %s", async (_, userOf) => {
            const em = orm.em.fork();
            em.getReference(Profile, 2 as any);

            await profileRepo(em).create({ user: userOf(em, 2), bio: "bio do Bob" } as any);

            expect(await profilesInDb()).toEqual([
                [1, "Ana", "bio da Ana"],
                [2, "Bob", "bio do Bob"],
            ]);
        });

        it.each(users)("should refuse a duplicate of a loaded record, with the user as %s", async (_, userOf) => {
            const em = orm.em.fork();
            await em.find(Profile, {});

            await expect(profileRepo(em).create({ user: userOf(em, 1), bio: "dup" } as any)).rejects.toMatchObject({
                code: AdapterErrorCode.UNIQUE_CONSTRAINT_VIOLATION,
            });
            expect(await profilesInDb()).toEqual([[1, "Ana", "bio da Ana"]]);
        });
    });
});

describe("chave primária composta", () => {
    class User {
        id!: number;
        name!: string;
        teams = new Collection<Team>(this);
    }

    class Team {
        id!: number;
        name!: string;
    }

    /** PK composta por duas FKs. */
    class Membership {
        user!: User;
        team!: Team;
    }

    /** PK de uma propriedade só, mas com duas colunas: é FK para uma entidade de PK composta. */
    class MembershipDetail {
        membership!: Membership;
        note!: string;
    }

    /** PK simples que é FK. */
    class Profile {
        user!: User;
        bio!: string;
    }

    /** O formato recomendado: PK própria e as duas colunas únicas. */
    class Enrollment {
        id!: number;
        user!: User;
        team!: Team;
    }

    const id = { type: "number", primary: true } as const;
    const text = { type: "string" } as const;

    const entities = [
        new EntitySchema<User>({
            class: User,
            properties: { id, name: text, teams: { kind: "m:n", entity: () => Team } },
        }),
        new EntitySchema<Team>({ class: Team, properties: { id, name: text } }),
        new EntitySchema<Membership>({
            class: Membership,
            properties: {
                user: { kind: "m:1", entity: () => User, primary: true },
                team: { kind: "m:1", entity: () => Team, primary: true },
            },
        }),
        new EntitySchema<MembershipDetail>({
            class: MembershipDetail,
            properties: { membership: { kind: "1:1", entity: () => Membership, primary: true }, note: text },
        }),
        new EntitySchema<Profile>({
            class: Profile,
            properties: { user: { kind: "1:1", entity: () => User, primary: true }, bio: text },
        }),
        new EntitySchema<Enrollment>({
            class: Enrollment,
            properties: {
                id,
                user: { kind: "m:1", entity: () => User },
                team: { kind: "m:1", entity: () => Team },
            },
            uniques: [{ properties: ["user", "team"] }],
        }),
    ];

    let orm: MikroORM;

    beforeAll(async () => {
        orm = await MikroORM.init({ dbName: ":memory:", entities });
        await orm.schema.create();
    });

    afterAll(async () => {
        await orm.close();
    });

    it.each([Membership, MembershipDetail])("should throw NOT_SUPPORTED on construction for %o", entity => {
        let error: unknown;

        try {
            new VSRepoMikroOrmAdapter<object>(orm.em.fork(), { entity });
        } catch (thrown) {
            error = thrown;
        }

        expect(error).toBeInstanceOf(VSRepoAdapterError);
        expect((error as VSRepoAdapterError).code).toBe(AdapterErrorCode.NOT_SUPPORTED);
        expect((error as VSRepoAdapterError).message).toContain(`${entity.name} has a composite primary key`);
    });

    it("should accept a single-column primary key that is a foreign key", () => {
        expect(() => new VSRepoMikroOrmAdapter<Profile>(orm.em.fork(), { entity: Profile })).not.toThrow();
    });

    it("should accept an entity with its own primary key and a unique constraint on two columns", () => {
        expect(() => new VSRepoMikroOrmAdapter<Enrollment>(orm.em.fork(), { entity: Enrollment })).not.toThrow();
    });

    it("should keep working with a many-to-many relation whose pivot table has a composite key", async () => {
        const em = orm.em.fork();
        await em.insertMany(Team, [
            { id: 1, name: "a" },
            { id: 2, name: "b" },
        ]);

        const users = new VSRepoMikroOrmAdapter<User>(em, { entity: User });
        await users.create({ id: 1, name: "Ana", teams: [1, 2] } as never);

        const found = await new VSRepoMikroOrmAdapter<User>(orm.em.fork(), { entity: User }).findOne(
            { id: 1 },
            { relations: { teams: true } },
        );

        expect(found?.teams.getItems().map(team => team.id)).toEqual([1, 2]);
    });
});

describe("escritas em massa e filtros de relação", () => {
    class Org {
        id!: number;
        name!: string;
        active!: boolean;
    }

    class Member {
        id!: number;
        name!: string;
        age!: number;
        org!: Org;
        tasks = new Collection<Task>(this);
    }

    class Task {
        id!: number;
        name!: string;
        deleted!: boolean;
        member?: Member | null;
    }

    const id = { type: "number", primary: true } as const;

    const entities = [
        new EntitySchema<Org>({
            class: Org,
            properties: { id, name: { type: "string" }, active: { type: "boolean" } },
        }),
        new EntitySchema<Member>({
            class: Member,
            // Um filtro global que precisa de um join
            filters: { activeOrg: { name: "activeOrg", cond: { org: { active: true } }, default: true } },
            properties: {
                id,
                name: { type: "string" },
                age: { type: "number" },
                org: { kind: "m:1", entity: () => Org },
                tasks: { kind: "1:m", entity: () => Task, mappedBy: "member" },
            },
        }),
        new EntitySchema<Task>({
            class: Task,
            filters: { notDeleted: { name: "notDeleted", cond: { deleted: false }, default: true } },
            properties: {
                id,
                name: { type: "string" },
                deleted: { type: "boolean" },
                member: { kind: "m:1", entity: () => Member, nullable: true },
            },
        }),
    ];

    let orm: MikroORM;

    // O provider `mysql` é forçado em uma conexão SQLite: exercita a subquery dupla, que o SQLite também aceita.
    const members = (provider?: "mysql") =>
        new VSRepoMikroOrmAdapter<Member>(orm.em.fork(), { entity: Member, provider });
    const agesInDb = async () =>
        (await orm.em.fork().find(Member, {}, { filters: false, orderBy: { id: "asc" } })).map(({ age }) => age);

    beforeAll(async () => {
        orm = await MikroORM.init({ dbName: ":memory:", entities });
    });

    afterAll(async () => {
        await orm.close();
    });

    beforeEach(async () => {
        await orm.schema.refresh();

        const em = orm.em.fork();
        await em.insertMany(Org, [
            { id: 1, name: "x", active: true },
            { id: 2, name: "y", active: false },
        ]);
        await em.insertMany(Member, [
            { id: 1, name: "Ana", age: 1, org: 1 },
            { id: 2, name: "ana", age: 1, org: 2 },
            { id: 3, name: "Bob", age: 1, org: 1 },
        ] as any);
        await em.insertMany(Task, [
            { id: 11, name: "t", deleted: false, member: 1 },
            { id: 12, name: "t", deleted: false, member: 2 },
            { id: 13, name: "t", deleted: true, member: 3 },
        ] as any);
    });

    describe.each([undefined, "mysql"] as const)("provider %s", provider => {
        it("should apply the global filters of the relations of the where", async () => {
            const some = { tasks: { _some: { name: "t" } } };

            expect(await members(provider).count(some)).toBe(1);
            expect(await members(provider).updateMany(some, { age: 5 })).toBe(1);
            expect(await members(provider).incrementMany("age", 2, { tasks: { _none: { name: "t" } } })).toBe(1);
            expect(await agesInDb()).toEqual([5, 1, 3]);
            expect(await members(provider).deleteMany(some)).toBe(1);
            expect(await agesInDb()).toEqual([1, 3]);
        });

        it("should respect adapterOptions.filters in the relations of the where", async () => {
            const options = { adapterOptions: { filters: { notDeleted: false } } };

            expect(await members(provider).updateMany({ tasks: { _some: { name: "t" } } }, { age: 5 }, options)).toBe(
                2,
            );
            expect(await agesInDb()).toEqual([5, 1, 5]);
        });

        it("should accept ignoreCase when a global filter needs a join", async () => {
            const ana = { name: { equals: "ANA", ignoreCase: true } };

            expect(await members(provider).updateMany(ana, { age: 5 })).toBe(1);
            expect(await members(provider).incrementMany("age", 2, ana)).toBe(1);
            expect(await agesInDb()).toEqual([7, 1, 1]);
            expect(await members(provider).deleteMany(ana)).toBe(1);
            expect(await agesInDb()).toEqual([1, 1]);
        });

        it("should accept ignoreCase when the global filter that needs a join is disabled", async () => {
            const ana = { name: { equals: "ANA", ignoreCase: true } };
            const options = { adapterOptions: { filters: { activeOrg: false } } };

            expect(await members(provider).updateMany(ana, { age: 5 }, options)).toBe(2);
            expect(await agesInDb()).toEqual([5, 5, 1]);
        });

        it("should compare a not on the primary key of a relation with the table of the relation", async () => {
            const where = { tasks: { _some: { id: { not: { in: [11] } } } } };
            const options = { adapterOptions: { filters: false as const } };

            expect((await members(provider).findMany(where, options)).map(member => member.id)).toEqual([2, 3]);
            expect(await members(provider).updateMany(where, { age: 5 }, options)).toBe(2);
            expect(await agesInDb()).toEqual([1, 5, 5]);
        });
    });

    it("should negate the primary key of a to-one relation, and all the operators of the not together", async () => {
        const tasks = async (where: any) =>
            (
                await new VSRepoMikroOrmAdapter<Task>(orm.em.fork(), { entity: Task }).findMany(where, {
                    order: { id: "asc" },
                    adapterOptions: { filters: false },
                })
            ).map(task => task.id);

        expect(await tasks({ member: { _with: { id: { not: { equals: 2 } } } } })).toEqual([11, 13]);
        expect(await tasks({ member: { _with: { id: { not: { gt: 1, lt: 3 } } } } })).toEqual([11, 13]);
        expect(await tasks({ id: { not: { between: [11, 12] } } })).toEqual([13]);
    });
});

describe("erros", () => {
    class User {
        id!: number;
        email!: string;
        name!: string;
    }

    class Post {
        id!: number;
        title!: string;
        owner!: User;
    }

    const UserSchema = new EntitySchema<User>({
        class: User,
        properties: {
            id: { type: "number", primary: true },
            email: { type: "string", unique: true },
            name: { type: "string" },
        },
    });

    const PostSchema = new EntitySchema<Post>({
        class: Post,
        properties: {
            id: { type: "number", primary: true },
            title: { type: "string" },
            owner: { kind: "m:1", entity: () => User },
        },
    });

    let orm: MikroORM;

    const userRepo = () => new VSRepoMikroOrmAdapter<User>(orm.em.fork(), { entity: User });
    const postRepo = () => new VSRepoMikroOrmAdapter<Post>(orm.em.fork(), { entity: Post });

    async function codeOf(promise: Promise<unknown>): Promise<AdapterErrorCode> {
        const error = await promise.then(
            () => {
                throw new Error("expected the promise to reject");
            },
            (e: unknown) => e,
        );

        expect(error).toBeInstanceOf(VSRepoAdapterError);

        return (error as VSRepoAdapterError).code;
    }

    beforeAll(async () => {
        orm = await MikroORM.init({
            dbName: ":memory:",
            entities: [UserSchema, PostSchema],
            allowGlobalContext: true,
        });
    });

    afterAll(async () => {
        await orm.close();
    });

    beforeEach(async () => {
        await orm.schema.refresh();

        const em = orm.em.fork();
        em.create(User, { email: "ana@test.com", name: "Ana" });
        await em.flush();
    });

    describe("mapeamento de erros do MikroORM", () => {
        it("create com e-mail duplicado -> UNIQUE_CONSTRAINT_VIOLATION", async () => {
            expect(await codeOf(userRepo().create({ email: "ana@test.com", name: "Outra Ana" }))).toBe(
                AdapterErrorCode.UNIQUE_CONSTRAINT_VIOLATION,
            );
        });

        it("createMany com e-mail duplicado -> UNIQUE_CONSTRAINT_VIOLATION", async () => {
            expect(await codeOf(userRepo().createMany([{ email: "ana@test.com", name: "Outra Ana" }]))).toBe(
                AdapterErrorCode.UNIQUE_CONSTRAINT_VIOLATION,
            );
        });

        it("update violando unique -> UNIQUE_CONSTRAINT_VIOLATION", async () => {
            const repo = userRepo();
            await repo.create({ email: "bia@test.com", name: "Bia" });

            expect(await codeOf(repo.update({ email: "bia@test.com" }, { email: "ana@test.com" }))).toBe(
                AdapterErrorCode.UNIQUE_CONSTRAINT_VIOLATION,
            );
        });

        it("save sem campo obrigatório -> NOT_NULL_VIOLATION", async () => {
            expect(await codeOf(userRepo().createMany([{ email: "x@test.com" }]))).toBe(
                AdapterErrorCode.NOT_NULL_VIOLATION,
            );
        });

        it("create com FK inexistente -> FOREIGN_KEY_VIOLATION", async () => {
            await orm.em.getConnection().execute("PRAGMA foreign_keys = ON");

            expect(await codeOf(postRepo().createMany([{ title: "Oi", owner: 999 as any }]))).toBe(
                AdapterErrorCode.FOREIGN_KEY_VIOLATION,
            );
        });

        it("query com tabela inexistente -> TABLE_OR_COLUMN_NOT_FOUND", async () => {
            expect(await codeOf(userRepo().query("select * from tabela_que_nao_existe"))).toBe(
                AdapterErrorCode.TABLE_OR_COLUMN_NOT_FOUND,
            );
        });

        it("query com SQL inválido -> INVALID_QUERY", async () => {
            expect(await codeOf(userRepo().query("selec nada from"))).toBe(AdapterErrorCode.INVALID_QUERY);
        });

        it("preserva o erro original em originalError", async () => {
            const error = await userRepo()
                .create({ email: "ana@test.com", name: "Outra Ana" })
                .catch((e: unknown) => e);

            expect((error as VSRepoAdapterError).originalError).toBeInstanceOf(Error);
            expect((error as VSRepoAdapterError).message).toContain("'create' failed");
        });

        it("saveMany atribui o erro a 'saveMany' (e não a 'save')", async () => {
            const error = await userRepo()
                .saveMany([{ email: "ana@test.com", name: "Outra Ana" }])
                .catch((e: unknown) => e);

            expect((error as VSRepoAdapterError).code).toBe(AdapterErrorCode.UNIQUE_CONSTRAINT_VIOLATION);
            expect((error as VSRepoAdapterError).message).toContain("'saveMany' failed");
        });

        it("erro lançado pelo usuário dentro de runInTransaction segue intacto", async () => {
            class DomainError extends Error {}
            const original = new DomainError("regra de negócio");

            const error = await userRepo()
                .runInTransaction(async () => {
                    throw original;
                })
                .catch((e: unknown) => e);

            expect(error).toBe(original);
        });

        it("erro do MikroORM dentro de runInTransaction vira VSRepoAdapterError", async () => {
            const repo = userRepo();

            const code = await codeOf(
                repo.runInTransaction(async tx => {
                    await tx.execute("select * from tabela_que_nao_existe");
                }),
            );

            expect(code).toBe(AdapterErrorCode.TABLE_OR_COLUMN_NOT_FOUND);
        });

        it("VSRepoAdapterError próprio do adapter (notFound) não é reembrulhado", async () => {
            const error = await userRepo()
                .findOneOrThrow({ email: "nao@existe.com" })
                .catch((e: unknown) => e);

            expect((error as VSRepoAdapterError).code).toBe(AdapterErrorCode.NOT_FOUND);
            expect((error as VSRepoAdapterError).originalError).toBeNull();
        });
    });

    describe("erros do próprio adapter", () => {
        it("update sem registro -> NOT_FOUND", async () => {
            expect(await codeOf(userRepo().update({ email: "nao@existe.com" }, { name: "X" }))).toBe(
                AdapterErrorCode.NOT_FOUND,
            );
        });

        it("delete sem registro -> NOT_FOUND", async () => {
            expect(await codeOf(userRepo().delete({ email: "nao@existe.com" }))).toBe(AdapterErrorCode.NOT_FOUND);
        });

        it("incrementOne sem registro -> NOT_FOUND", async () => {
            expect(await codeOf(userRepo().incrementOne("id", 1, { email: "nao@existe.com" }))).toBe(
                AdapterErrorCode.NOT_FOUND,
            );
        });

        it("incrementOne/incrementMany/incrementManyReturning/sum em propriedade inexistente -> FIELD_NOT_FOUND", async () => {
            const repo = userRepo();

            expect(await codeOf(repo.incrementOne("nope" as any, 1, { email: "ana@test.com" }))).toBe(
                AdapterErrorCode.FIELD_NOT_FOUND,
            );
            expect(await codeOf(repo.incrementMany("nope" as any, 1, {}))).toBe(AdapterErrorCode.FIELD_NOT_FOUND);
            expect(await codeOf(repo.incrementManyReturning("nope" as any, 1, {}))).toBe(
                AdapterErrorCode.FIELD_NOT_FOUND,
            );
            expect(await codeOf(repo.sum("nope" as any))).toBe(AdapterErrorCode.FIELD_NOT_FOUND);
        });
    });
});

describe("campos com mapeamento especial", () => {
    /** Grava com o prefixo `p:`. */
    class Prefixed extends Type<string, string> {
        override convertToDatabaseValue(value: string) {
            return value == null ? value : `p:${value}`;
        }
        override convertToJSValue(value: string) {
            return value == null ? value : value.replace(/^p:/, "");
        }
        override getColumnType() {
            return "varchar(50)";
        }
    }

    class Animal {
        id!: number;
        name!: string;
    }
    class Dog extends Animal {
        breed!: string;
        owner?: Person | null;
    }
    class Person {
        id!: number;
        first!: string;
        last!: string;
        initials?: string;
        quotedInitials?: string;
        code?: string | null;
        stock?: any;
        profile?: Profile | null;
        dog?: Dog | null;
    }
    class Profile {
        person!: Person;
        bio!: string;
    }
    class Coupon {
        code!: string;
        uses!: number;
    }
    class CouponUse {
        coupon!: Coupon;
        note!: string;
    }

    const id = { type: "number", primary: true } as const;
    const str = { type: "string" } as const;
    const entities = [
        new EntitySchema<Animal>({ class: Animal, inheritance: "tpt", properties: { id, name: str } }),
        new EntitySchema<Dog, Animal>({
            class: Dog,
            extends: Animal,
            properties: { breed: str, owner: { kind: "m:1", entity: () => Person, nullable: true } },
        }),
        new EntitySchema<Person>({
            class: Person,
            properties: {
                id,
                first: str,
                last: str,
                initials: { ...str, formula: cols => `substr(${cols.first}, 1, 1) || substr(${cols.last}, 1, 1)` },
                quotedInitials: {
                    ...str,
                    formula: (cols, table) =>
                        raw(`substr(??, 1, 1) || substr(${table.alias}.last, 1, 1)`, [`${cols.first}`]),
                },
                code: { type: Prefixed, nullable: true },
                stock: { type: "number", ref: true, lazy: true, nullable: true },
                profile: { kind: "1:1", entity: () => Profile, mappedBy: "person", nullable: true },
                dog: { kind: "m:1", entity: () => Dog, nullable: true },
            },
        }),
        new EntitySchema<Profile>({
            class: Profile,
            properties: { person: { kind: "1:1", entity: () => Person, owner: true, primary: true }, bio: str },
        }),
        new EntitySchema<Coupon>({
            class: Coupon,
            properties: { code: { type: Prefixed, primary: true }, uses: { type: "number" } },
        }),
        new EntitySchema<CouponUse>({
            class: CouponUse,
            properties: { coupon: { kind: "1:1", entity: () => Coupon, owner: true, primary: true }, note: str },
        }),
    ];

    let orm: MikroORM;

    const repo = <T extends object>(entity: new () => T, em = orm.em.fork()) =>
        new VSRepoMikroOrmAdapter<T>(em, { entity });
    const people = async (where: any) =>
        (await repo(Person).findMany(where, { order: { id: "asc" } })).map(person => person.id);
    const query = (sql: string) => orm.em.getConnection().execute(sql);

    beforeAll(async () => {
        orm = await MikroORM.init({ dbName: ":memory:", entities });
    });

    afterAll(async () => {
        await orm.close();
    });

    beforeEach(async () => {
        await orm.schema.refresh();
        const em = orm.em.fork();

        em.create(Dog, { id: 1, name: "Rex", breed: "Lab" });
        em.create(Dog, { id: 2, name: "Bob", breed: "Pug" });
        const ana = em.create(Person, { id: 1, first: "Ana", last: "Nunes", code: "X", stock: 5, dog: 1 } as any);
        em.create(Person, { id: 2, first: "Bia", last: "Orta", code: "y", dog: 2 } as any);
        em.create(Person, { id: 3, first: "Caio", last: "Pires" });
        em.create(Profile, { person: ana, bio: "a" });
        em.create(Profile, { person: 2 as any, bio: "b" });
        em.create(Coupon, { code: "OLD", uses: 1 });
        em.create(Coupon, { code: "OTHER", uses: 1 });
        await em.flush();
    });

    describe("ignoreCase", () => {
        it.each([
            ["equals", { equals: "X", ignoreCase: true }, [1]],
            ["not", { not: "x", ignoreCase: true }, [2]],
            ["in", { in: ["X", "Y"], ignoreCase: true }, [1, 2]],
            ["startsWith", { startsWith: "X", ignoreCase: true }, [1]],
        ])("deve converter o valor com o custom type do campo (%s)", async (_case, code, expected) => {
            expect(await people({ code })).toEqual(expected);
        });

        it("deve converter o valor com o custom type também numa relação e no updateMany", async () => {
            const where = { person: { _with: { code: { equals: "X", ignoreCase: true } } } };

            expect(await repo(Profile).count(where as any)).toBe(1);
            expect(
                await repo(Person).updateMany({ code: { equals: "x", ignoreCase: false } } as any, { last: "Z" }),
            ).toBe(0);
            expect(
                await repo(Person).updateMany({ code: { equals: "X", ignoreCase: true } } as any, { last: "Z" }),
            ).toBe(1);
        });

        it.each(["initials", "quotedInitials"])("deve filtrar por uma formula (%s)", async field => {
            const filter = { [field]: { equals: "an", ignoreCase: true } };

            expect(await people(filter)).toEqual([1]);
            expect(await repo(Profile).count({ person: { _with: filter } } as any)).toBe(1);
            expect(await repo(Person).updateMany(filter as any, { last: "Z" })).toBe(1);
        });

        it("deve filtrar por um campo herdado (TPT), na raiz e numa relação", async () => {
            const filter = { name: { equals: "REX", ignoreCase: true } };

            expect((await repo(Dog).findMany(filter as any)).map(dog => dog.id)).toEqual([1]);
            expect(await repo(Dog).count({ breed: { equals: "LAB", ignoreCase: true } } as any)).toBe(1);
            expect(await people({ dog: { _with: filter } })).toEqual([1]);
        });
    });

    describe("relação que é a chave primária", () => {
        const profile = (person: unknown) => ({ profile: { _with: { person } } });

        it("deve filtrar com _with dentro de outra relação", async () => {
            expect(await people(profile({ _with: { first: "Ana" } }))).toEqual([1]);
            expect(await people(profile({ _with: {} }))).toEqual([1, 2]);
            expect(await people({ OR: [profile({ _with: {} }), { id: 3 }] })).toEqual([1, 2, 3]);
            expect(await people({ NOT: profile({ _with: {} }) })).toEqual([3]);
        });

        it("deve filtrar com _without dentro de outra relação", async () => {
            expect(await people(profile({ _without: { first: "Ana" } }))).toEqual([2]);
            expect(await people(profile({ _without: {} }))).toEqual([]);
        });

        it("deve filtrar na raiz", async () => {
            expect(await repo(Profile).count({ person: { _with: { first: "Ana" } } } as any)).toBe(1);
            expect(await repo(Profile).count({ person: { _with: {} } } as any)).toBe(2);
            expect(await repo(Profile).count({ person: { _without: { first: "Ana" } } } as any)).toBe(1);
            expect(await repo(Profile).count({ person: { _without: {} } } as any)).toBe(0);
        });
    });

    describe("createManyReturning com ignoreConflicts", () => {
        it("deve devolver os registros quando a chave primária tem um custom type", async () => {
            const created = await repo(Coupon).createManyReturning(
                [
                    { code: "OLD", uses: 9 },
                    { code: "NEW", uses: 2 },
                ],
                { ignoreConflicts: true },
            );

            expect(created).toMatchObject([{ code: "NEW", uses: 2 }]);
        });

        it("deve devolver os registros quando a chave primária é uma FK para uma com custom type", async () => {
            const created = await repo(CouponUse).createManyReturning([{ coupon: "OLD" as any, note: "a" }], {
                ignoreConflicts: true,
            });

            expect(created).toHaveLength(1);
            expect(created[0]!.coupon.code).toBe("OLD");
        });
    });

    describe("updateManyReturning que muda a chave primária", () => {
        it.each([undefined, { select: { code: true, uses: true } } as const])(
            "deve devolver o registro (%j)",
            async options => {
                const updated = await repo(Coupon).updateManyReturning({ code: "OLD" }, { code: "NEW" }, options);

                expect(updated).toMatchObject([{ code: "NEW", uses: 1 }]);
                expect(await query("select code from coupon order by code")).toEqual([
                    { code: "p:NEW" },
                    { code: "p:OTHER" },
                ]);
            },
        );

        it("deve aceitar uma FK informada como chave ou entidade", async () => {
            const em = orm.em.fork();
            await repo(CouponUse).create({ coupon: "OLD" as any, note: "a" });

            for (const coupon of ["OTHER", await em.findOneOrFail(Coupon, { code: "OLD" })]) {
                const updated = await repo(CouponUse, em).updateManyReturning({ note: "a" }, { coupon } as any);

                expect(updated).toHaveLength(1);
                expect(updated[0]!.coupon.code).toBe(typeof coupon === "string" ? coupon : coupon.code);
            }
        });
    });

    describe("*One em um campo ScalarReference", () => {
        it.each([undefined, { select: { id: true, stock: true } }])(
            "deve gravar e devolver o valor (%j)",
            async options => {
                const person = await repo(Person).incrementOne("stock" as any, 3 as never, { id: 1 }, options as any);

                expect(ScalarReference.isScalarReference(person.stock)).toBe(true);
                expect(person.stock.unwrap()).toBe(8);
                expect(await query("select stock from person where id = 1")).toEqual([{ stock: 8 }]);
            },
        );

        it("deve funcionar com o campo já carregado", async () => {
            const em = orm.em.fork();
            const loaded = await em.findOneOrFail(Person, 1, { populate: ["stock"] as any });

            await repo(Person, em).multiplyOne("stock" as any, 2 as never, { id: 1 });

            expect(loaded.stock.unwrap()).toBe(10);
            await em.flush();
            expect(await query("select stock from person where id = 1")).toEqual([{ stock: 10 }]);
        });
    });
});

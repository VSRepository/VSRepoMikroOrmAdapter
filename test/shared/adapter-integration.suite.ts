import { EntitySchema, LockMode } from "@mikro-orm/sql";
import type { Collection, Opt, SqlEntityManager } from "@mikro-orm/sql";
import { AdapterErrorCode, EnableSoftDelete, VSRepoAdapterError, VSRepository } from "vsrepo";
import type { MethodOptions, SeeMode, VSRepoIsolationLevel, VSRepoRelationsConfig, VSRepoWhere } from "vsrepo";
import "reflect-metadata";
import { VSRepoMikroOrmAdapter } from "../../src/mikro-orm.adapter.js";
import { mergeCollection } from "../../src/utils/merge-helpers.util.js";
import type { MikroOrmProvider } from "../../src/types/mikro-orm-provider.type.js";

/**
 * What each database/driver can (or cannot) do through Mikro ORM. Used to run the same scenarios everywhere while
 * asserting the right outcome per provider.
 */
export interface ProviderCapabilities {
    /**
     * Whether the platform supports `INSERT ... RETURNING` (`usesReturningStatement`). Without it,
     * `createManyReturning` with `ignoreConflicts` is rejected with `NOT_SUPPORTED`.
     */
    returning: boolean;
    /** Whether `createMany({ ignoreConflicts })` (`INSERT ... ON CONFLICT DO NOTHING` / `INSERT IGNORE`) works. */
    insertIgnore: boolean;
    /** Whether a plain `LIKE` already ignores the case (SQLite, MySQL, MariaDB and SQL Server with the default collations). */
    caseInsensitiveLike: boolean;
    /**
     * Whether `escapeLikeWildcards` works. SQLite and Oracle need an `ESCAPE` clause, which Mikro ORM doesn't have.
     */
    likeEscape: boolean;
    /**
     * Whether a read made OUTSIDE an open transaction returns immediately without seeing its uncommitted writes. False
     * on databases with a single connection (SQLite, SQL.js, PGlite), where it sees them, and on the ones where the
     * read blocks on the writer's locks (SQL Server `READ COMMITTED`, CockroachDB `SERIALIZABLE`).
     */
    isolatedReadsDuringTransaction: boolean;
    /** The isolation levels the database accepts in `runInTransaction`. */
    isolationLevels: `${VSRepoIsolationLevel}`[];
    /** Whether `LockMode.PESSIMISTIC_PARTIAL_WRITE` (`SKIP LOCKED`) and `PESSIMISTIC_WRITE_OR_FAIL` (`NOWAIT`) work. */
    rowLockVariants: boolean;
    /** Whether two crossed transactions are reported by the database as a deadlock (mapped to `DEADLOCK`). */
    deadlockDetection: boolean;
    /** Whether the `datetime` column keeps the milliseconds. */
    dateMilliseconds: boolean;
    /**
     * Whether `runInTransaction({ timeoutMs })` aborts the transaction. Mikro ORM only passes the `AbortSignal` to the
     * driver, so it depends on the driver honoring it (the Oracle one doesn't).
     */
    transactionTimeout: boolean;
}

/** The part of a `MikroORM` instance the suite needs, which every driver satisfies. */
export interface IntegrationOrm {
    em: SqlEntityManager;
    schema: { refresh(): Promise<void> };
    close(): Promise<void>;
}

export interface AdapterIntegrationConfig {
    /** Name shown in the test report. */
    name: string;
    /** Provider the adapter is expected to detect from the platform. */
    provider: MikroOrmProvider;
    /** Environment variables the database needs. The suite is skipped (not failed) while any of them is missing. */
    requiredEnv?: string[];
    /** Connects to the database. The driver is imported lazily, so a disabled provider never opens a connection. */
    createOrm: (entities: EntitySchema<any>[]) => Promise<IntegrationOrm>;
    capabilities: ProviderCapabilities;
    /** Quotes a table/column name for raw SQL (`"book"`, `` `book` ``, `[book]`). */
    quote: (identifier: string) => string;
}

export class Author {
    id!: number;
    name!: string;
    deletedAt?: Date | null;
    books?: Book[];
}

export class Book {
    id!: number;
    title!: string;
    pages!: number;
    published: Opt<boolean> = false;
    publishedAt?: Date | null;
    deletedAt?: Date | null;
    author?: Author | null;
}

@EnableSoftDelete("deletedAt")
class AuthorRepository extends VSRepository<Author, number> {
    constructor(adapter: VSRepoMikroOrmAdapter<Author>, relationsConfig?: VSRepoRelationsConfig<Author>) {
        super({ adapter, relationsConfig });
    }
}

@EnableSoftDelete("deletedAt")
class BookRepository extends VSRepository<Book, number> {
    constructor(adapter: VSRepoMikroOrmAdapter<Book>, relationsConfig?: VSRepoRelationsConfig<Book>) {
        super({ adapter, relationsConfig });
    }
}

/** Fresh schemas for each ORM instance (Mikro ORM mutates the metadata it discovers). */
export function createIntegrationEntities(): EntitySchema<any>[] {
    const AuthorSchema = new EntitySchema<Author>({
        class: Author,
        properties: {
            id: { type: "number", primary: true },
            name: { type: "string", length: 100, unique: true },
            deletedAt: { type: "Date", nullable: true },
            books: { kind: "1:m", entity: () => Book, mappedBy: "author" },
        },
    });

    const BookSchema = new EntitySchema<Book>({
        class: Book,
        properties: {
            id: { type: "number", primary: true },
            title: { type: "string", length: 200 },
            pages: { type: "number" },
            published: { type: "boolean", default: false },
            publishedAt: { type: "Date", nullable: true, length: 3 },
            deletedAt: { type: "Date", nullable: true },
            author: { kind: "m:1", entity: () => Author, nullable: true },
        },
    });

    return [AuthorSchema, BookSchema];
}

const PUBLISHED_AT = new Date("2020-01-02T03:04:05.678Z");

/** Plain JS sort (binary), so the expectations don't depend on the collation of the database. */
const sorted = (values: string[]) => [...values].sort();

const titlesOf = (books: Book[]) => sorted(books.map(b => b.title));
const namesOf = (authors: Author[]) => sorted(authors.map(a => a.name));

export function defineAdapterIntegrationSuite(config: AdapterIntegrationConfig): void {
    const { capabilities, quote } = config;
    const missingEnv = (config.requiredEnv ?? []).filter(name => !process.env[name]);

    describe.skipIf(missingEnv.length > 0)(`VSRepoMikroOrmAdapter — ${config.name}`, () => {
        let orm: IntegrationOrm;

        const books = (extra: Record<string, unknown> = {}) =>
            new VSRepoMikroOrmAdapter<Book>(orm.em.fork(), { entity: Book, ...extra });
        const authors = (extra: Record<string, unknown> = {}) =>
            new VSRepoMikroOrmAdapter<Author>(orm.em.fork(), { entity: Author, ...extra });

        const catchError = async (promise: Promise<unknown>): Promise<any> =>
            await promise.then(
                () => {
                    throw new Error("expected the promise to reject");
                },
                (error: unknown) => error,
            );

        const codeOf = async (promise: Promise<unknown>): Promise<AdapterErrorCode> => {
            const error = await catchError(promise);

            expect(error).toBeInstanceOf(VSRepoAdapterError);

            return (error as VSRepoAdapterError).code;
        };

        beforeAll(async () => {
            orm = await config.createOrm(createIntegrationEntities());
            await orm.schema.refresh();
        });

        afterAll(async () => {
            await orm?.close();
        });

        beforeEach(async () => {
            const em = orm.em.fork();

            await em.nativeDelete(Book, {});
            await em.nativeDelete(Author, {});

            // `insertMany` with the same keys in every row: Mikro ORM's Oracle query builder takes the columns of a batch
            // from its first row only, so rows with different keys would silently lose values (see the "different
            // columns" tests, which cover the adapter's workaround for that).
            const [anaId, bobId] = await em.insertMany(Author, [{ name: "Ana" }, { name: "Bob" }, { name: "Cy" }]);

            await em.insertMany(Book, [
                { title: "Alpha", pages: 100, published: true, publishedAt: PUBLISHED_AT, author: anaId as any },
                { title: "beta", pages: 300, published: true, publishedAt: null, author: anaId as any },
                { title: "Gamma", pages: 50, published: false, publishedAt: null, author: bobId as any },
                { title: "Orphan", pages: 10, published: false, publishedAt: null, author: null },
                { title: "Sale 100% off", pages: 20, published: false, publishedAt: null, author: null },
                { title: "Sale 1000 off", pages: 30, published: false, publishedAt: null, author: null },
            ]);
        });

        describe("provider detection", () => {
            it(`should detect the provider as ${config.provider}`, () => {
                expect((books() as any).provider).toBe(config.provider);
            });

            it("should return a placeholder that works in a raw query", async () => {
                const repo = books();

                const rows = await repo.query<{ title: string }[]>(
                    `select ${quote("title")} from ${quote("book")} where ${quote("pages")} > ${repo.getPlaceholder(0)} ` +
                        `and ${quote("pages")} < ${repo.getPlaceholder(1)}`,
                    { args: [90, 200] },
                );

                expect(rows.map(r => r.title)).toEqual(["Alpha"]);
            });
        });

        describe("reads", () => {
            it("should find everything without where", async () => {
                expect(await books().findMany()).toHaveLength(6);
            });

            it("should order by one and by multiple fields", async () => {
                expect((await books().findMany(undefined, { order: { pages: "DESC" } })).map(b => b.pages)).toEqual([
                    300, 100, 50, 30, 20, 10,
                ]);

                const result = await books().findMany(
                    { pages: { lte: 50 } },
                    { order: [{ pages: "asc" }, { id: "desc" }] },
                );

                expect(result.map(b => b.title)).toEqual(["Orphan", "Sale 100% off", "Sale 1000 off", "Gamma"]);
            });

            it("should order by a to-one relation field", async () => {
                const result = await books().findMany(
                    { author: { _with: {} } },
                    { order: { author: { name: "DESC" } } },
                );

                expect(result[0]!.title).toBe("Gamma");
            });

            it("should apply limit and offset", async () => {
                const result = await books().findMany(undefined, {
                    order: { pages: "asc" },
                    pagination: { limit: 2, offset: 1 },
                });

                expect(result.map(b => b.title)).toEqual(["Sale 100% off", "Sale 1000 off"]);
            });

            it("should apply an offset without limit", async () => {
                const result = await books().findMany(undefined, {
                    order: { pages: "asc" },
                    pagination: { offset: 4 },
                });

                expect(result.map(b => b.title)).toEqual(["Alpha", "beta"]);
            });

            it("should return nothing with limit 0", async () => {
                expect(await books().findMany(undefined, { pagination: { limit: 0 } })).toEqual([]);
            });

            it("should findOne with order and offset", async () => {
                expect((await books().findOne(undefined, { order: { pages: "DESC" } }))?.title).toBe("beta");
                expect(
                    (await books().findOne(undefined, { order: { pages: "DESC" }, pagination: { offset: 1 } }))?.title,
                ).toBe("Alpha");
                expect(await books().findOne({ title: "nope" })).toBeNull();
            });

            it("should throw NOT_FOUND on findOneOrThrow", async () => {
                expect(await codeOf(books().findOneOrThrow({ title: "nope" }))).toBe(AdapterErrorCode.NOT_FOUND);
                expect((await books().findOneOrThrow({ title: "Gamma" })).pages).toBe(50);
            });

            it("should check existence and count", async () => {
                expect(await books().exists()).toBe(true);
                expect(await books().exists({ title: "nope" })).toBe(false);
                expect(await books().count()).toBe(6);
                expect(await books().count({ pages: { gt: 50 } })).toBe(2);
            });
        });

        describe("where operators", () => {
            const find = async (where: any) => titlesOf(await books().findMany(where));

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

            it("should escape the wildcards with escapeLikeWildcards, or refuse it", async () => {
                if (!capabilities.likeEscape) {
                    expect(() => books({ escapeLikeWildcards: true })).toThrow(
                        expect.objectContaining({ code: AdapterErrorCode.NOT_SUPPORTED }),
                    );
                    return;
                }

                const findEscaped = async (title: object) =>
                    titlesOf(await books({ escapeLikeWildcards: true }).findMany({ title }));

                expect(await findEscaped({ contains: "100%" })).toEqual(["Sale 100% off"]);
                expect(await findEscaped({ contains: "SALE 100%", ignoreCase: true })).toEqual(["Sale 100% off"]);
                expect(await findEscaped({ startsWith: "Sal_" })).toEqual([]);
                expect(await findEscaped({ contains: "[a-z]" })).toEqual([]);

                await books().create({ title: "c\\d [x]", pages: 1 } as any);

                expect(await findEscaped({ contains: "\\d [x]" })).toEqual(["c\\d [x]"]);
            });

            it(`should ${capabilities.caseInsensitiveLike ? "" : "not "}ignore the case of a plain contains`, async () => {
                expect(await find({ title: { contains: "ALPHA" } })).toEqual(
                    capabilities.caseInsensitiveLike ? ["Alpha"] : [],
                );
            });

            it("should filter without case using lower()", async () => {
                expect(await find({ title: { contains: "ALPHA", ignoreCase: true } })).toEqual(["Alpha"]);
                expect(await find({ title: { startsWith: "BE", ignoreCase: true } })).toEqual(["beta"]);
                expect(await find({ title: { endsWith: "MA", ignoreCase: true } })).toEqual(["Gamma"]);
                expect(await find({ title: { like: "G%A", ignoreCase: true } })).toEqual(["Gamma"]);

                const ignoringCase = (filter: any) => find({ title: { ...filter, ignoreCase: true } });

                expect(await ignoringCase({ equals: "ALPHA" })).toEqual(["Alpha"]);
                expect(await ignoringCase({ equals: "ALPH%" })).toEqual([]);
                expect(await ignoringCase({ in: ["ALPHA", "BETA"] })).toEqual(["Alpha", "beta"]);
                expect(await ignoringCase({ not: "ALPHA", in: ["alpha", "BETA"] })).toEqual(["beta"]);
                expect(await ignoringCase({ notIn: ["ALPHA"], in: ["alpha", "BETA"] })).toEqual(["beta"]);
                expect(await ignoringCase({ not: { equals: "ALPHA" }, in: ["alpha", "BETA"] })).toEqual(["beta"]);
                expect(await ignoringCase({ lt: "BETA" })).toEqual(["Alpha"]);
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
                expect(await find({ NOT: [] })).toHaveLength(6);
                expect(await find({ NOT: {} })).toHaveLength(6);
                expect(await find({ OR: [] })).toEqual([]);
                expect(await find({ OR: [{}] })).toEqual([]);
                expect(await find({ OR: [{ AND: [{}] }] })).toEqual([]);
                expect(await find({ NOT: { AND: [{}] } })).toHaveLength(6);

                const countAuthors = (where: any) => authors().count(where);
                const all = await countAuthors({});

                expect(await countAuthors({ OR: [{ books: { _every: {} } }] })).toBe(all);
                expect(await countAuthors({ NOT: { books: { _every: {} } } })).toBe(0);
                expect(await countAuthors({ NOT: [{ name: "Ana" }, { books: { _every: {} } }] })).toBe(0);
                expect(await find({ author: { _with: { NOT: { NOT: { name: "Bob" } } } } })).toEqual(["Gamma"]);
                expect(await find({ OR: [{}, { title: undefined }, { pages: 10 }] })).toEqual(["Orphan"]);
                expect(await find({ OR: [], pages: 50 })).toEqual([]);
            });

            it("should filter by booleans, nulls and dates", async () => {
                expect(await find({ published: true })).toEqual(["Alpha", "beta"]);
                expect(await find({ published: false })).toEqual(["Gamma", "Orphan", "Sale 100% off", "Sale 1000 off"]);
                expect(await find({ publishedAt: null })).toHaveLength(5);
                expect(await find({ publishedAt: { gt: new Date("2020-01-01T00:00:00.000Z") } })).toEqual(["Alpha"]);
                expect(await find({ publishedAt: { lt: new Date("2020-01-01T00:00:00.000Z") } })).toEqual([]);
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
                // A filter that matches `null` can't bring the books without author
                expect(await find({ author: { _with: { deletedAt: null } } })).toEqual(["Alpha", "Gamma", "beta"]);

                // `deletedAt` is `null` in every author, so the comparison is neither true nor false
                const removed = { deletedAt: new Date("2024-01-01T00:00:00.000Z") };
                const orphans = ["Orphan", "Sale 100% off", "Sale 1000 off"];

                expect(await find({ author: { _without: removed } })).toEqual(orphans);
                expect(await find({ NOT: { author: { _with: removed } } })).toEqual(orphans);
                expect(await books().updateMany({ author: { _without: removed } }, { pages: 1 })).toBe(3);
            });

            it("should filter by a to-many relation", async () => {
                const findAuthors = async (where: any) => namesOf(await authors().findMany(where));

                expect(await findAuthors({ books: { _some: { pages: { gt: 200 } } } })).toEqual(["Ana"]);
                expect(await findAuthors({ books: { _none: { pages: { gt: 200 } } } })).toEqual(["Bob", "Cy"]);
                expect(await findAuthors({ books: { _every: { pages: { gt: 60 } } } })).toEqual(["Ana", "Cy"]);
                expect(await findAuthors({ books: { _some: {} } })).toEqual(["Ana", "Bob"]);
                expect(await findAuthors({ books: { _none: {} } })).toEqual(["Cy"]);
            });

            it("should apply AND, OR and NOT inside a to-one filter, also with nested relations", async () => {
                const either = { OR: [{ name: "Ana" }, { name: { contains: "BO", ignoreCase: true } }] };

                expect(await find({ author: { _with: either } })).toEqual(["Alpha", "Gamma", "beta"]);
                expect(await find({ author: { _without: either } })).toEqual([
                    "Orphan",
                    "Sale 100% off",
                    "Sale 1000 off",
                ]);
                expect(await find({ author: { _with: { NOT: { name: "Ana" } } } })).toEqual(["Gamma"]);
                expect(
                    await find({ author: { _with: { AND: [{ books: { _some: { pages: 300 } } }, { name: "Ana" }] } } }),
                ).toEqual(["Alpha", "beta"]);
                expect(await books().updateMany({ author: { _with: either } }, { pages: 1 })).toBe(3);
            });

            it("should apply AND, OR and NOT inside a to-many filter, also with nested relations", async () => {
                const findAuthors = async (where: any) => namesOf(await authors().findMany({ books: where }));
                const either = { OR: [{ title: "Gamma" }, { pages: { gt: 200 } }] };

                expect(await findAuthors({ _some: either })).toEqual(["Ana", "Bob"]);
                expect(await findAuthors({ _none: either })).toEqual(["Cy"]);
                expect(await findAuthors({ _every: either })).toEqual(["Bob", "Cy"]);
                expect(await findAuthors({ _some: { AND: [{ published: true }, { pages: 300 }] } })).toEqual(["Ana"]);
                expect(await findAuthors({ _some: { NOT: { published: true } } })).toEqual(["Bob"]);
                expect(await findAuthors({ _none: { NOT: { published: true } } })).toEqual(["Ana", "Cy"]);
                expect(await findAuthors({ _every: { NOT: [{ pages: 100 }, { pages: 50 }] } })).toEqual(["Cy"]);
                // The null `publishedAt` of "beta" only fails the filter when it is explicitly rejected
                expect(await findAuthors({ _every: { publishedAt: { lte: new Date() } } })).toEqual([
                    "Ana",
                    "Bob",
                    "Cy",
                ]);
                expect(await findAuthors({ _every: { publishedAt: { lte: new Date(), not: null } } })).toEqual(["Cy"]);
                expect(
                    await findAuthors({ _some: { OR: [{ author: { _with: { name: "Bob" } } }, { pages: 300 }] } }),
                ).toEqual(["Ana", "Bob"]);
                expect(
                    await findAuthors({ _every: { OR: [{ author: { _with: { name: "Bob" } } }, { pages: 300 }] } }),
                ).toEqual(["Bob", "Cy"]);
            });

            it("should ignore the soft-deleted records in _every with an OR", async () => {
                const activeArePublished = {
                    books: { _every: { OR: [{ published: true }, { deletedAt: { not: null } }] } },
                };

                expect(namesOf(await authors().findMany(activeArePublished))).toEqual(["Ana", "Cy"]);

                await books().updateMany({ title: "Gamma" }, { deletedAt: new Date() });

                expect(namesOf(await authors().findMany(activeArePublished))).toEqual(["Ana", "Bob", "Cy"]);
            });
        });

        describe("select, relations and relationsOptions", () => {
            const byName = { name: "asc" } as const;

            it("should select only the given scalar fields (and the primary key)", async () => {
                const [gamma] = await books().findMany({ title: "Gamma" }, { select: { title: true } });

                expect(gamma!.title).toBe("Gamma");
                expect(gamma!.id).toEqual(expect.any(Number));
                expect(gamma!.pages).toBeUndefined();
                expect(gamma!.published).toBeUndefined();
            });

            it("should load a to-many relation", async () => {
                const [ana, bob, cy] = await authors().findMany(undefined, {
                    relations: { books: true },
                    order: byName,
                });

                expect(titlesOf(ana!.books as unknown as Book[])).toEqual(["Alpha", "beta"]);
                expect(titlesOf(bob!.books as unknown as Book[])).toEqual(["Gamma"]);
                expect((cy!.books as unknown as Book[]).length).toBe(0);
            });

            it("should load a to-one relation", async () => {
                const result = await books().findMany(
                    { pages: { lte: 100 } },
                    { relations: { author: true }, order: { pages: "asc" } },
                );

                expect(result.map(b => b.author?.name ?? null)).toEqual([null, null, null, "Bob", "Ana"]);
            });

            it("should filter a to-many relation without touching the parents", async () => {
                const result = await authors().findMany(undefined, {
                    relations: { books: true },
                    relationsOptions: { books: { where: { pages: { gt: 100 } } } },
                    order: byName,
                });

                expect(result.map(a => a.name)).toEqual(["Ana", "Bob", "Cy"]);
                expect(result.map(a => titlesOf(a.books as unknown as Book[]))).toEqual([["beta"], [], []]);
            });

            it("should filter a relation without case", async () => {
                const result = await authors().findMany(undefined, {
                    relations: { books: true },
                    relationsOptions: { books: { where: { title: { contains: "ALPHA", ignoreCase: true } } } },
                    order: byName,
                });

                expect(result.map(a => titlesOf(a.books as unknown as Book[]))).toEqual([["Alpha"], [], []]);
            });

            it("should order and paginate a to-many relation per parent", async () => {
                const result = await authors().findMany(undefined, {
                    relations: { books: true },
                    relationsOptions: { books: { order: { pages: "desc" }, pagination: { limit: 1 } } },
                    order: byName,
                });

                expect(result.map(a => (a.books as unknown as Book[]).map(b => b.title))).toEqual([
                    ["beta"],
                    ["Gamma"],
                    [],
                ]);
            });

            it("should paginate a to-many relation with an offset", async () => {
                const result = await authors().findMany(undefined, {
                    relations: { books: true },
                    relationsOptions: { books: { order: { pages: "asc" }, pagination: { limit: 1, offset: 1 } } },
                    order: byName,
                });

                expect(result.map(a => (a.books as unknown as Book[]).map(b => b.title))).toEqual([["beta"], [], []]);
            });
        });

        describe("soft delete in loaded relations", () => {
            /** Both repositories on the same `EntityManager`, as in a request. */
            const createRepositories = (config?: {
                author?: VSRepoRelationsConfig<Author>;
                book?: VSRepoRelationsConfig<Book>;
            }) => {
                const em = orm.em.fork();

                return {
                    authorRepository: new AuthorRepository(
                        new VSRepoMikroOrmAdapter<Author>(em, { entity: Author }),
                        config?.author,
                    ),
                    bookRepository: new BookRepository(
                        new VSRepoMikroOrmAdapter<Book>(em, { entity: Book }),
                        config?.book,
                    ),
                };
            };

            const active = { author: { books: { see: "active" } }, book: { author: { see: "active" } } } as const;

            const loadBooks = (see: SeeMode): MethodOptions<Author> => ({
                relations: { books: true },
                relationsOptions: { books: { see } },
            });

            const loadedTitles = (author: Author | null) => titlesOf([...(author!.books as unknown as Book[])]);

            /** Name of the author stored for each book, read by a new `EntityManager` and without any filter. */
            const authorNameOf = async (title: string) => {
                const [book] = await books().findMany({ title }, { relations: { author: true } });

                return book!.author?.name;
            };

            // Ana has "Alpha" and "beta" (soft-deleted); Bob is soft-deleted and has "Gamma"
            beforeEach(async () => {
                const { authorRepository, bookRepository } = createRepositories();

                await bookRepository.softDelete({ title: "beta" });
                await authorRepository.softDelete({ name: "Bob" });
            });

            it("should load every related record by default", async () => {
                const { authorRepository, bookRepository } = createRepositories();

                const ana = await authorRepository.findOne({ name: "Ana" }, { relations: { books: true } });
                const gamma = await bookRepository.findOne({ title: "Gamma" }, { relations: { author: true } });

                expect(loadedTitles(ana)).toEqual(["Alpha", "beta"]);
                expect(gamma!.author!.name).toBe("Bob");
            });

            it("should apply relationsConfig to a to-many relation without touching the parents", async () => {
                const { authorRepository } = createRepositories(active);

                const result = await authorRepository.find(
                    {},
                    { relations: { books: true }, see: "all", order: { name: "asc" } },
                );

                expect(result.map(a => a.name)).toEqual(["Ana", "Bob", "Cy"]);
                expect(result.map(loadedTitles)).toEqual([["Alpha"], ["Gamma"], []]);
            });

            it("should return the records of softDeleteManyReturning and restoreManyReturning", async () => {
                const { bookRepository } = createRepositories();
                const where = { title: { in: ["Alpha", "beta"] } };

                const removed = await bookRepository.softDeleteManyReturning(where, { see: "active" });
                expect(titlesOf(removed)).toEqual(["Alpha"]);
                expect(removed[0]!.deletedAt).toBeInstanceOf(Date);

                expect(titlesOf(await bookRepository.softDeleteManyReturning(where))).toEqual(["Alpha", "beta"]);
                expect(await bookRepository.count()).toBe(4);

                const restored = await bookRepository.restoreManyReturning(
                    {},
                    { see: "removed", relations: { author: true } },
                );
                expect(titlesOf(restored)).toEqual(["Alpha", "beta"]);
                expect(restored.every(b => b.deletedAt === null && b.author?.name === "Ana")).toBe(true);
                expect(await bookRepository.count()).toBe(6);
            });

            it("should not replace a filter on the soft-delete field", async () => {
                const { bookRepository } = createRepositories();
                const old = { deletedAt: { lte: new Date(Date.now() + 60_000) } };

                expect(await bookRepository.count(old)).toBe(0);
                expect(await bookRepository.count(old, { see: "removed" })).toBe(1);
                expect(await bookRepository.deleteMany(old)).toBe(0);
                expect(await bookRepository.count({}, { see: "all" })).toBe(6);
                expect(await bookRepository.deleteMany(old, { see: "all" })).toBe(1);
                expect(await bookRepository.count({}, { see: "all" })).toBe(5);
            });

            it("should write by the primary key together with the soft-delete filter", async () => {
                const { bookRepository } = createRepositories();
                const { id } = (await bookRepository.findOne({ title: "Alpha" }))!;
                const { id: removedId } = (await bookRepository.findOne({ title: "beta" }, { see: "all" }))!;

                expect((await bookRepository.patch(id, { pages: 1 })).pages).toBe(1);
                expect((await bookRepository.upsert({ id }, { title: "new", pages: 0 }, { pages: 2 })).pages).toBe(2);
                expect(await codeOf(bookRepository.patch(removedId, { pages: 1 }))).toBe(AdapterErrorCode.NOT_FOUND);
                expect((await bookRepository.remove(id)).title).toBe("Alpha");
                expect(await bookRepository.count({}, { see: "all" })).toBe(5);
            });

            it("should ignore the soft-deleted records in the to-many filters", async () => {
                const { authorRepository } = createRepositories(active);
                const find = async (where: VSRepoWhere<Author>, options?: MethodOptions<Author>) =>
                    namesOf(await authorRepository.find(where, options));
                const all = { relationsOptions: { books: { whereSee: "all" } } } as const;

                expect(await find({ books: { _some: { title: "beta" } } })).toEqual([]);
                expect(await find({ books: { _some: { title: "beta" } } }, all)).toEqual(["Ana"]);
                expect(await find({ books: { _none: { title: "beta" } } })).toEqual(["Ana", "Cy"]);
                expect(await find({ books: { _every: { title: "Alpha" } } })).toEqual(["Ana", "Cy"]);
                expect(await find({ books: { _every: { title: "Alpha" } } }, all)).toEqual(["Cy"]);
            });

            it("should ignore the soft-deleted records in the to-one filters, also in writes", async () => {
                const { bookRepository } = createRepositories(active);
                const withoutActiveAuthor = ["Gamma", "Orphan", "Sale 100% off", "Sale 1000 off"];

                expect(titlesOf(await bookRepository.find({ author: { _with: {} } }))).toEqual(["Alpha"]);
                expect(titlesOf(await bookRepository.find({ author: { _without: {} } }))).toEqual(withoutActiveAuthor);
                expect(titlesOf(await bookRepository.find({ author: { _without: { name: "Ana" } } }))).toEqual(
                    withoutActiveAuthor,
                );
                expect(
                    await bookRepository.count(
                        { author: { _with: { name: "Bob" } } },
                        { relationsOptions: { author: { whereSee: "all" } } },
                    ),
                ).toBe(1);
                expect(await bookRepository.deleteMany({ author: { _without: {} } })).toBe(4);
            });

            it("should filter by a relation and load it with different visibilities", async () => {
                const { authorRepository } = createRepositories();

                const ana = await authorRepository.findOne(
                    { books: { _some: { title: "beta" } } },
                    { relations: { books: true }, relationsOptions: { books: { see: "active", whereSee: "all" } } },
                );

                expect(loadedTitles(ana)).toEqual(["Alpha"]);
            });

            it("should load a soft-deleted to-one relation as null and keep its parent", async () => {
                const { bookRepository } = createRepositories(active);

                const result = await bookRepository.find(
                    { title: { in: ["Alpha", "Gamma"] } },
                    { relations: { author: true }, order: { title: "asc" } },
                );

                expect(result.map(b => [b.title, b.author?.name ?? null])).toEqual([
                    ["Alpha", "Ana"],
                    ["Gamma", null],
                ]);
            });

            it("should let the call override relationsConfig", async () => {
                const titles = async (see: SeeMode) =>
                    loadedTitles(
                        await createRepositories(active).authorRepository.findOne({ name: "Ana" }, loadBooks(see)),
                    );

                expect(await titles("active")).toEqual(["Alpha"]);
                expect(await titles("removed")).toEqual(["beta"]);
                expect(await titles("all")).toEqual(["Alpha", "beta"]);
            });

            it("should apply to the relations loaded through select", async () => {
                const { authorRepository } = createRepositories(active);

                const ana = await authorRepository.findOne(
                    { name: "Ana" },
                    { select: { name: true, books: { title: true } } },
                );

                expect(loadedTitles(ana)).toEqual(["Alpha"]);
            });

            it("should be combined with the where, order and pagination of the relation", async () => {
                await books().createMany(
                    [150, 200, 250].map(pages => ({ title: `Extra ${pages}`, pages, author: undefined })),
                );
                const ana = await authors().findOneOrThrow({ name: "Ana" });
                await books().updateMany({ title: { startsWith: "Extra" } }, { author: ana.id as any });

                const { authorRepository } = createRepositories(active);
                const result = await authorRepository.findOne(
                    { name: "Ana" },
                    {
                        relations: { books: true },
                        relationsOptions: {
                            // "beta" (300) would be the first one if it wasn't soft-deleted
                            books: {
                                where: { pages: { gt: 100 } },
                                order: { pages: "desc" },
                                pagination: { limit: 2 },
                            },
                        },
                    },
                );

                expect((result!.books as Book[]).map(b => b.title)).toEqual(["Extra 250", "Extra 200"]);
            });

            it("should apply the relationsConfig of the related repository to a nested relation", async () => {
                const { bookRepository } = createRepositories({ author: active.author });

                const alpha = await bookRepository.findOne(
                    { title: "Alpha" },
                    { relations: { author: { books: true } } },
                );

                expect(alpha!.author!.name).toBe("Ana");
                expect(loadedTitles(alpha!.author!)).toEqual(["Alpha"]);
            });

            it("should not unlink a hidden to-one relation when the loaded record is saved", async () => {
                const { bookRepository } = createRepositories(active);

                const gamma = await bookRepository.findOne({ title: "Gamma" }, { relations: { author: true } });
                expect(gamma!.author ?? null).toBeNull();

                gamma!.pages = 51;
                await bookRepository.save(gamma!);

                expect((await books().findOneOrThrow({ title: "Gamma" })).pages).toBe(51);
                expect(await authorNameOf("Gamma")).toBe("Bob");
            });

            it("should unlink the hidden records when a list is saved by another EntityManager", async () => {
                const ana = (await createRepositories(active).authorRepository.findOne(
                    { name: "Ana" },
                    { relations: { books: true } },
                ))!;
                const [alpha] = ana.books as unknown as Book[];

                await createRepositories(active).authorRepository.save({
                    id: ana.id,
                    books: [{ id: alpha!.id }],
                } as any);

                expect(await authorNameOf("Alpha")).toBe("Ana");
                expect(await authorNameOf("beta")).toBeUndefined();
            });

            it("should keep the hidden records of a list merged with mergeCollection", async () => {
                const ana = (await createRepositories(active).authorRepository.findOne(
                    { name: "Ana" },
                    { relations: { books: true } },
                ))!;
                const [alpha] = ana.books as unknown as Book[];

                const { authorRepository } = createRepositories(active);
                const merged = await authorRepository.combine(
                    ana.id,
                    { name: "Ana Maria", books: [{ id: alpha!.id, title: "Alpha 2" }] } as any,
                    {
                        relations: { books: true },
                        mergeConfig: {
                            fields: { books: { strategy: "custom", customFn: mergeCollection({ pk: "id" }) } },
                        } as any,
                    },
                );
                await authorRepository.save(merged!);

                expect(await authorNameOf("Alpha 2")).toBe("Ana Maria");
                expect(await authorNameOf("beta")).toBe("Ana Maria");
            });

            it("should only unlink the item removed from a list loaded with see 'all'", async () => {
                const { authorRepository } = createRepositories(active);
                const ana = (await authorRepository.findOne({ name: "Ana" }, loadBooks("all")))!;
                const collection = ana.books as unknown as Collection<Book>;

                collection.remove(collection.getItems().find(b => b.title === "Alpha")!);
                await authorRepository.save(ana);

                expect(await authorNameOf("Alpha")).toBeUndefined();
                expect(await authorNameOf("beta")).toBe("Ana");
            });

            it("should not unlink the hidden records of a to-many relation when the loaded record is saved", async () => {
                const { authorRepository } = createRepositories(active);

                const ana = await authorRepository.findOne({ name: "Ana" }, { relations: { books: true } });
                expect(loadedTitles(ana)).toEqual(["Alpha"]);

                ana!.name = "Ana Maria";
                await authorRepository.save(ana!);

                expect(await authorNameOf("Alpha")).toBe("Ana Maria");
                expect(await authorNameOf("beta")).toBe("Ana Maria");
            });

            it("should load the hidden records in merge() unless applyOnMerge is on", async () => {
                const merge = async (applyOnMerge?: boolean) => {
                    const { authorRepository } = createRepositories({
                        author: { books: { see: "active", applyOnMerge } },
                    });

                    return loadedTitles(
                        await authorRepository.merge({ name: "Ana" }, { name: "x" }, { relations: { books: true } }),
                    );
                };

                expect(await merge()).toEqual(["Alpha", "beta"]);
                expect(await merge(true)).toEqual(["Alpha"]);
            });

            it("should need refresh to change what a relation already loaded by the EntityManager shows", async () => {
                const { authorRepository } = createRepositories();
                const load = async (see: SeeMode, refresh?: boolean) =>
                    loadedTitles(
                        await authorRepository.findOne(
                            { name: "Ana" },
                            { ...loadBooks(see), adapterOptions: { refresh } },
                        ),
                    );

                expect(await load("all")).toEqual(["Alpha", "beta"]);
                expect(await load("active")).toEqual(["Alpha", "beta"]);
                expect(await load("active", true)).toEqual(["Alpha"]);
            });
        });

        describe("writes", () => {
            it("should create a record and return it with its generated id and defaults", async () => {
                const created = await books().create({ title: "New", pages: 7 });

                expect(created.id).toEqual(expect.any(Number));
                expect(created.published).toBe(false);
                expect(created.publishedAt ?? null).toBeNull();
                expect(await books().count()).toBe(7);
            });

            it("should round-trip booleans, dates, unicode and null", async () => {
                const created = await books().create({
                    title: "Ação ✓ 日本語 😀",
                    pages: 2_000_000_000,
                    published: true,
                    publishedAt: PUBLISHED_AT,
                });
                const found = await books().findOneOrThrow({ id: created.id });

                expect(found.title).toBe("Ação ✓ 日本語 😀");
                expect(found.pages).toBe(2_000_000_000);
                expect(found.published).toBe(true);
                expect(found.publishedAt).toBeInstanceOf(Date);

                if (capabilities.dateMilliseconds) {
                    expect(found.publishedAt!.toISOString()).toBe(PUBLISHED_AT.toISOString());
                } else {
                    expect(Math.abs(found.publishedAt!.getTime() - PUBLISHED_AT.getTime())).toBeLessThan(1000);
                }
            });

            it("should update one record found by the where", async () => {
                const updated = await books().update({ title: { startsWith: "Gam" } }, { pages: 51 });

                expect(updated.pages).toBe(51);
                expect((await books().findOneOrThrow({ title: "Gamma" })).pages).toBe(51);
            });

            it("should throw NOT_FOUND when updating or deleting nothing", async () => {
                expect(await codeOf(books().update({ title: "nope" }, { pages: 1 }))).toBe(AdapterErrorCode.NOT_FOUND);
                expect(await codeOf(books().delete({ title: "nope" }))).toBe(AdapterErrorCode.NOT_FOUND);
            });

            it("should delete one record found by the where", async () => {
                const deleted = await books().delete({ pages: { gt: 200 } });

                expect(deleted.title).toBe("beta");
                expect(await books().count()).toBe(5);
            });

            it("should save (insert and update) and saveMany", async () => {
                const inserted = await books().save({ title: "Saved", pages: 1 });
                const updated = await books().save({ id: inserted.id, title: "Saved 2", pages: 2 });

                expect(updated.id).toBe(inserted.id);
                expect(updated.title).toBe("Saved 2");

                const many = await books().saveMany([
                    { title: "M1", pages: 1 },
                    { id: inserted.id, title: "Saved 3", pages: 3 },
                ]);

                expect(many).toHaveLength(2);
                expect(await books().count()).toBe(8);
                expect((await books().findOneOrThrow({ id: inserted.id })).title).toBe("Saved 3");
            });

            it("should upsert using the where", async () => {
                expect(
                    (await books().upsert({ title: "Gamma" }, { title: "Gamma", pages: 1 }, { pages: 60 })).pages,
                ).toBe(60);
                expect((await books().upsert({ title: "New" }, { title: "New", pages: 1 }, { pages: 2 })).pages).toBe(
                    1,
                );
                expect(await books().count()).toBe(7);
            });
        });

        describe("bulk writes", () => {
            it("should createMany", async () => {
                expect(
                    await books().createMany([
                        { title: "B1", pages: 1 },
                        { title: "B2", pages: 2 },
                    ]),
                ).toEqual(2);
                expect(await books().count()).toBe(8);
            });

            it("should createManyReturning the inserted records", async () => {
                const result = await books().createManyReturning([
                    { title: "B1", pages: 1 },
                    { title: "B2", pages: 2 },
                ]);

                expect(titlesOf(result)).toEqual(["B1", "B2"]);
                expect(result.every(b => typeof b.id === "number")).toBe(true);
            });

            describe("rows with different columns", () => {
                const rowsWithDifferentKeys = async () => {
                    const ana = await authors().findOneOrThrow({ name: "Ana" });

                    // The first row has the fewest keys, which is what used to lose values on Oracle. Only nullable columns
                    // vary: SQLite has no DEFAULT in `VALUES`, so a missing NOT NULL column would become NULL there.
                    return [
                        { title: "H1", pages: 1 },
                        { title: "H2", pages: 2, author: ana.id as any },
                        { title: "H3", pages: 3, publishedAt: PUBLISHED_AT },
                    ];
                };

                const expectEveryValueSaved = async () => {
                    const saved = await books().findMany(
                        { title: { startsWith: "H" } },
                        { order: { pages: "asc" }, relations: { author: true } },
                    );

                    expect(saved.map(b => b.author?.name ?? null)).toEqual([null, "Ana", null]);
                    expect(saved.map(b => b.publishedAt != null)).toEqual([false, false, true]);
                };

                it("should keep every value with createMany", async () => {
                    expect(await books().createMany(await rowsWithDifferentKeys())).toEqual(3);

                    await expectEveryValueSaved();
                });

                it("should keep every value with createManyReturning", async () => {
                    expect(await books().createManyReturning(await rowsWithDifferentKeys())).toHaveLength(3);

                    await expectEveryValueSaved();
                });
            });

            it.skipIf(!capabilities.insertIgnore)(
                "should skip the conflicts with createMany ignoreConflicts",
                async () => {
                    const result = await authors().createMany([{ name: "Ana" }, { name: "Dan" }], {
                        ignoreConflicts: true,
                    });

                    expect(result).toEqual(1);
                    expect(namesOf(await authors().findMany())).toEqual(["Ana", "Bob", "Cy", "Dan"]);
                },
            );

            it.skipIf(!capabilities.returning || !capabilities.insertIgnore)(
                "should return only the inserted records with createManyReturning ignoreConflicts",
                async () => {
                    const result = await authors().createManyReturning([{ name: "Ana" }, { name: "Dan" }], {
                        ignoreConflicts: true,
                    });

                    expect(namesOf(result)).toEqual(["Dan"]);
                },
            );

            it.skipIf(capabilities.returning)(
                "should reject createManyReturning ignoreConflicts with NOT_SUPPORTED",
                async () => {
                    expect(
                        await codeOf(authors().createManyReturning([{ name: "Dan" }], { ignoreConflicts: true })),
                    ).toBe(AdapterErrorCode.NOT_SUPPORTED);
                },
            );

            it("should updateMany, deleteMany and report the counts", async () => {
                expect(await books().updateMany({ pages: { lt: 25 } }, { pages: 1 })).toEqual(2);
                expect(await books().updateMany({ title: "nope" }, { pages: 1 })).toEqual(0);

                // With `ignoreCase`, alone and with a relation filter: an UPDATE/DELETE has no table alias
                const alpha = { title: { contains: "ALPHA", ignoreCase: true } };

                expect(await books().updateMany(alpha, { pages: 2 })).toEqual(1);
                expect(await books().incrementMany("pages", 1, alpha)).toEqual(1);
                expect(await books().deleteMany({ ...alpha, author: { _with: { name: "Bob" } } })).toEqual(0);
                expect(await books().deleteMany({ ...alpha, author: { _with: { name: "Ana" } } })).toEqual(1);
                expect(await books().deleteMany({ pages: 1 })).toEqual(2);
                expect(await books().count()).toBe(3);
            });

            it("should updateMany and deleteMany with a where on a to-many relation", async () => {
                const update = (where: any) => authors().updateMany(where, { deletedAt: new Date() });

                expect(await update({ books: { _some: { pages: 300 } } })).toBe(1);
                expect(await update({ books: { _none: {} } })).toBe(1);
                expect(await update({ OR: [{ books: { _every: { title: "Gamma" } } }] })).toBe(2);
                expect(await update({ books: { _some: { id: { in: [] } } } })).toBe(0);
                expect(await update({ books: { _none: { OR: [] } } })).toBe(3);
                expect(await update({ books: { _some: {} }, NOT: { books: { _every: {} } } })).toBe(0);
                expect(
                    await books().updateMany(
                        { author: { _with: { books: { _some: { title: "beta" } } } } },
                        { pages: 7 },
                    ),
                ).toBe(2);
                expect(await authors().deleteMany({ books: { _none: { pages: { gt: 0 } } } })).toBe(1);
            });

            it("should updateMany and deleteMany without case, also inside and beside a relation", async () => {
                const alpha = { title: { equals: "ALPHA", ignoreCase: true } };
                const ana = { name: { startsWith: "AN", ignoreCase: true } };
                const update = (where: any) => books().updateMany(where, { pages: 7 });

                expect(await update({ NOT: alpha })).toBe(5);
                expect(await update({ OR: [alpha, { title: "beta" }] })).toBe(2);
                expect(await update({ ...alpha, author: { _with: ana } })).toBe(1);
                expect(await update({ ...alpha, author: { _with: {} } })).toBe(1);
                expect(await update({ author: { _without: ana } })).toBe(4);
                expect(await authors().updateMany({ ...ana, books: { _some: alpha } }, { deletedAt: new Date() })).toBe(
                    1,
                );
                expect(
                    await books().deleteMany({ ...alpha, author: { _with: { ...ana, books: { _some: alpha } } } }),
                ).toBe(1);
            });

            it("should updateMany and deleteMany with a where on a relation", async () => {
                expect(await books().updateMany({ author: { _with: { name: "Bob" } } }, { pages: 1 })).toEqual(1);
                expect(await books().deleteMany({ author: { _with: { name: "Bob" } } })).toEqual(1);
            });

            it("should updateManyReturning the matching records", async () => {
                const result = await books().updateManyReturning({ title: { startsWith: "Sale" } }, { pages: 1 });

                expect(titlesOf(result)).toEqual(["Sale 100% off", "Sale 1000 off"]);
                expect(result.every(b => b.pages === 1)).toBe(true);
                expect(await books().updateManyReturning({ title: "nope" }, { pages: 1 })).toEqual([]);
            });

            it("should deleteManyReturning the matching records", async () => {
                const result = await books().deleteManyReturning({ pages: { lte: 20 } });

                expect(titlesOf(result)).toEqual(["Orphan", "Sale 100% off"]);
                expect(await books().count()).toBe(4);
            });

            it("should work with the default and the NONE lock modes", async () => {
                expect(await books().updateManyReturning({ title: "Gamma" }, { pages: 51 })).toHaveLength(1);
                expect(
                    await books({ manyReturningLockMode: LockMode.NONE }).deleteManyReturning({ title: "Gamma" }),
                ).toHaveLength(1);
            });

            it.skipIf(!capabilities.rowLockVariants)("should work with NOWAIT and SKIP LOCKED lock modes", async () => {
                expect(
                    await books({ manyReturningLockMode: LockMode.PESSIMISTIC_WRITE_OR_FAIL }).updateManyReturning(
                        { title: "Gamma" },
                        { pages: 52 },
                    ),
                ).toHaveLength(1);
                expect(
                    await books({ manyReturningLockMode: LockMode.PESSIMISTIC_PARTIAL_WRITE }).deleteManyReturning({
                        title: "Gamma",
                    }),
                ).toHaveLength(1);
            });
        });

        describe("atomic updates", () => {
            it("should increment, decrement, multiply and divide one record", async () => {
                const gamma = { title: "Gamma" };

                expect((await books().incrementOne("pages", 5, gamma)).pages).toBe(55);
                expect((await books().decrementOne("pages", 5, gamma)).pages).toBe(50);
                expect((await books().multiplyOne("pages", 2, gamma)).pages).toBe(100);
                expect((await books().divideOne("pages", 4, gamma)).pages).toBe(25);
            });

            it("should apply the operations to many records", async () => {
                const sale = { title: { startsWith: "Sale" } };

                expect(await books().incrementMany("pages", 1, sale)).toEqual(2);
                expect(await books().decrementMany("pages", 1, sale)).toEqual(2);
                expect(await books().multiplyMany("pages", 2, sale)).toEqual(2);
                expect(await books().divideMany("pages", 2, sale)).toEqual(2);
                expect((await books().findMany(sale)).map(b => b.pages).sort((a, b) => a - b)).toEqual([20, 30]);
            });

            it("should apply the operations to many records returning them", async () => {
                const sale = { title: { startsWith: "Sale" } };
                const pagesOf = (result: Book[]) => result.map(b => b.pages).sort((a, b) => a - b);

                const incremented = await books().incrementManyReturning("pages", 10, sale);

                expect(titlesOf(incremented)).toEqual(["Sale 100% off", "Sale 1000 off"]);
                expect(pagesOf(incremented)).toEqual([30, 40]);
                expect(pagesOf(await books().decrementManyReturning("pages", 10, sale))).toEqual([20, 30]);
                expect(pagesOf(await books().multiplyManyReturning("pages", 2, sale))).toEqual([40, 60]);
                expect(pagesOf(await books().divideManyReturning("pages", 2, sale))).toEqual([20, 30]);
                expect(pagesOf(await books().findMany(sale))).toEqual([20, 30]);
            });

            it("should return [] from the numeric *ManyReturning when nothing matches", async () => {
                const nope = { title: "nope" };

                expect(await books().incrementManyReturning("pages", 1, nope)).toEqual([]);
                expect(await books().decrementManyReturning("pages", 1, nope)).toEqual([]);
                expect(await books().multiplyManyReturning("pages", 2, nope)).toEqual([]);
                expect(await books().divideManyReturning("pages", 2, nope)).toEqual([]);
            });

            it("should throw NOT_FOUND on a missing record", async () => {
                expect(await codeOf(books().incrementOne("pages", 1, { title: "nope" }))).toBe(
                    AdapterErrorCode.NOT_FOUND,
                );
            });
        });

        describe("aggregations", () => {
            it("should aggregate with and without where", async () => {
                expect(await books().sum("pages")).toBe(510);
                expect(await books().sum("pages", { pages: { gt: 50 } })).toBe(400);
                expect(await books().sum("pages", { author: { _with: { name: "Ana" } } })).toBe(400);
                expect(await books().max("pages", { title: { startsWith: "Sale" } })).toBe(30);
                expect(await books().min("pages")).toBe(10);
                expect(await books().average("pages")).toBeCloseTo(85, 5);
            });

            it("should return null when nothing matches", async () => {
                expect(await books().min("pages", { title: "nope" })).toBeNull();
                expect(await books().sum("pages", { title: "nope" })).toBeNull();
            });
        });

        describe("raw queries", () => {
            it("should run a select with args", async () => {
                const rows = await books().query<{ title: string }[]>(
                    `select ${quote("title")} from ${quote("book")} where ${quote("pages")} = ?`,
                    { args: [50] },
                );

                expect(rows).toEqual([{ title: "Gamma" }]);
            });

            it("should escape the values (no SQL injection through args)", async () => {
                const rows = await books().query<unknown[]>(
                    `select ${quote("id")} from ${quote("book")} where ${quote("title")} = ?`,
                    { args: ["x' or '1'='1"] },
                );

                expect(rows).toEqual([]);
            });

            it("should return the affected rows of a modifying query", async () => {
                const affected = await books().query<number>(
                    `update ${quote("book")} set ${quote("pages")} = ? where ${quote("pages")} < ?`,
                    { args: [1, 25], modifying: true },
                );

                expect(affected).toBe(2);
            });
        });

        describe("transactions", () => {
            it("should commit what is written inside runInTransaction", async () => {
                await books().runInTransaction(async tx => {
                    await books().create({ title: "In tx", pages: 1 }, { db: tx });
                    await books().create({ title: "In tx 2", pages: 1 }, { db: tx });
                });

                expect(await books().count()).toBe(8);
            });

            it("should roll back and rethrow an error thrown by the user, untouched", async () => {
                class DomainError extends Error {}
                const original = new DomainError("business rule");

                const error = await catchError(
                    books().runInTransaction(async tx => {
                        await books().create({ title: "In tx", pages: 1 }, { db: tx });

                        throw original;
                    }),
                );

                expect(error).toBe(original);
                expect(await books().count()).toBe(6);
            });

            it("should roll back and map a database error raised inside the transaction", async () => {
                const code = await codeOf(
                    books().runInTransaction(async tx => {
                        await books().create({ title: "In tx", pages: 1 }, { db: tx });
                        await authors().create({ name: "Ana" }, { db: tx });
                    }),
                );

                expect(code).toBe(AdapterErrorCode.UNIQUE_CONSTRAINT_VIOLATION);
                expect(await books().count()).toBe(6);
            });

            it("should return the value of the callback", async () => {
                expect(await books().runInTransaction(async tx => await books().count(undefined, { db: tx }))).toBe(6);
            });

            it.skipIf(!capabilities.isolatedReadsDuringTransaction)(
                "should not show uncommitted writes to a read outside of the transaction",
                async () => {
                    await books().runInTransaction(async tx => {
                        await books().create({ title: "Uncommitted", pages: 1 }, { db: tx });

                        expect(await books().count()).toBe(6);
                        expect(await books().count(undefined, { db: tx })).toBe(7);
                    });

                    expect(await books().count()).toBe(7);
                },
            );

            it("should reuse the transaction given in db for nested adapter calls", async () => {
                await books().runInTransaction(async tx => {
                    await books().saveMany(
                        [
                            { title: "N1", pages: 1 },
                            { title: "N2", pages: 2 },
                        ],
                        { db: tx },
                    );
                    await books().deleteMany({ title: { startsWith: "N" } }, { db: tx });
                });

                expect(await books().count()).toBe(6);
            });

            it("should open a nested transaction (save point) when db is already a transaction", async () => {
                await books().runInTransaction(async tx => {
                    await books().create({ title: "Outer", pages: 1 }, { db: tx });

                    await books().runInTransaction(
                        async inner => {
                            expect(inner.getTransactionContext()).not.toBe(tx.getTransactionContext());

                            await books().create({ title: "Inner", pages: 1 }, { db: inner });
                        },
                        { db: tx },
                    );
                });

                expect(await books().count()).toBe(8);
            });

            it("should roll back only the nested transaction when its error is handled by the outer one", async () => {
                await books().runInTransaction(async tx => {
                    await books().create({ title: "Outer", pages: 1 }, { db: tx });

                    const code = await codeOf(
                        books().runInTransaction(
                            async inner => {
                                await books().create({ title: "Inner", pages: 1 }, { db: inner });
                                await authors().create({ name: "Ana" }, { db: inner });
                            },
                            { db: tx },
                        ),
                    );

                    expect(code).toBe(AdapterErrorCode.UNIQUE_CONSTRAINT_VIOLATION);

                    // The outer transaction is still usable after the save point was rolled back.
                    await books().create({ title: "After", pages: 1 }, { db: tx });
                });

                expect(await books().count()).toBe(8);
                expect(await books().count({ title: "Inner" })).toBe(0);
            });

            it("should roll back everything when the error of the nested transaction reaches the outer one", async () => {
                const code = await codeOf(
                    books().runInTransaction(async tx => {
                        await books().create({ title: "Outer", pages: 1 }, { db: tx });
                        await books().runInTransaction(
                            async inner => {
                                await authors().create({ name: "Ana" }, { db: inner });
                            },
                            { db: tx },
                        );
                    }),
                );

                expect(code).toBe(AdapterErrorCode.UNIQUE_CONSTRAINT_VIOLATION);
                expect(await books().count()).toBe(6);
            });

            it("should roll back a finished nested transaction when the outer one fails afterwards", async () => {
                class DomainError extends Error {}

                const error = await catchError(
                    books().runInTransaction(async tx => {
                        await books().runInTransaction(
                            async inner => {
                                await books().create({ title: "Inner", pages: 1 }, { db: inner });
                            },
                            { db: tx },
                        );

                        throw new DomainError("business rule");
                    }),
                );

                expect(error).toBeInstanceOf(DomainError);
                expect(await books().count()).toBe(6);
            });

            it("should support several levels of nesting", async () => {
                await books().runInTransaction(async tx1 => {
                    await books().create({ title: "L1", pages: 1 }, { db: tx1 });

                    await books().runInTransaction(
                        async tx2 => {
                            await books().create({ title: "L2", pages: 1 }, { db: tx2 });

                            await codeOf(
                                books().runInTransaction(
                                    async tx3 => {
                                        await books().create({ title: "L3", pages: 1 }, { db: tx3 });
                                        await authors().create({ name: "Ana" }, { db: tx3 });
                                    },
                                    { db: tx2 },
                                ),
                            );
                        },
                        { db: tx1 },
                    );
                });

                expect(await books().count()).toBe(8);
                expect(await books().count({ title: "L3" })).toBe(0);
            });

            it("should let the methods that open their own transaction join a nested one", async () => {
                await books().runInTransaction(async tx => {
                    await books().runInTransaction(
                        async inner => {
                            await books().saveMany(
                                [
                                    { title: "S1", pages: 1 },
                                    { title: "S2", pages: 2 },
                                ],
                                { db: inner },
                            );
                        },
                        { db: tx },
                    );

                    expect(await books().count({ title: { in: ["S1", "S2"] } }, { db: tx })).toBe(2);
                });
            });

            it("should open a nested transaction through the static execInTransaction", async () => {
                await books().runInTransaction(async tx => {
                    await VSRepoMikroOrmAdapter.execInTransaction(tx, async inner => {
                        await books().create({ title: "Static nested", pages: 1 }, { db: inner });
                    });

                    await VSRepoMikroOrmAdapter.execInTransaction(tx, async inner => {
                        await authors().create({ name: "Ana" }, { db: inner });
                    }).catch(() => undefined);
                });

                expect(await books().count()).toBe(7);
            });

            // A database with a single connection (or whose reads block on the writer's locks) can't run a query
            // outside an open transaction until it ends, so these need `isolatedReadsDuringTransaction`.
            describe.skipIf(!capabilities.isolatedReadsDuringTransaction)("detachDbClient", () => {
                const detach = (db: SqlEntityManager) => VSRepoMikroOrmAdapter.detachDbClient(db);

                for (const source of ["root", "transaction"] as const) {
                    describe(`from the ${source} EntityManager`, () => {
                        const detachFrom = (tx: SqlEntityManager) => detach(source === "root" ? orm.em : tx);

                        it("should not see the uncommitted writes of the active transaction", async () => {
                            await books().runInTransaction(async tx => {
                                await books().create({ title: "Uncommitted", pages: 1 }, { db: tx });

                                expect(await books().count(undefined, { db: detachFrom(tx) })).toBe(6);
                            });
                        });

                        it("should keep its writes when the active transaction rolls back", async () => {
                            class DomainError extends Error {}

                            const error = await catchError(
                                books().runInTransaction(async tx => {
                                    await books().create({ title: "Rolled back", pages: 1 }, { db: tx });
                                    await books().create({ title: "Detached", pages: 1 }, { db: detachFrom(tx) });

                                    throw new DomainError("business rule");
                                }),
                            );

                            expect(error).toBeInstanceOf(DomainError);
                            expect(await books().count({ title: "Detached" })).toBe(1);
                            expect(await books().count({ title: "Rolled back" })).toBe(0);
                        });

                        it("should open a new, independent transaction through execInTransaction", async () => {
                            class DomainError extends Error {}

                            const error = await catchError(
                                books().runInTransaction(async tx => {
                                    await books().create({ title: "Rolled back", pages: 1 }, { db: tx });

                                    await VSRepoMikroOrmAdapter.execInTransaction(detachFrom(tx), async inner => {
                                        expect(inner.isInTransaction()).toBe(true);
                                        expect(inner.getTransactionContext()).not.toBe(tx.getTransactionContext());
                                        // a save point would see the write of the outer transaction
                                        expect(await books().count(undefined, { db: inner })).toBe(6);

                                        await books().create({ title: "Independent", pages: 1 }, { db: inner });
                                    });

                                    throw new DomainError("business rule");
                                }),
                            );

                            expect(error).toBeInstanceOf(DomainError);
                            expect(await books().count({ title: "Independent" })).toBe(1);
                            expect(await books().count({ title: "Rolled back" })).toBe(0);
                        });

                        it("should leave the active transaction untouched when the independent one fails", async () => {
                            await books().runInTransaction(async tx => {
                                await books().create({ title: "Outer", pages: 1 }, { db: tx });

                                await codeOf(
                                    VSRepoMikroOrmAdapter.execInTransaction(detachFrom(tx), async inner => {
                                        await books().create({ title: "Independent", pages: 1 }, { db: inner });
                                        await authors().create({ name: "Ana" }, { db: inner });
                                    }),
                                );

                                expect(await books().count(undefined, { db: tx })).toBe(7);
                            });

                            expect(await books().count({ title: "Outer" })).toBe(1);
                            expect(await books().count({ title: "Independent" })).toBe(0);
                        });
                    });
                }
            });

            it.skipIf(capabilities.isolationLevels.length === 0)(
                "should ignore the isolation level of a nested transaction",
                async () => {
                    const [level] = capabilities.isolationLevels;
                    const count = await books().runInTransaction(
                        async tx =>
                            await books().runInTransaction(
                                async inner => await books().count(undefined, { db: inner }),
                                {
                                    db: tx,
                                    isolationLevel: level,
                                },
                            ),
                    );

                    expect(count).toBe(6);
                },
            );

            it.each(capabilities.isolationLevels)("should accept the %s isolation level", async level => {
                const count = await books().runInTransaction(async tx => await books().count(undefined, { db: tx }), {
                    isolationLevel: level,
                });

                expect(count).toBe(6);
            });

            it.skipIf(!capabilities.transactionTimeout)(
                "should abort the transaction when timeoutMs is exceeded",
                async () => {
                    const code = await codeOf(
                        books().runInTransaction(
                            async tx => {
                                await new Promise(resolve => setTimeout(resolve, 200));
                                await books().create({ title: "Too late", pages: 1 }, { db: tx });
                            },
                            { timeoutMs: 20 },
                        ),
                    );

                    expect(code).toBe(AdapterErrorCode.TIMEOUT);
                    expect(await books().count()).toBe(6);
                },
            );

            it("should run the static execInTransaction", async () => {
                const count = await VSRepoMikroOrmAdapter.execInTransaction(orm.em.fork(), async tx => {
                    await books().create({ title: "Static", pages: 1 }, { db: tx });

                    return await books().count(undefined, { db: tx });
                });

                expect(count).toBe(7);
            });

            it.skipIf(!capabilities.deadlockDetection)("should map a deadlock to DEADLOCK", async () => {
                const [ana, bob] = await authors().findMany(undefined, { order: { name: "asc" } });
                const lock = (tx: SqlEntityManager, id: number) =>
                    authors().update({ id }, { name: `locked-${id}` }, { db: tx });
                const pause = () => new Promise(resolve => setTimeout(resolve, 300));

                const results = await Promise.allSettled([
                    books().runInTransaction(async tx => {
                        await lock(tx, ana!.id);
                        await pause();
                        await lock(tx, bob!.id);
                    }),
                    books().runInTransaction(async tx => {
                        await lock(tx, bob!.id);
                        await pause();
                        await lock(tx, ana!.id);
                    }),
                ]);

                const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");

                expect(rejected).toHaveLength(1);
                expect(rejected[0]!.reason).toBeInstanceOf(VSRepoAdapterError);
                expect(rejected[0]!.reason.code).toBe(AdapterErrorCode.DEADLOCK);
            });
        });

        describe("error mapping", () => {
            it("should map a duplicated unique value to UNIQUE_CONSTRAINT_VIOLATION", async () => {
                expect(await codeOf(authors().create({ name: "Ana" }))).toBe(
                    AdapterErrorCode.UNIQUE_CONSTRAINT_VIOLATION,
                );
                expect(await codeOf(authors().createMany([{ name: "Ana" }]))).toBe(
                    AdapterErrorCode.UNIQUE_CONSTRAINT_VIOLATION,
                );
                expect(await codeOf(authors().update({ name: "Bob" }, { name: "Ana" }))).toBe(
                    AdapterErrorCode.UNIQUE_CONSTRAINT_VIOLATION,
                );
            });

            it("should map a missing required value to NOT_NULL_VIOLATION", async () => {
                expect(await codeOf(books().createMany([{ pages: 1 } as any]))).toBe(
                    AdapterErrorCode.NOT_NULL_VIOLATION,
                );
            });

            it("should map a required value updated to null to NOT_NULL_VIOLATION", async () => {
                expect(await codeOf(books().updateMany({ title: "Gamma" }, { title: null as any }))).toBe(
                    AdapterErrorCode.NOT_NULL_VIOLATION,
                );
            });

            // SQLite ignores the length of the column.
            it.skipIf(config.provider === "sqlite")(
                "should map a text longer than the column to VALUE_TOO_LONG",
                async () => {
                    expect(await codeOf(books().updateMany({ title: "Gamma" }, { title: "x".repeat(201) }))).toBe(
                        AdapterErrorCode.VALUE_TOO_LONG,
                    );
                },
            );

            it.skipIf(!capabilities.rowLockVariants || !capabilities.isolatedReadsDuringTransaction)(
                "should map a NOWAIT on a locked row to LOCK_TIMEOUT",
                async () => {
                    const read = (tx: SqlEntityManager, lockMode: LockMode) =>
                        books().findMany({ title: "Gamma" }, { db: tx, adapterOptions: { lockMode } });

                    const code = await books().runInTransaction(async tx => {
                        await read(tx, LockMode.PESSIMISTIC_WRITE);

                        return await codeOf(
                            books().runInTransaction(async other => read(other, LockMode.PESSIMISTIC_WRITE_OR_FAIL)),
                        );
                    });

                    expect(code).toBe(AdapterErrorCode.LOCK_TIMEOUT);
                },
            );

            it("should map a dangling foreign key to FOREIGN_KEY_VIOLATION", async () => {
                expect(
                    await codeOf(books().createMany([{ title: "Dangling", pages: 1, author: 999_999 as any }])),
                ).toBe(AdapterErrorCode.FOREIGN_KEY_VIOLATION);
            });

            it("should map the update to a dangling foreign key to FOREIGN_KEY_VIOLATION", async () => {
                expect(await codeOf(books().update({ title: "Gamma" }, { author: 999_999 as any }))).toBe(
                    AdapterErrorCode.FOREIGN_KEY_VIOLATION,
                );
            });

            it("should map an unknown table to TABLE_OR_COLUMN_NOT_FOUND", async () => {
                expect(await codeOf(books().query(`select * from ${quote("table_that_does_not_exist")}`))).toBe(
                    AdapterErrorCode.TABLE_OR_COLUMN_NOT_FOUND,
                );
            });

            it("should map an unknown column to TABLE_OR_COLUMN_NOT_FOUND", async () => {
                expect(
                    await codeOf(books().query(`select ${quote("column_that_does_not_exist")} from ${quote("book")}`)),
                ).toBe(AdapterErrorCode.TABLE_OR_COLUMN_NOT_FOUND);
            });

            it("should map a syntax error to INVALID_QUERY", async () => {
                // Not `selec ...`: T-SQL reads a statement that starts with an identifier as an `EXEC` of a procedure
                // (error 2812, "could not find stored procedure"), and SQL Server only reports a bare token like `)` as
                // a syntax error (102) instead of "near the keyword" (156).
                expect(await codeOf(books().query("select )"))).toBe(AdapterErrorCode.INVALID_QUERY);
            });

            it("should keep the original driver error in originalError", async () => {
                const error = await catchError(authors().create({ name: "Ana" }));

                expect(error.originalError).toBeInstanceOf(Error);
                expect(error.message).toContain("'create' failed");
            });

            it("should reject an unknown property with FIELD_NOT_FOUND", async () => {
                expect(await codeOf(books().incrementOne("nope" as any, 1, { title: "Gamma" }))).toBe(
                    AdapterErrorCode.FIELD_NOT_FOUND,
                );
            });
        });
    });
}

import { EntitySchema, MikroORM, RawQueryFragment } from "@mikro-orm/sqlite";
import { VSRepoMikroOrmAdapter } from "./mikro-orm.adapter.js";
import { parseMikroOrmWhere } from "./parsers/where.parser.js";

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

beforeAll(async () => {
    orm = await MikroORM.init({ dbName: ":memory:", entities: [AuthorSchema, BookSchema], allowGlobalContext: true });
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

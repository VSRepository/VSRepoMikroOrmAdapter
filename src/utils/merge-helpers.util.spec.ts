import { Collection, EntitySchema, MikroORM, PrimaryKeyProp, type Ref, type ScalarRef, Type } from "@mikro-orm/sqlite";
import { VSRepository } from "vsrepo";
import { VSRepoMikroOrmAdapter } from "../mikro-orm.adapter.js";
import {
    concatCollection,
    mergeCollection,
    mergeReference,
    replaceCollection,
    replaceReference,
    replaceScalarReference,
} from "./merge-helpers.util.js";

class Author {
    id!: number;
    name!: string;
    country?: string | null;
}

class Tag {
    id!: number;
    name!: string;
    books = new Collection<Book>(this);
}

class Book {
    id!: number;
    title!: string;
    author!: Ref<Author>;
    tags = new Collection<Tag>(this);
    notes?: ScalarRef<string>;
}

const AuthorSchema = new EntitySchema<Author>({
    class: Author,
    properties: {
        id: { type: "number", primary: true },
        name: { type: "string" },
        country: { type: "string", nullable: true },
    },
});

const TagSchema = new EntitySchema<Tag>({
    class: Tag,
    properties: {
        id: { type: "number", primary: true },
        name: { type: "string" },
        books: { kind: "m:n", entity: () => Book, mappedBy: "tags" },
    },
});

const BookSchema = new EntitySchema<Book>({
    class: Book,
    properties: {
        id: { type: "number", primary: true },
        title: { type: "string" },
        author: { kind: "m:1", entity: () => Author, ref: true },
        tags: { kind: "m:n", entity: () => Tag, inversedBy: "books" },
        notes: { type: "text", lazy: true, ref: true, nullable: true },
    },
});

class BookRepository extends VSRepository<Book, number> {}

let orm: MikroORM;

const names = (tags: Tag[]) => tags.map(tag => tag.name).sort();

/** Começa com: autor 1 ("Ann", "BR"); tags 1 ("a"), 2 ("b"), 3 ("c"); livro 1 com as tags 1 e 2 e notes "hello". */
async function seed() {
    const em = orm.em.fork();

    const ann = em.create(Author, { id: 1, name: "Ann", country: "BR" });
    em.create(Author, { id: 2, name: "Bob", country: "US" });
    const [a, b] = [em.create(Tag, { id: 1, name: "a" }), em.create(Tag, { id: 2, name: "b" })];
    em.create(Tag, { id: 3, name: "c" });
    const book = em.create(Book, { id: 1, title: "T", author: ann });
    book.tags.add(a, b);
    await em.flush();

    await em.execute("update book set notes = 'hello' where id = 1");
}

/** O estado do livro 1 no banco, lido por um EM novo. */
async function stored() {
    const em = orm.em.fork();
    const book = await em.findOneOrFail(Book, 1, { populate: ["tags", "author"] as never });

    return { title: book.title, author: book.author.unwrap().id, tags: names(book.tags.getItems()) };
}

const repo = () => {
    const em = orm.em.fork();

    return { em, repo: new BookRepository({ adapter: new VSRepoMikroOrmAdapter<Book>(em, { entity: Book }) }) };
};

beforeEach(async () => {
    orm = await MikroORM.init({
        dbName: ":memory:",
        entities: [AuthorSchema, TagSchema, BookSchema],
        allowGlobalContext: true,
    });
    await orm.schema.create();
    await seed();
});

afterEach(async () => {
    await orm.close();
});

describe("mergeCollection", () => {
    it("should merge the matched items, keep the others and add the new ones", async () => {
        const { em, repo: books } = repo();

        const merged = await books.merge(
            { id: 1 },
            { tags: [{ id: 1, name: "A" }, { id: 3 }, { name: "d" }] },
            {
                relations: { tags: true },
                mergeConfig: { fields: { tags: { strategy: "custom", customFn: mergeCollection({ pk: "id" }) } } },
            },
        );

        // `{ id: 3 }` só tem a chave primária: liga o registro que já existe (ainda sem carregar, então sem nome).
        // `{ name: "d" }` cria um novo.
        expect(merged!.tags.getItems().map(tag => tag.name)).toEqual(["A", "b", undefined, "d"]);
        expect(merged!.tags.getItems()[2]!.id).toBe(3);

        await em.flush();

        expect((await stored()).tags).toEqual(["A", "b", "c", "d"]);
    });

    it("should use mergeItem and replace the item with the instance it returns", async () => {
        const { em, repo: books } = repo();
        const replacement = em.create(Tag, { id: 9, name: "z" });

        const merged = await books.merge(
            { id: 1 },
            { tags: [{ id: 2, name: "ignored" }] },
            {
                relations: { tags: true },
                mergeConfig: {
                    fields: {
                        tags: {
                            strategy: "custom",
                            customFn: mergeCollection({ pk: "id", mergeItem: () => replacement }),
                        },
                    },
                },
            },
        );

        expect(names(merged!.tags.getItems())).toEqual(["a", "z"]);
    });

    it("should fail with a clear error when the collection is not loaded", async () => {
        const { repo: books } = repo();

        await expect(
            books.merge(
                { id: 1 },
                { tags: [{ id: 1, name: "A" }] },
                { mergeConfig: { fields: { tags: { strategy: "custom", customFn: mergeCollection({ pk: "id" }) } } } },
            ),
        ).rejects.toThrow(/not loaded/);
    });
});

describe("concatCollection", () => {
    const customFn = concatCollection({ deduplicateBy: "name" });
    const mergeConfig = { fields: { tags: { strategy: "custom" as const, customFn } } };

    it("should add the items without removing any, and skip the ones with a repeated deduplicateBy", async () => {
        const { em, repo: books } = repo();

        await books.merge(
            { id: 1 },
            { tags: [{ id: 3 }, { name: "a" }, { name: "e" }] },
            { relations: { tags: true }, mergeConfig },
        );
        await em.flush();

        expect((await stored()).tags).toEqual(["a", "b", "c", "e"]);
    });

    it("should only compare with the loaded items, so it doesn't skip anything without `relations`", async () => {
        const { em, repo: books } = repo();

        await books.merge({ id: 1 }, { tags: [{ name: "a" }] }, { mergeConfig });
        await em.flush();

        expect((await stored()).tags).toEqual(["a", "a", "b"]);
    });
});

describe("replaceCollection", () => {
    it("should replace every item of the collection", async () => {
        const { em, repo: books } = repo();

        await books.merge(
            { id: 1 },
            { tags: [{ id: 3 }] },
            { mergeConfig: { fields: { tags: { strategy: "custom", customFn: replaceCollection() } } } },
        );
        await em.flush();

        expect((await stored()).tags).toEqual(["c"]);
    });
});

describe("mergeReference", () => {
    it("should merge a partial of the same entity into the referenced one", async () => {
        const { em, repo: books } = repo();

        const merged = await books.merge(
            { id: 1 },
            { author: { name: "Ann 2" } },
            {
                relations: { author: true },
                mergeConfig: { fields: { author: { strategy: "custom", customFn: mergeReference() } } },
            },
        );

        expect(merged!.author.unwrap().id).toBe(1);

        await em.flush();

        const author = await orm.em.fork().findOneOrFail(Author, 1);

        expect(author).toMatchObject({ name: "Ann 2", country: "BR" });
    });

    it("should link another existing entity when the partial has only its primary key", async () => {
        const { em, repo: books } = repo();

        await books.merge(
            { id: 1 },
            { author: { id: 2 } },
            { mergeConfig: { fields: { author: { strategy: "custom", customFn: mergeReference() } } } },
        );
        await em.flush();

        expect((await stored()).author).toBe(2);
    });

    it("should replace the reference when the source is an entity", async () => {
        const { em, repo: books } = repo();
        const bob = await em.findOneOrFail(Author, 2);

        await books.merge(
            { id: 1 },
            { author: bob },
            { mergeConfig: { fields: { author: { strategy: "custom", customFn: mergeReference() } } } },
        );
        await em.flush();

        expect((await stored()).author).toBe(2);
    });
});

describe("replaceReference", () => {
    it("should keep the current reference when the source points to the same entity", async () => {
        const { em, repo: books } = repo();

        const merged = await books.merge(
            { id: 1 },
            { author: { id: 1 } },
            {
                relations: { author: true },
                mergeConfig: { fields: { author: { strategy: "custom", customFn: replaceReference() } } },
            },
        );

        expect(merged!.author.unwrap().name).toBe("Ann");

        await em.flush();

        expect((await stored()).author).toBe(1);
    });

    it("should create the entity of a partial that has more than the primary key", async () => {
        const { em, repo: books } = repo();

        await books.merge(
            { id: 1 },
            { author: { id: 7, name: "Cris" } },
            { mergeConfig: { fields: { author: { strategy: "custom", customFn: replaceReference() } } } },
        );
        await em.flush();

        const author = await orm.em.fork().findOneOrFail(Author, 7);

        expect(author.name).toBe("Cris");
        expect((await stored()).author).toBe(7);
    });
});

describe("replaceScalarReference", () => {
    it("should write the value in the existing wrapper instead of overwriting it", async () => {
        const { em, repo: books } = repo();

        const merged = await books.merge(
            { id: 1 },
            { notes: "changed" },
            {
                mergeConfig: { fields: { notes: { strategy: "custom", customFn: replaceScalarReference() } } },
            },
        );

        expect((merged!.notes as ScalarRef<string>).unwrap()).toBe("changed");

        await em.flush();

        const row = await orm.em.fork().execute<{ notes: string }[]>("select notes from book where id = 1");

        expect(row[0]!.notes).toBe("changed");
    });
});

describe("target undefined", () => {
    it.each([
        ["mergeCollection", mergeCollection<Book["tags"]>({ pk: "id" })],
        ["concatCollection", concatCollection<Book["tags"]>()],
        ["replaceCollection", replaceCollection<Book["tags"]>()],
    ])("%s should throw a clear error", (name, customFn) => {
        expect(() => customFn(undefined, [{ id: 1 }])).toThrow(
            `${name}: the current value of the field is not a collection (got undefined).`,
        );
    });

    it.each([
        ["mergeReference", mergeReference<Ref<Author>>],
        ["replaceReference", replaceReference<Ref<Author>>],
    ])("%s should create the reference", (_name, helper) => {
        const em = orm.em.fork();
        const customFn = helper({ create: data => em.create(Author, data as Author) });

        expect(customFn(undefined, { id: 7, name: "Cris" }).unwrap()).toMatchObject({ id: 7, name: "Cris" });
    });

    it("replaceScalarReference should create the wrapper", () => {
        expect(replaceScalarReference<ScalarRef<string>>()(undefined, "new").unwrap()).toBe("new");
    });
});

describe("records that are already loaded", () => {
    const mergeAndFlush = async (data: any, relations: any, fields: Record<string, unknown>) => {
        const { em, repo: books } = repo();
        const mergeConfig = {
            fields: Object.fromEntries(
                Object.entries(fields).map(([field, customFn]) => [field, { strategy: "custom", customFn }]),
            ),
        };

        const merged = await books.merge({ id: 1 }, data, { relations, mergeConfig } as any);
        await em.flush();

        return merged!;
    };
    const storedRow = async (table: string, id: number) =>
        (await orm.em.fork().execute(`select * from ${table} where id = ${id}`))[0];

    it.each([
        ["replaceCollection", replaceCollection(), ["A", "b"]],
        ["concatCollection", concatCollection(), ["A", "b"]],
        ["mergeCollection", mergeCollection({ pk: "id" }), ["A", "b"]],
        ["mergeCollection with another key", mergeCollection({ pk: "name" }), ["A", "b"]],
    ])("%s should write the fields of an item of the collection", async (_, customFn, tags) => {
        await mergeAndFlush({ tags: [{ id: 1, name: "A" }, { id: 2 }] }, { tags: true }, { tags: customFn });

        expect((await stored()).tags).toEqual(tags);
    });

    it("replaceReference should write the fields of the current entity, keeping the others", async () => {
        await mergeAndFlush({ author: { id: 1, name: "Zed" } }, { author: true }, { author: replaceReference() });

        expect(await storedRow("author", 1)).toEqual({ id: 1, name: "Zed", country: "BR" });
    });

    it("replaceReference should write the fields when the current entity is only a reference", async () => {
        await mergeAndFlush({ author: { id: 1, name: "Zed" } }, undefined, { author: replaceReference() });

        expect(await storedRow("author", 1)).toEqual({ id: 1, name: "Zed", country: "BR" });
    });

    it("should ignore undefined fields", async () => {
        const data = { author: { id: 1, name: undefined, country: "PT" } };
        await mergeAndFlush(data, { author: true }, { author: replaceReference() });

        expect(await storedRow("author", 1)).toEqual({ id: 1, name: "Ann", country: "PT" });
    });
});

describe("source that is not loaded", () => {
    const load = async (populate: string[] = []) => {
        const em = orm.em.fork();

        return { em, book: await em.findOneOrFail(Book, 1, { populate: populate as never }) };
    };

    it("replaceCollection should keep the items", async () => {
        const { em, book } = await load(["tags"]);
        const { book: source } = await load();

        replaceCollection()(book.tags, source.tags);
        await em.flush();

        expect((await stored()).tags).toEqual(["a", "b"]);
    });

    it("replaceCollection should refuse a source with pending changes", async () => {
        const { book } = await load(["tags"]);
        const { em: other, book: source } = await load();
        source.tags.add(other.getReference(Tag, 3));

        expect(() => replaceCollection()(book.tags, source.tags)).toThrow(/not loaded/);
    });

    it("replaceCollection should still clear with an empty loaded source", async () => {
        const { em, book } = await load(["tags"]);

        replaceCollection()(book.tags, []);
        await em.flush();

        expect((await stored()).tags).toEqual([]);
    });

    it("replaceScalarReference should keep the value", async () => {
        const { em, book } = await load(["notes"]);
        const { book: source } = await load();

        expect(replaceScalarReference()(book.notes, source.notes)).toBe(book.notes);
        await em.flush();

        expect(await orm.em.fork().execute("select notes from book")).toEqual([{ notes: "hello" }]);
        expect(replaceScalarReference()(undefined, source.notes)).toBeUndefined();
    });
});

describe("primary keys that are not compared with ===", () => {
    class Code {
        constructor(readonly value: string) {}

        toString() {
            return this.value;
        }
    }

    class CodeType extends Type<Code, string> {
        override convertToDatabaseValue(value: any) {
            return value == null ? value : String(value);
        }

        override convertToJSValue(value: any) {
            return value == null || value instanceof Code ? value : new Code(value);
        }

        override getColumnType() {
            return "varchar(20)";
        }

        override compareAsType() {
            return "string";
        }
    }

    class Person {
        id!: number;
        name!: string;
    }

    class Profile {
        [PrimaryKeyProp]?: "person";
        person!: Person;
        bio!: string;
    }

    class Seat {
        [PrimaryKeyProp]?: ["row", "person"];
        row!: number;
        person!: Person;
    }

    class Coded {
        code!: Code;
        name!: string;
        shop?: Shop | null;
    }

    class Day {
        date!: Date;
        name!: string;
        shop?: Shop | null;
    }

    class Shop {
        id!: number;
        profile?: Ref<Profile> | null;
        codes = new Collection<Coded>(this);
        days = new Collection<Day>(this);
        seats = new Collection<Seat>(this);
    }

    const id = { type: "number", primary: true } as const;
    const text = { type: "string" } as const;
    const shop = { kind: "m:1", entity: () => Shop, nullable: true } as const;
    const date = "2026-01-02T00:00:00.000Z";

    let shopOrm: MikroORM;

    const load = async (populate: string[] = []) => {
        const em = shopOrm.em.fork();

        return { em, shop: await em.findOneOrFail(Shop, 1, { populate: populate as never }) };
    };
    const query = (sql: string) => shopOrm.em.fork().execute(sql);

    beforeEach(async () => {
        shopOrm = await MikroORM.init({
            dbName: ":memory:",
            entities: [
                new EntitySchema<Person>({ class: Person, properties: { id, name: text } }),
                new EntitySchema<Profile>({
                    class: Profile,
                    properties: {
                        person: { kind: "1:1", entity: () => Person, primary: true, owner: true },
                        bio: text,
                    },
                }),
                new EntitySchema<Seat>({
                    class: Seat,
                    properties: { row: id, person: { kind: "m:1", entity: () => Person, primary: true } },
                }),
                new EntitySchema<Coded>({
                    class: Coded,
                    properties: { code: { type: CodeType, runtimeType: "Code", primary: true }, name: text, shop },
                }),
                new EntitySchema<Day>({
                    class: Day,
                    properties: { date: { type: "datetime", primary: true }, name: text, shop },
                }),
                new EntitySchema<Shop>({
                    class: Shop,
                    properties: {
                        id,
                        profile: { kind: "m:1", entity: () => Profile, ref: true, nullable: true },
                        codes: { kind: "1:m", entity: () => Coded, mappedBy: "shop" },
                        days: { kind: "1:m", entity: () => Day, mappedBy: "shop" },
                        seats: { kind: "m:n", entity: () => Seat, owner: true },
                    },
                }),
            ],
        });
        await shopOrm.schema.create();

        const em = shopOrm.em.fork();
        const [ann, bob] = [em.create(Person, { id: 1, name: "Ann" }), em.create(Person, { id: 2, name: "Bob" })];
        const profile = em.create(Profile, { person: ann, bio: "ann" });
        em.create(Profile, { person: bob, bio: "bob" });
        em.create(Seat, { row: 1, person: ann });
        const first = em.create(Shop, { id: 1, profile });
        em.create(Coded, { code: new Code("A"), name: "a", shop: first });
        em.create(Day, { date: new Date(date), name: "d", shop: first });
        await em.flush();
    });

    afterEach(async () => {
        await shopOrm.close();
    });

    it("mergeCollection should match a custom type and call mergeItem", async () => {
        const { em, shop } = await load(["codes"]);
        const mergeItem = vi.fn((target: any, source: any) => Object.assign(target, { name: source.name }));

        mergeCollection({ pk: "code", mergeItem })(shop.codes, [{ code: new Code("A"), name: "z" }] as any);
        await em.flush();

        expect(mergeItem).toHaveBeenCalledTimes(1);
        expect(await query("select name from coded")).toEqual([{ name: "z" }]);
    });

    it.each([
        ["mergeCollection", mergeCollection({ pk: "code" })],
        ["replaceCollection", replaceCollection()],
    ])("%s should write the fields of an item with a custom type key", async (_, customFn) => {
        const { em, shop } = await load(["codes"]);

        customFn(shop.codes, [{ code: new Code("A"), name: "z" }]);
        await em.flush();

        expect(await query("select code, name from coded")).toEqual([{ code: "A", name: "z" }]);
    });

    it("mergeCollection should match a Date", async () => {
        const { em, shop } = await load(["days"]);

        mergeCollection({ pk: "date" })(shop.days, [{ date: new Date(date), name: "z" }] as any);
        await em.flush();

        expect(await query("select name from day")).toEqual([{ name: "z" }]);
    });

    it("concatCollection should skip a repeated custom type", async () => {
        const { shop } = await load(["codes"]);

        concatCollection({ deduplicateBy: "code" })(shop.codes, [{ code: new Code("A"), name: "z" }] as any);

        expect(shop.codes.getItems().map(item => item.name)).toEqual(["a"]);
    });

    it("concatCollection should not take different objects as the same", async () => {
        const { shop } = await load(["codes"]);
        Object.assign(shop.codes[0]!, { size: { width: 1 } });
        const item = Object.assign(new Coded(), { code: new Code("B"), name: "b", size: { width: 2 } });

        concatCollection({ deduplicateBy: "size" as any })(shop.codes, [item] as any);

        expect(shop.codes.getItems().map(coded => coded.name)).toEqual(["a", "b"]);
    });

    it.each([{ id: 1 }, 1])("mergeReference should recognize the same entity by a FK key (%j)", async person => {
        const { em, shop } = await load(["profile"]);
        const profile = shop.profile!.unwrap();

        expect(mergeReference()(shop.profile, { person, bio: "new" } as any)).toBe(shop.profile);
        expect(profile.person).toBeInstanceOf(Person);
        await em.flush();

        expect(await query("select bio from profile order by person_id")).toEqual([{ bio: "new" }, { bio: "bob" }]);
    });

    it("replaceReference should link a record by an object with only a FK key", async () => {
        const { em, shop } = await load();

        shop.profile = replaceReference()(shop.profile, { person: { id: 2 } } as any);
        await em.flush();

        expect(await query("select profile_person_id as id from shop")).toEqual([{ id: 2 }]);
    });

    it("replaceCollection should link a record by an object with only a composite key", async () => {
        const { em, shop } = await load(["seats"]);

        replaceCollection()(shop.seats, [{ row: 1, person: { id: 1 } }] as any);
        await em.flush();

        expect(await query("select * from shop_seats")).toHaveLength(1);
    });
});

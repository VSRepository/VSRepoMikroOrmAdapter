import { Collection, EntitySchema, MikroORM, type Ref, type ScalarRef } from "@mikro-orm/sqlite";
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

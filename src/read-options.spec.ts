import { Collection, EntitySchema, type EventArgs, LockMode, MikroORM, wrap } from "@mikro-orm/sqlite";
import type { VSRepoRelationsOptions } from "vsrepo";
import { VSRepoMikroOrmAdapter } from "./mikro-orm.adapter.js";

class Address {
    id!: number;
    street!: string;
    city!: string;
}

class User {
    id!: number;
    name!: string;
    age!: number;
    address?: Address | null;
    posts = new Collection<Post>(this);
}

class Post {
    id!: number;
    title!: string;
    content!: string;
    published!: boolean;
    author!: User;
    reviewer?: User | null;
    comments = new Collection<Comment>(this);
}

class Comment {
    id!: number;
    text!: string;
    approved!: boolean;
    post!: Post;
}

const AddressSchema = new EntitySchema<Address>({
    class: Address,
    properties: {
        id: { type: "number", primary: true },
        street: { type: "string" },
        city: { type: "string" },
    },
});

const UserSchema = new EntitySchema<User>({
    class: User,
    properties: {
        id: { type: "number", primary: true },
        name: { type: "string" },
        age: { type: "number" },
        address: { kind: "m:1", entity: () => Address, nullable: true },
        posts: { kind: "1:m", entity: () => Post, mappedBy: "author" },
    },
});

const PostSchema = new EntitySchema<Post>({
    class: Post,
    properties: {
        id: { type: "number", primary: true },
        title: { type: "string" },
        content: { type: "string" },
        published: { type: "boolean" },
        author: { kind: "m:1", entity: () => User },
        reviewer: { kind: "m:1", entity: () => User, nullable: true },
        comments: { kind: "1:m", entity: () => Comment, mappedBy: "post" },
    },
});

const CommentSchema = new EntitySchema<Comment>({
    class: Comment,
    properties: {
        id: { type: "number", primary: true },
        text: { type: "string" },
        approved: { type: "boolean" },
        post: { kind: "m:1", entity: () => Post },
    },
});

let orm: MikroORM;

const userRepo = () => new VSRepoMikroOrmAdapter<User>(orm.em.fork(), { entity: User });
const postRepo = () => new VSRepoMikroOrmAdapter<Post>(orm.em.fork(), { entity: Post });

const byName = { name: "asc" } as const;

/** Names of the entities of a collection, in the order they came. */
const titles = (user: User) => user.posts.getItems().map(p => p.title);
const texts = (post: Post) => post.comments.getItems().map(c => c.text);
const sortedTitles = (user: User) => titles(user).sort();
const sortedTexts = (post: Post) => texts(post).sort();
const postOf = (user: User, title: string) => user.posts.getItems().find(p => p.title === title)!;

/** The street of a loaded address, `null` when there is none and "NOT_LOADED" for an unloaded reference. */
const streetOf = (user: User) => {
    if (!user.address) return null;

    return wrap(user.address).isInitialized() ? user.address.street : "NOT_LOADED";
};

/** The name of a loaded reviewer, `null` when there is none and "NOT_LOADED" for an unloaded reference. */
const reviewerOf = (post: Post) => {
    if (!post.reviewer) return null;

    return wrap(post.reviewer).isInitialized() ? post.reviewer.name : "NOT_LOADED";
};

/** `post:reviewer/street of the reviewer`, with "-" when there is no loaded reviewer. */
const reviewerAndStreet = (post: Post) =>
    `${post.title}:${reviewerOf(post)}/${post.reviewer && wrap(post.reviewer).isInitialized() ? streetOf(post.reviewer) : "-"}`;

/** The properties an entity actually has, as Mikro ORM would serialize it. */
const keysOf = (entity: object) => Object.keys(wrap(entity).toObject()).sort();

beforeAll(async () => {
    orm = await MikroORM.init({
        dbName: ":memory:",
        entities: [AddressSchema, UserSchema, PostSchema, CommentSchema],
        allowGlobalContext: true,
    });
});

afterAll(async () => {
    await orm.close();
});

beforeEach(async () => {
    await orm.schema.refresh();

    const em = orm.em.fork();

    const comment = (text: string, approved: boolean) => ({ text, approved });

    const ana = em.create(User, {
        name: "Ana",
        age: 30,
        address: { street: "Rua A", city: "X" },
        posts: [
            {
                title: "p1",
                content: "teste",
                published: true,
                comments: [comment("c1", true), comment("c2", false), comment("c3", true)],
            },
            { title: "p2", content: "outro", published: true, comments: [comment("c4", true)] },
            { title: "p3", content: "teste", published: false, comments: [] },
        ],
    });
    const bob = em.create(User, {
        name: "Bob",
        age: 40,
        address: { street: "Av B", city: "Y" },
        posts: [
            { title: "p4", content: "teste", published: true, comments: [] },
            { title: "p5", content: "teste", published: true, comments: [] },
        ],
    });
    const cy = em.create(User, { name: "Cy", age: 50 });

    await em.flush();

    // The optional to-one relation: p1 is reviewed by Bob, p2 by Cy, p4 by Ana, and p3 and p5 have no reviewer.
    const post = (user: User, title: string) => user.posts.getItems().find(p => p.title === title)!;

    post(ana, "p1").reviewer = bob;
    post(ana, "p2").reviewer = cy;
    post(bob, "p4").reviewer = ana;

    await em.flush();
});

describe("select", () => {
    it("should select only the given scalar fields (and the primary key)", async () => {
        const [ana] = await userRepo().findMany(undefined, { select: { name: true }, order: byName });

        expect(keysOf(ana!)).toEqual(["id", "name"]);
    });

    it("should not select the fields set to false", async () => {
        const [ana] = await userRepo().findMany(undefined, { select: { name: true, age: false }, order: byName });

        expect(keysOf(ana!)).toEqual(["id", "name"]);
    });

    it("should return the whole scalar entity for an empty select", async () => {
        const [ana] = await userRepo().findMany(undefined, { select: {}, order: byName });

        expect(keysOf(ana!)).toEqual(["address", "age", "id", "name"]);
    });

    it("should bring all the scalar fields of a to-one relation set to true", async () => {
        const [ana, bob, cy] = await userRepo().findMany(undefined, {
            select: { name: true, address: true },
            order: byName,
        });

        expect(keysOf(ana!.address!)).toEqual(["city", "id", "street"]);
        expect(ana!.address!.street).toBe("Rua A");
        expect(bob!.address!.city).toBe("Y");
        expect(cy!.address).toBeNull();
    });

    it("should restrict a relation with a nested select", async () => {
        const [ana] = await userRepo().findMany(undefined, {
            select: { name: true, posts: { title: true } },
            order: byName,
        });

        expect(sortedTitles(ana!)).toEqual(["p1", "p2", "p3"]);
        expect(keysOf(postOf(ana!, "p1"))).toEqual(expect.arrayContaining(["id", "title"]));
        expect(keysOf(postOf(ana!, "p1"))).not.toContain("content");
        expect(keysOf(postOf(ana!, "p1"))).not.toContain("published");
    });

    it("should select at any depth", async () => {
        const [ana] = await userRepo().findMany(undefined, {
            select: { name: true, posts: { title: true, comments: { text: true } } },
            order: byName,
        });

        expect(sortedTexts(postOf(ana!, "p1"))).toEqual(["c1", "c2", "c3"]);
        expect(keysOf(postOf(ana!, "p1").comments.getItems()[0]!)).not.toContain("approved");
    });

    it("should not load a relation set to false", async () => {
        const [ana] = await userRepo().findMany(undefined, { select: { name: true, posts: false }, order: byName });

        expect(ana!.posts.isInitialized()).toBe(false);
    });

    it("should work on findOne and findOneOrThrow", async () => {
        const one = await userRepo().findOne({ name: "Bob" }, { select: { name: true } });
        const orThrow = await userRepo().findOneOrThrow({ name: "Bob" }, { select: { name: true, address: true } });

        expect(keysOf(one!)).toEqual(["id", "name"]);
        expect(orThrow.address!.street).toBe("Av B");
    });
});

describe("relations", () => {
    it("should load a to-many relation", async () => {
        const [ana, bob, cy] = await userRepo().findMany(undefined, { relations: { posts: true }, order: byName });

        expect(sortedTitles(ana!)).toEqual(["p1", "p2", "p3"]);
        expect(sortedTitles(bob!)).toEqual(["p4", "p5"]);
        expect(titles(cy!)).toEqual([]);
    });

    it("should load a to-one relation", async () => {
        const result = await userRepo().findMany(undefined, { relations: { address: true }, order: byName });

        expect(result.map(streetOf)).toEqual(["Rua A", "Av B", null]);
    });

    it("should load nested relations", async () => {
        const [ana] = await userRepo().findMany(undefined, {
            relations: { posts: { comments: true } },
            order: byName,
        });

        expect(sortedTexts(postOf(ana!, "p1"))).toEqual(["c1", "c2", "c3"]);
        expect(sortedTexts(postOf(ana!, "p3"))).toEqual([]);
    });

    it("should not load the relations set to false", async () => {
        const [ana] = await userRepo().findMany(undefined, { relations: { posts: false }, order: byName });

        expect(ana!.posts.isInitialized()).toBe(false);
    });

    it("should leave the relations unloaded by default", async () => {
        const [ana] = await userRepo().findMany(undefined, { order: byName });

        expect(ana!.posts.isInitialized()).toBe(false);
        expect(streetOf(ana!)).toBe("NOT_LOADED");
    });

    it("should ignore relations when select is given", async () => {
        const [ana] = await userRepo().findMany(undefined, {
            select: { name: true },
            relations: { posts: true },
            order: byName,
        });

        expect(ana!.posts.isInitialized()).toBe(false);
    });

    it("should load relations on findOne", async () => {
        const ana = await userRepo().findOne({ name: "Ana" }, { relations: { posts: true } });

        expect(sortedTitles(ana!)).toEqual(["p1", "p2", "p3"]);
    });

    it("should keep the root pagination while loading relations", async () => {
        const result = await userRepo().findMany(undefined, {
            relations: { posts: true },
            order: byName,
            pagination: { limit: 2 },
        });

        expect(result.map(u => u.name)).toEqual(["Ana", "Bob"]);
        expect(sortedTitles(result[1]!)).toEqual(["p4", "p5"]);
    });
});

describe("relationsOptions", () => {
    it("should filter a to-many relation without touching the parents", async () => {
        const result = await userRepo().findMany(undefined, {
            relations: { posts: true },
            relationsOptions: { posts: { where: { content: "teste" } } },
            order: byName,
        });

        expect(result.map(u => u.name)).toEqual(["Ana", "Bob", "Cy"]);
        expect(result.map(sortedTitles)).toEqual([["p1", "p3"], ["p4", "p5"], []]);
    });

    it("should filter with the operators of the where", async () => {
        const result = await userRepo().findMany(undefined, {
            relations: { posts: true },
            relationsOptions: { posts: { where: { OR: [{ title: "p2" }, { published: false }] } } },
            order: byName,
        });

        expect(result.map(sortedTitles)).toEqual([["p2", "p3"], [], []]);
    });

    it("should leave a to-one relation null when it does not match the where", async () => {
        const result = await userRepo().findMany(undefined, {
            relations: { address: true },
            relationsOptions: { address: { where: { street: { startsWith: "Rua" } } } },
            order: byName,
        });

        expect(result.map(streetOf)).toEqual(["Rua A", null, null]);
    });

    it("should filter without case, on a to-many relation", async () => {
        const result = await userRepo().findMany(undefined, {
            relations: { posts: true },
            relationsOptions: { posts: { where: { content: { contains: "OUTRO", ignoreCase: true } } } },
            order: byName,
        });

        expect(result.map(sortedTitles)).toEqual([["p2"], [], []]);
    });

    it("should filter without case, on a to-one relation", async () => {
        const result = await userRepo().findMany(undefined, {
            relations: { address: true },
            relationsOptions: { address: { where: { street: { contains: "RUA", ignoreCase: true } } } },
            order: byName,
        });

        expect(result.map(streetOf)).toEqual(["Rua A", null, null]);
    });

    it("should filter without case when the load strategy is joined", async () => {
        const joinedOrm = await MikroORM.init({
            dbName: ":memory:",
            entities: [AddressSchema, UserSchema, PostSchema, CommentSchema],
            allowGlobalContext: true,
            loadStrategy: "joined",
        });

        try {
            await joinedOrm.schema.create();

            const em = joinedOrm.em.fork();

            em.create(User, { name: "Ana", age: 1, address: { street: "Rua A", city: "X" } });
            em.create(User, { name: "Bob", age: 2, address: { street: "Av B", city: "Y" } });
            await em.flush();

            const repo = new VSRepoMikroOrmAdapter<User>(joinedOrm.em.fork(), { entity: User });
            const result = await repo.findMany(undefined, {
                relations: { address: true },
                relationsOptions: { address: { where: { street: { contains: "RUA", ignoreCase: true } } } },
                order: byName,
            });

            expect(result.map(streetOf)).toEqual(["Rua A", null]);
        } finally {
            await joinedOrm.close();
        }
    });

    it("should order a to-many relation", async () => {
        const result = await userRepo().findMany(undefined, {
            relations: { posts: true },
            relationsOptions: { posts: { order: { title: "DESC" } } },
            order: byName,
        });

        expect(titles(result[0]!)).toEqual(["p3", "p2", "p1"]);
        expect(titles(result[1]!)).toEqual(["p5", "p4"]);
    });

    it("should paginate a to-many relation per parent", async () => {
        const result = await userRepo().findMany(undefined, {
            relations: { posts: true },
            relationsOptions: { posts: { order: { title: "asc" }, pagination: { limit: 1, offset: 1 } } },
            order: byName,
        });

        expect(result.map(titles)).toEqual([["p2"], ["p5"], []]);
    });

    it("should paginate with only a limit", async () => {
        const result = await userRepo().findMany(undefined, {
            relations: { posts: true },
            relationsOptions: { posts: { order: { title: "asc" }, pagination: { limit: 2 } } },
            order: byName,
        });

        expect(result.map(titles)).toEqual([["p1", "p2"], ["p4", "p5"], []]);
    });

    it("should paginate with only an offset", async () => {
        const result = await userRepo().findMany(undefined, {
            relations: { posts: true },
            relationsOptions: { posts: { order: { title: "asc" }, pagination: { offset: 1 } } },
            order: byName,
        });

        expect(result.map(titles)).toEqual([["p2", "p3"], ["p5"], []]);
    });

    it("should load nothing with a per-parent limit of 0", async () => {
        const result = await userRepo().findMany(undefined, {
            relations: { posts: true },
            relationsOptions: { posts: { pagination: { limit: 0 } } },
            order: byName,
        });

        expect(result.map(titles)).toEqual([[], [], []]);
    });

    it("should filter before paginating", async () => {
        const result = await userRepo().findMany(undefined, {
            relations: { posts: true },
            relationsOptions: {
                posts: { where: { content: "teste" }, order: { title: "desc" }, pagination: { limit: 1, offset: 1 } },
            },
            order: byName,
        });

        expect(result.map(titles)).toEqual([["p1"], ["p4"], []]);
    });

    it("should filter a nested relation and keep the parents that have no match", async () => {
        const result = await userRepo().findMany(undefined, {
            relations: { posts: { comments: true } },
            relationsOptions: { posts: { relationsOptions: { comments: { where: { approved: true } } } } },
            order: byName,
        });

        const [ana, bob] = result;

        expect(sortedTitles(ana!)).toEqual(["p1", "p2", "p3"]);
        expect(sortedTexts(postOf(ana!, "p1"))).toEqual(["c1", "c3"]);
        expect(sortedTexts(postOf(ana!, "p2"))).toEqual(["c4"]);
        expect(sortedTexts(postOf(ana!, "p3"))).toEqual([]);
        expect(sortedTitles(bob!)).toEqual(["p4", "p5"]);
    });

    it("should filter a relation and its nested relation together", async () => {
        const result = await userRepo().findMany(undefined, {
            relations: { posts: { comments: true } },
            relationsOptions: {
                posts: {
                    where: { published: true },
                    relationsOptions: { comments: { where: { approved: true } } },
                },
            },
            order: byName,
        });

        const [ana, bob] = result;

        expect(sortedTitles(ana!)).toEqual(["p1", "p2"]);
        expect(sortedTexts(postOf(ana!, "p1"))).toEqual(["c1", "c3"]);
        expect(sortedTitles(bob!)).toEqual(["p4", "p5"]);
    });

    it("should filter a nested relation without case", async () => {
        const result = await userRepo().findMany(undefined, {
            relations: { posts: { comments: true } },
            relationsOptions: {
                posts: { relationsOptions: { comments: { where: { text: { contains: "C1", ignoreCase: true } } } } },
            },
            order: byName,
        });

        const [ana] = result;

        expect(sortedTexts(postOf(ana!, "p1"))).toEqual(["c1"]);
        expect(sortedTexts(postOf(ana!, "p2"))).toEqual([]);
        expect(sortedTitles(ana!)).toEqual(["p1", "p2", "p3"]);
    });

    it("should order only a nested relation without reordering its parents", async () => {
        const [ana] = await userRepo().findMany(undefined, {
            relations: { posts: { comments: true } },
            relationsOptions: { posts: { relationsOptions: { comments: { order: { text: "desc" } } } } },
            order: byName,
        });

        expect(titles(ana!)).toEqual(["p1", "p2", "p3"]);
        expect(texts(postOf(ana!, "p1"))).toEqual(["c3", "c2", "c1"]);
    });

    it("should paginate a nested relation per parent", async () => {
        const [ana] = await userRepo().findMany(undefined, {
            relations: { posts: { comments: true } },
            relationsOptions: {
                posts: {
                    relationsOptions: { comments: { order: { text: "desc" }, pagination: { limit: 1 } } },
                },
            },
            order: byName,
        });

        expect(texts(postOf(ana!, "p1"))).toEqual(["c3"]);
        expect(texts(postOf(ana!, "p2"))).toEqual(["c4"]);
    });

    it("should apply the options together with a select", async () => {
        const [ana] = await userRepo().findMany(undefined, {
            select: { name: true, posts: { title: true } },
            relationsOptions: { posts: { where: { published: true }, order: { title: "desc" } } },
            order: byName,
        });

        expect(titles(ana!)).toEqual(["p2", "p1"]);
        expect(keysOf(postOf(ana!, "p1"))).not.toContain("content");
    });

    it("should ignore the options of a relation that is not loaded", async () => {
        const [ana] = await userRepo().findMany(undefined, {
            relationsOptions: { posts: { where: { published: true } } },
            order: byName,
        });
        const [ana2] = await userRepo().findMany(undefined, {
            relations: { posts: false },
            relationsOptions: { posts: { where: { published: true } } },
            order: byName,
        });

        expect(ana!.posts.isInitialized()).toBe(false);
        expect(ana2!.posts.isInitialized()).toBe(false);
    });

    it("should not filter the root records", async () => {
        const result = await userRepo().findMany(
            { name: { in: ["Ana", "Cy"] } },
            {
                relations: { posts: true },
                relationsOptions: { posts: { where: { title: "nope" } } },
                order: byName,
            },
        );

        expect(result.map(u => u.name)).toEqual(["Ana", "Cy"]);
        expect(result.map(titles)).toEqual([[], []]);
    });

    describe("when the where of a relation filters a relation that is also loaded with its own where", () => {
        const approved = { where: { approved: true } };

        const load = async (postsWhere: object, extra: object = {}) =>
            userRepo().findMany(undefined, {
                relations: { posts: { comments: true } },
                relationsOptions: { posts: { where: postsWhere, relationsOptions: { comments: approved }, ...extra } },
                order: byName,
            });

        const view = (users: User[]) =>
            users.map(u =>
                u.posts
                    .getItems()
                    .map(p => `${p.title}[${sortedTexts(p).join(",")}]`)
                    .sort(),
            );

        it("should select with _some and filter the loaded relation", async () => {
            const result = await load({ comments: { _some: { approved: false } } });

            expect(view(result)).toEqual([["p1[c1,c3]"], [], []]);
        });

        it("should select with _none and filter the loaded relation", async () => {
            const result = await load({ comments: { _none: { text: "c2" } } });

            expect(view(result)).toEqual([["p2[c4]", "p3[]"], ["p4[]", "p5[]"], []]);
        });

        it("should select with _every and filter the loaded relation", async () => {
            const result = await load({ comments: { _every: { approved: true } } });

            expect(view(result)).toEqual([["p2[c4]", "p3[]"], ["p4[]", "p5[]"], []]);
        });

        it("should select with an existence check and filter the loaded relation", async () => {
            const result = await load({ comments: { _some: {} } });

            expect(view(result)).toEqual([["p1[c1,c3]", "p2[c4]"], [], []]);
        });

        it("should combine the colliding filter with the rest of the where", async () => {
            const result = await load({ published: true, comments: { _some: { approved: false } } });

            expect(view(result)).toEqual([["p1[c1,c3]"], [], []]);
            expect(view(await load({ published: false, comments: { _some: { approved: false } } }))).toEqual([
                [],
                [],
                [],
            ]);
        });

        it("should work inside OR", async () => {
            const result = await load({ OR: [{ comments: { _some: { text: "c4" } } }, { title: "p3" }] });

            expect(view(result)).toEqual([["p2[c4]", "p3[]"], [], []]);
        });

        it("should work inside NOT", async () => {
            const result = await load({ NOT: { comments: { _some: { text: "c2" } } } });

            expect(view(result)).toEqual([["p2[c4]", "p3[]"], ["p4[]", "p5[]"], []]);
        });

        it("should work inside AND", async () => {
            const result = await load({ AND: [{ comments: { _some: { approved: false } } }, { published: true }] });

            expect(view(result)).toEqual([["p1[c1,c3]"], [], []]);
        });

        it("should work with ignoreCase on both filters", async () => {
            const result = await userRepo().findMany(undefined, {
                relations: { posts: { comments: true } },
                relationsOptions: {
                    posts: {
                        where: { comments: { _some: { text: { contains: "C2", ignoreCase: true } } } },
                        relationsOptions: { comments: { where: { text: { startsWith: "C1", ignoreCase: true } } } },
                    },
                },
                order: byName,
            });

            expect(view(result)).toEqual([["p1[c1]"], [], []]);
        });

        it("should keep the order and the per-parent pagination", async () => {
            const result = await load(
                { comments: { _none: { text: "c2" } } },
                { order: { title: "desc" }, pagination: { limit: 1 } },
            );

            expect(result.map(titles)).toEqual([["p3"], ["p5"], []]);
        });

        it("should not change the records of the root", async () => {
            const result = await load({ comments: { _some: { text: "zzz" } } });

            expect(result.map(u => u.name)).toEqual(["Ana", "Bob", "Cy"]);
            expect(view(result)).toEqual([[], [], []]);
        });
    });

    it("should work from a to-one relation to its parent", async () => {
        const result = await postRepo().findMany(
            { title: { in: ["p1", "p4"] } },
            {
                relations: { author: true },
                relationsOptions: { author: { relationsOptions: {} } },
                order: { title: "asc" },
            },
        );

        expect(result.map(p => p.author.name)).toEqual(["Ana", "Bob"]);
    });
});

describe("select and relations on the write methods", () => {
    it("should narrow the result of create with select", async () => {
        const created = await userRepo().create({ name: "Dan", age: 20 }, { select: { name: true } });

        expect(keysOf(created)).toEqual(["id", "name"]);
    });

    it("should load relations on create", async () => {
        const created = await userRepo().create({ name: "Dan", age: 20 }, { relations: { posts: true } });

        expect(created.posts.isInitialized()).toBe(true);
        expect(titles(created)).toEqual([]);
    });

    it("should return the entity untouched without select and relations", async () => {
        const created = await userRepo().create({ name: "Dan", age: 20 });

        expect(created.age).toBe(20);
    });

    it("should narrow and load relations on update", async () => {
        const narrow = await userRepo().update({ name: "Ana" }, { age: 31 }, { select: { age: true } });
        const loaded = await userRepo().update({ name: "Ana" }, { age: 32 }, { relations: { posts: true } });

        expect(keysOf(narrow)).toEqual(["age", "id"]);
        expect(narrow.age).toBe(31);
        expect(loaded.age).toBe(32);
        expect(sortedTitles(loaded)).toEqual(["p1", "p2", "p3"]);
    });

    it("should apply relationsOptions on update", async () => {
        const updated = await userRepo().update(
            { name: "Ana" },
            { age: 33 },
            { relations: { posts: true }, relationsOptions: { posts: { where: { published: false } } } },
        );

        expect(titles(updated)).toEqual(["p3"]);
    });

    it("should narrow and load relations on save", async () => {
        const ana = await userRepo().findOneOrThrow({ name: "Ana" });

        const saved = await userRepo().save({ id: ana.id, age: 40 }, { select: { age: true, address: true } });

        expect(keysOf(saved)).toEqual(["address", "age", "id"]);
        expect(saved.address!.street).toBe("Rua A");

        const created = await userRepo().save({ name: "Eve", age: 1 }, { select: { name: true } });

        expect(keysOf(created)).toEqual(["id", "name"]);
    });

    it("should narrow every record of saveMany", async () => {
        const saved = await userRepo().saveMany(
            [
                { name: "G", age: 1 },
                { name: "H", age: 2 },
            ],
            { select: { name: true } },
        );

        expect(saved.map(keysOf)).toEqual([
            ["id", "name"],
            ["id", "name"],
        ]);
    });

    it("should narrow and load relations on upsert", async () => {
        const updated = await userRepo().upsert(
            { name: "Bob" },
            { name: "Bob", age: 1 },
            { age: 41 },
            { select: { age: true, posts: { title: true } } },
        );
        const created = await userRepo().upsert(
            { name: "Zed" },
            { name: "Zed", age: 9 },
            { age: 10 },
            { relations: { address: true } },
        );

        expect(keysOf(updated)).toEqual(["age", "id", "posts"]);
        expect(updated.age).toBe(41);
        expect(sortedTitles(updated)).toEqual(["p4", "p5"]);
        expect(created.age).toBe(9);
        expect(created.address).toBeNull();
    });

    it("should narrow and load relations on the atomic updates", async () => {
        const incremented = await userRepo().incrementOne("age", 1, { name: "Bob" }, { select: { age: true } });
        const decremented = await userRepo().decrementOne("age", 1, { name: "Bob" }, { relations: { address: true } });

        expect(keysOf(incremented)).toEqual(["age", "id"]);
        expect(incremented.age).toBe(41);
        expect(decremented.age).toBe(40);
        expect(streetOf(decremented)).toBe("Av B");
    });

    it("should narrow and load relations on delete", async () => {
        const deleted = await userRepo().delete({ name: "Cy" }, { select: { name: true } });

        expect(keysOf(deleted)).toEqual(["id", "name"]);
        expect(await userRepo().count({ name: "Cy" })).toBe(0);
    });

    it("should load relations on delete", async () => {
        const post = await postRepo().delete({ title: "p3" }, { relations: { author: true } });

        expect(post.author.name).toBe("Ana");
        expect(await postRepo().count({ title: "p3" })).toBe(0);
    });

    it("should narrow the records of createManyReturning", async () => {
        const created = await userRepo().createManyReturning(
            [
                { name: "G", age: 1 },
                { name: "H", age: 2 },
            ],
            { select: { name: true } },
        );

        expect(created.map(keysOf)).toEqual([
            ["id", "name"],
            ["id", "name"],
        ]);
    });

    it("should narrow and load relations on updateManyReturning", async () => {
        const narrow = await userRepo().updateManyReturning(
            { age: { gte: 40 } },
            { age: 0 },
            { select: { name: true, age: true } },
        );
        const loaded = await userRepo().updateManyReturning(
            { name: "Bob" },
            { age: 1 },
            { relations: { posts: true } },
        );

        expect(narrow.map(keysOf)).toEqual([
            ["age", "id", "name"],
            ["age", "id", "name"],
        ]);
        expect(narrow.map(u => u.age)).toEqual([0, 0]);
        expect(loaded.map(sortedTitles)).toEqual([["p4", "p5"]]);
    });

    it("should narrow and load relations on the numeric *ManyReturning", async () => {
        const narrow = await userRepo().incrementManyReturning(
            "age",
            1,
            { age: { gte: 40 } },
            { select: { name: true, age: true } },
        );
        const loaded = await userRepo().decrementManyReturning(
            "age",
            1,
            { name: "Bob" },
            { relations: { posts: true } },
        );

        expect(narrow.map(keysOf)).toEqual([
            ["age", "id", "name"],
            ["age", "id", "name"],
        ]);
        expect(narrow.map(u => u.age).sort((a, b) => a - b)).toEqual([41, 51]);
        expect(loaded.map(u => u.age)).toEqual([40]);
        expect(loaded.map(sortedTitles)).toEqual([["p4", "p5"]]);
    });

    it("should narrow and load relations on deleteManyReturning", async () => {
        const deleted = await userRepo().deleteManyReturning({ name: "Cy" }, { select: { name: true } });

        expect(deleted.map(keysOf)).toEqual([["id", "name"]]);

        const posts = await postRepo().deleteManyReturning(
            { title: { in: ["p4", "p5"] } },
            { relations: { author: true } },
        );

        expect(posts.map(p => p.author.name)).toEqual(["Bob", "Bob"]);
    });
});

describe("identity map of the written entities", () => {
    const userInIdentityMap = (em: ReturnType<typeof orm.em.fork>, user: User) =>
        em.getUnitOfWork().getById(User, [user.id]);

    it("should return entities that belong to the identity map of the given entity manager", async () => {
        const em = orm.em.fork();
        const repo = new VSRepoMikroOrmAdapter<User>(em, { entity: User });
        const select = { select: { age: true } } as const;

        const results = [
            await repo.create({ name: "Dan", age: 1 }, select),
            await repo.update({ name: "Ana" }, { age: 31 }, select),
            await repo.save({ name: "Eve", age: 2 }, select),
            await repo.upsert({ name: "Bob" }, { name: "Bob", age: 1 }, { age: 41 }, select),
            await repo.incrementOne("age", 1, { name: "Cy" }, select),
            ...(await repo.createManyReturning([{ name: "G", age: 3 }], select)),
            ...(await repo.updateManyReturning({ name: "Dan" }, { age: 5 }, select)),
            ...(await repo.incrementManyReturning("age", 1, { name: "Dan" }, select)),
        ];

        for (const result of results) {
            expect(userInIdentityMap(em, result)).toBe(result);
        }
    });

    it("should return the same instance the user already had, updated", async () => {
        const em = orm.em.fork();
        const repo = new VSRepoMikroOrmAdapter<User>(em, { entity: User });
        const before = await em.findOneOrFail(User, { name: "Ana" });

        const updated = await repo.update({ name: "Ana" }, { age: 77 }, { select: { age: true } });
        const incremented = await repo.incrementOne("age", 1, { name: "Ana" }, { relations: { posts: true } });

        expect(updated).toBe(before);
        expect(incremented).toBe(before);
        expect(before.age).toBe(78);
        expect(sortedTitles(before)).toEqual(["p1", "p2", "p3"]);
    });

    it("should return the same instance for a user that had it on findMany and updateManyReturning", async () => {
        const em = orm.em.fork();
        const repo = new VSRepoMikroOrmAdapter<User>(em, { entity: User });
        const [ana] = await repo.findMany({ name: "Ana" }, { select: { name: true } });

        const [updated] = await repo.updateManyReturning({ name: "Ana" }, { age: 5 }, { select: { age: true } });

        expect(updated).toBe(ana);
        expect(ana!.age).toBe(5);
    });

    it("should return the same instance for a user that had it on findMany and incrementManyReturning", async () => {
        const em = orm.em.fork();
        const repo = new VSRepoMikroOrmAdapter<User>(em, { entity: User });
        const [ana] = await repo.findMany({ name: "Ana" }, { select: { name: true } });

        const [incremented] = await repo.incrementManyReturning("age", 1, { name: "Ana" }, { select: { age: true } });

        expect(incremented).toBe(ana);
        expect(ana!.age).toBe(31);
    });

    it("should keep a narrowed result narrow when the user had nothing loaded", async () => {
        const em = orm.em.fork();
        const repo = new VSRepoMikroOrmAdapter<User>(em, { entity: User });

        const updated = await repo.update({ name: "Ana" }, { age: 31, name: "Ana" }, { select: { age: true } });

        expect(keysOf(updated)).toEqual(["age", "id"]);
    });
});

describe("hooks and the version column with select", () => {
    class Account {
        id!: number;
        name!: string;
        score!: number;
        slug!: string;
        version!: number;
    }

    const AccountSchema = new EntitySchema<Account>({
        class: Account,
        properties: {
            id: { type: "number", primary: true },
            name: { type: "string" },
            score: { type: "number" },
            slug: { type: "string" },
            version: { type: "number", version: true },
        },
        hooks: {
            beforeUpdate: [
                ({ entity }: EventArgs<Account>) => {
                    hookNames.push(entity.name);

                    // Needs the name to be loaded, so it only works when the whole entity was loaded.
                    if (entity.name) entity.slug = entity.name.toLowerCase();
                },
            ],
        },
    });

    let accountOrm: MikroORM;
    let queries: string[];
    let hookNames: (string | undefined)[];

    beforeEach(async () => {
        queries = [];
        hookNames = [];

        accountOrm = await MikroORM.init({
            dbName: ":memory:",
            entities: [AccountSchema],
            allowGlobalContext: true,
            debug: ["query"],
            logger: message => queries.push(message),
        });

        await accountOrm.schema.create();

        const em = accountOrm.em.fork();

        em.create(Account, { name: "Ana", score: 1, slug: "stale", version: 1 });
        await em.flush();

        queries.length = 0;
        hookNames.length = 0;
    });

    afterEach(async () => {
        await accountOrm.close();
    });

    const accountRepo = () => new VSRepoMikroOrmAdapter<Account>(accountOrm.em.fork(), { entity: Account });

    it("should run the hooks with the whole entity when a select is given", async () => {
        await accountRepo().update({ name: "Ana" }, { score: 5 }, { select: { score: true } });

        const stored = await accountOrm.em.fork().findOneOrFail(Account, { name: "Ana" });

        expect(stored.score).toBe(5);
        expect(stored.slug).toBe("ana");
    });

    it("should keep the version check in the UPDATE when a select is given", async () => {
        await accountRepo().update({ name: "Ana" }, { score: 5 }, { select: { score: true } });

        const update = queries.find(query => query.includes("update `account`"));

        expect(update).toMatch(/where `id` = \? and `version` = \?/);
    });

    it("should keep the version check on the atomic updates", async () => {
        await accountRepo().incrementOne("score", 1, { name: "Ana" }, { select: { score: true, version: true } });

        const update = queries.find(query => query.includes("update `account`"));

        expect(update).toMatch(/and `version` = \?/);
    });

    it("should return the new version", async () => {
        const result = await accountRepo().update({ name: "Ana" }, { score: 5 }, { select: { version: true } });

        expect(result.version).toBe(2);
    });

    describe("when the user has unflushed changes on the entity", () => {
        const loadAndEdit = async () => {
            const em = accountOrm.em.fork();
            const repo = new VSRepoMikroOrmAdapter<Account>(em, { entity: Account });
            const mine = await em.findOneOrFail(Account, { name: "Ana" });

            mine.name = "Edited";

            return { em, repo, mine };
        };

        it("should persist them and not fail the optimistic lock, with a select", async () => {
            const { em, repo, mine } = await loadAndEdit();

            const result = await repo.update({ id: mine.id }, { score: 9 }, { select: { score: true } });

            expect(result).toBe(mine);

            const stored = await accountOrm.em.fork().findOneOrFail(Account, mine.id);

            expect(stored.name).toBe("Edited");
            expect(stored.score).toBe(9);
            expect(stored.slug).toBe("edited");
            await expect(em.flush()).resolves.not.toThrow();
        });

        it("should persist them without a select", async () => {
            const { repo, mine } = await loadAndEdit();

            await repo.update({ id: mine.id }, { score: 9 });

            const stored = await accountOrm.em.fork().findOneOrFail(Account, mine.id);

            expect(stored.name).toBe("Edited");
            expect(stored.score).toBe(9);
        });

        it("should write starting from the changed values, so the hooks never see the stale ones", async () => {
            const { repo, mine } = await loadAndEdit();

            await repo.update({ id: mine.id }, { score: 9 }, { select: { score: true } });

            expect(hookNames).not.toContain("Ana");
            expect(hookNames).toContain("Edited");
            expect((await accountOrm.em.fork().findOneOrFail(Account, mine.id)).slug).toBe("edited");
        });

        it("should keep the entity of the user in sync with the new version", async () => {
            const em = accountOrm.em.fork();
            const repo = new VSRepoMikroOrmAdapter<Account>(em, { entity: Account });
            const mine = await em.findOneOrFail(Account, { name: "Ana" });

            await repo.update({ id: mine.id }, { score: 5 }, { select: { score: true } });
            await repo.incrementOne("score", 1, { id: mine.id }, { select: { score: true } });

            expect(mine.version).toBe(3);

            mine.name = "Later";

            await expect(em.flush()).resolves.not.toThrow();
        });

        it("should persist them on updateManyReturning, whatever is selected", async () => {
            for (const select of [undefined, { score: true }, { name: true, score: true }] as const) {
                const { em, repo, mine } = await loadAndEdit();

                await repo.updateManyReturning({ id: mine.id }, { score: 7 }, select && { select });

                expect(mine.name).toBe("Edited");
                expect((await accountOrm.em.fork().findOneOrFail(Account, mine.id)).name).toBe("Edited");
                await expect(em.flush()).resolves.not.toThrow();

                await accountOrm.em.fork().nativeUpdate(Account, { id: mine.id }, { name: "Ana" });
            }
        });

        it("should persist them on incrementManyReturning, whatever is selected", async () => {
            for (const select of [undefined, { score: true }, { name: true, score: true }] as const) {
                const { em, repo, mine } = await loadAndEdit();

                const [incremented] = await repo.incrementManyReturning(
                    "score",
                    1,
                    { id: mine.id },
                    select && { select },
                );

                expect(incremented).toBe(mine);
                expect(mine.name).toBe("Edited");
                expect(mine.score).toBe(2);
                expect((await accountOrm.em.fork().findOneOrFail(Account, mine.id)).name).toBe("Edited");
                await expect(em.flush()).resolves.not.toThrow();

                await accountOrm.em.fork().nativeUpdate(Account, { id: mine.id }, { name: "Ana", score: 1 });
            }
        });
    });
});

describe("entities the user had loaded before a write with select", () => {
    class Tag {
        id!: number;
        name!: string;
    }

    class Shelf {
        id!: number;
        name!: string;
    }

    class Book {
        id!: number;
        title!: string;
        stock!: number;
        notes?: string | null;
        size?: { width: number; height: number } | null;
        version!: number;
        shelf?: Shelf | null;
        tags = new Collection<Tag>(this);
        chapters = new Collection<Chapter>(this);
    }

    class Chapter {
        id!: number;
        name!: string;
        book?: Book | null;
    }

    const id = { type: "number", primary: true } as const;
    const text = { type: "string" } as const;

    class Size {
        width!: number;
        height!: number;
    }

    const entities = [
        new EntitySchema<Tag>({ class: Tag, properties: { id, name: text } }),
        new EntitySchema<Shelf>({ class: Shelf, properties: { id, name: text } }),
        new EntitySchema<Size>({
            class: Size,
            embeddable: true,
            properties: { width: { type: "number" }, height: { type: "number" } },
        }),
        new EntitySchema<Book>({
            class: Book,
            properties: {
                id,
                title: text,
                stock: { type: "number" },
                notes: { type: "string", nullable: true, lazy: true },
                size: { kind: "embedded", entity: () => Size, nullable: true },
                version: { type: "number", version: true },
                shelf: { kind: "m:1", entity: () => Shelf, nullable: true },
                tags: { kind: "m:n", entity: () => Tag, owner: true },
                chapters: { kind: "1:m", entity: () => Chapter, mappedBy: "book" },
            },
        }),
        new EntitySchema<Chapter>({
            class: Chapter,
            properties: { id, name: text, book: { kind: "m:1", entity: () => Book, nullable: true } },
        }),
    ];

    const select = { select: { id: true } } as const;

    let bookOrm: MikroORM;
    let queries: string[];

    beforeEach(async () => {
        queries = [];
        bookOrm = await MikroORM.init({
            dbName: ":memory:",
            entities,
            debug: ["query"],
            logger: message => queries.push(message),
        });
        await bookOrm.schema.create();

        const em = bookOrm.em.fork();
        await em.insertMany(Tag, [
            { id: 1, name: "t1" },
            { id: 2, name: "t2" },
            { id: 3, name: "t3" },
        ]);
        await em.insertMany(Shelf, [
            { id: 1, name: "s1" },
            { id: 2, name: "s2" },
        ]);
        em.create(Book, {
            id: 1,
            title: "B1",
            stock: 1,
            notes: "n1",
            size: { width: 1, height: 1 },
            version: 1,
            shelf: 1,
            tags: [1, 2],
        } as any);
        em.create(Book, { id: 2, title: "B2", stock: 1, version: 1 } as any);
        await em.flush();
        await em.insertMany(Chapter, [{ id: 1, name: "c1", book: 1 }] as any);
        queries.length = 0;
    });

    afterEach(async () => {
        await bookOrm.close();
    });

    const setup = () => {
        const em = bookOrm.em.fork();

        return { em, repo: new VSRepoMikroOrmAdapter<Book>(em, { entity: Book }) };
    };
    const stored = async (bookId = 1) =>
        await bookOrm.em.fork().findOneOrFail(Book, bookId, { populate: ["tags", "notes", "chapters"] as any });
    const ids = (items: { id: number }[]) => items.map(item => item.id).sort((a, b) => a - b);

    it.each([
        ["update", (repo: any) => repo.update({ id: 1 }, { stock: 9 }, select)],
        ["save", (repo: any) => repo.save({ id: 1, stock: 9 }, select)],
        ["upsert", (repo: any) => repo.upsert({ id: 1 }, { title: "x", stock: 0 }, { stock: 9 }, select)],
        ["incrementOne", (repo: any) => repo.incrementOne("stock", 8, { id: 1 }, select)],
        ["updateManyReturning", (repo: any) => repo.updateManyReturning({ id: 1 }, { stock: 9 }, select)],
        ["incrementManyReturning", (repo: any) => repo.incrementManyReturning("stock", 8, { id: 1 }, select)],
    ])("should not lose the write of %s in the next flush", async (_, write) => {
        const { em, repo } = setup();
        const book = await em.findOneOrFail(Book, 1);

        await write(repo);
        expect(book.stock).toBe(9);

        book.stock += 1;
        await em.flush();

        expect((await stored()).stock).toBe(10);
    });

    it("should write a value equal to the one loaded before", async () => {
        const { repo } = setup();
        await repo.findOne({ id: 1 });

        await repo.update({ id: 1 }, { stock: 9 }, select);
        await repo.save({ id: 1, stock: 1 });

        expect((await stored()).stock).toBe(1);
    });

    it("should bring the foreign keys, embedded and lazy properties that were loaded", async () => {
        const { em, repo } = setup();
        const book = await em.findOneOrFail(Book, 1, { populate: ["notes", "shelf"] as any });

        const data = { notes: "n9", shelf: 2, size: { width: 9, height: 9 } } as any;
        await repo.update({ id: 1 }, data, select);

        expect([book.notes, book.shelf?.id, book.size?.width, book.size?.height]).toEqual(["n9", 2, 9, 9]);

        await repo.update({ id: 1 }, { notes: "n8" }, { relations: { tags: true } });
        expect(book.notes).toBe("n8");
    });

    it("should not load what the user hadn't loaded", async () => {
        const { em, repo } = setup();
        const book = await em.findOneOrFail(Book, 1, { fields: ["title"] });

        await repo.update({ id: 1 }, { stock: 9, title: "new" }, select);

        expect((book as any).title).toBe("new");
        expect((book as any).stock).toBeUndefined();
        expect((book as any).notes).toBeUndefined();
    });

    it("should sync the entities loaded with different fields in updateManyReturning", async () => {
        const { em, repo } = setup();
        const first = await em.findOneOrFail(Book, 1);

        queries.length = 0;

        const [, second] = await repo.updateManyReturning({}, { stock: 9 }, select);

        // PKs, UPDATE, os campos do carregado e a releitura
        expect(queries.filter(query => /select|update/.test(query))).toHaveLength(4);

        expect(first.stock).toBe(9);
        expect((second as any).stock).toBeUndefined();
    });

    it("should sync a loaded collection", async () => {
        const { em, repo } = setup();
        const book = await em.findOneOrFail(Book, 1, { populate: ["tags"] });

        await repo.update({ id: 1 }, { tags: [1, 3] } as any, select);
        expect(ids(book.tags.getItems())).toEqual([1, 3]);
        expect(book.tags.getItems().every(tag => typeof tag.name === "string")).toBe(true);

        await repo.update({ id: 1 }, { tags: [3] } as any);
        expect(ids((await stored()).tags.getItems())).toEqual([3]);
    });

    it("should sync the related entities changed by the write", async () => {
        const { em, repo } = setup();
        const chapter = await em.findOneOrFail(Chapter, 1);

        await repo.update({ id: 1 }, { chapters: [{ id: 1, name: "c9" }] } as any, select);

        expect(chapter.name).toBe("c9");
    });

    it("should not run more queries than a write with nothing loaded, when only the entity was loaded", async () => {
        const count = async (load: boolean) => {
            const { em, repo } = setup();
            if (load) await em.findOneOrFail(Book, 1);
            queries.length = 0;
            await repo.update({ id: 1 }, { stock: load ? 5 : 6 }, select);

            return queries.length;
        };

        expect(await count(true)).toBe(await count(false));
    });

    describe("lockVersion with pending changes", () => {
        const lock = (lockVersion: number) =>
            ({ adapterOptions: { lockMode: LockMode.OPTIMISTIC, lockVersion } }) as const;

        const writes: [string, (repo: any, book: Book, options: any) => Promise<unknown>][] = [
            ["save", (repo, book, options) => repo.save(book, options)],
            ["update", (repo, _, options) => repo.update({ id: 1 }, { stock: 9 }, options)],
            ["upsert", (repo, _, options) => repo.upsert({ id: 1 }, { title: "x" }, { stock: 9 }, options)],
            ["incrementOne", (repo, _, options) => repo.incrementOne("stock", 8, { id: 1 }, options)],
            ["delete", (repo, _, options) => repo.delete({ id: 1 }, options)],
        ];

        describe.each([undefined, select])("options %j", options => {
            it.each(writes)("should accept in %s the version that was loaded", async (method, write) => {
                const { repo } = setup();
                const book = (await repo.findOne({ id: 1 }))!;
                book.title = "edited";

                await write(repo, book, { ...options, ...lock(book.version) });

                if (method === "delete") expect(await repo.count({ id: 1 })).toBe(0);
                else expect((await stored()).title).toBe("edited");
            });

            it.each(writes)("should keep refusing in %s a stale version", async (_, write) => {
                const { repo } = setup();
                const book = (await repo.findOne({ id: 1 }))!;
                await bookOrm.em.fork().nativeUpdate(Book, { id: 1 }, { stock: 5, version: 2 });
                book.title = "edited";

                await expect(write(repo, book, { ...options, ...lock(1) })).rejects.toMatchObject({
                    code: "TRANSACTION_CONFLICT",
                });
                expect((await stored()).title).toBe("B1");
            });

            it.each(writes)("should refuse in %s a version other than the loaded one", async (_, write) => {
                const { repo } = setup();
                const book = (await repo.findOne({ id: 1 }))!;
                book.title = "edited";

                await expect(write(repo, book, { ...options, ...lock(2) })).rejects.toMatchObject({
                    code: "TRANSACTION_CONFLICT",
                });
            });
        });
    });
});

describe("written records that a global filter hides", () => {
    class Owner {
        id!: number;
        name!: string;
        deleted!: boolean;
    }

    class Doc {
        id!: number;
        title!: string;
        deleted!: boolean;
        size?: number | null;
        notes?: string | null;
        owner?: Owner | null;
        pages = new Collection<Page>(this);
    }

    class Page {
        id!: number;
        text!: string;
        deleted!: boolean;
        doc?: Doc | null;
    }

    const id = { type: "number", primary: true } as const;
    const text = { type: "string" } as const;
    const deleted = { type: "boolean", default: false } as const;
    const filters = { alive: { name: "alive", cond: { deleted: false }, default: true } };

    const entities = [
        new EntitySchema<Owner>({ class: Owner, filters, properties: { id, name: text, deleted } }),
        new EntitySchema<Doc>({
            class: Doc,
            filters,
            properties: {
                id,
                title: text,
                deleted,
                size: { type: "number", nullable: true },
                notes: { type: "string", nullable: true, lazy: true },
                owner: { kind: "m:1", entity: () => Owner, nullable: true },
                pages: { kind: "1:m", entity: () => Page, mappedBy: "doc" },
            },
        }),
        new EntitySchema<Page>({
            class: Page,
            filters,
            properties: { id, text, deleted, doc: { kind: "m:1", entity: () => Doc, nullable: true } },
        }),
    ];

    let docOrm: MikroORM;
    let queries: string[];

    const docRepo = (em = docOrm.em.fork()) => new VSRepoMikroOrmAdapter<Doc>(em, { entity: Doc });
    const deletedIds = async () =>
        (await docOrm.em.fork().find(Doc, { deleted: true }, { filters: false, orderBy: { id: "asc" } })).map(
            doc => doc.id,
        );

    beforeEach(async () => {
        queries = [];
        docOrm = await MikroORM.init({
            dbName: ":memory:",
            entities,
            debug: ["query"],
            logger: message => queries.push(message),
        });
        await docOrm.schema.create();

        const em = docOrm.em.fork();
        await em.insertMany(Owner, [{ id: 1, name: "o1" }] as any);
        await em.insertMany(Doc, [
            { id: 1, title: "a", size: 1, notes: "n1", owner: 1 },
            { id: 2, title: "b", size: 1, owner: 1 },
        ] as any);
        await em.insertMany(Page, [
            { id: 1, text: "p1", doc: 1 },
            { id: 2, text: "p2", doc: 1 },
            { id: 3, text: "p3", deleted: true, doc: 1 },
        ] as any);
    });

    afterEach(async () => {
        await docOrm.close();
    });

    it.each([
        ["update", (repo: any, options: any) => repo.update({ id: 1 }, { deleted: true }, options), 1],
        ["save", (repo: any, options: any) => repo.save({ id: 1, deleted: true }, options), 1],
        ["upsert", (repo: any, options: any) => repo.upsert({ id: 1 }, { title: "x" }, { deleted: true }, options), 1],
        ["create", (repo: any, options: any) => repo.create({ id: 3, title: "c", deleted: true }, options), 3],
    ])("should write and return the record of %s", async (_, write, docId) => {
        const result = await write(docRepo(), { select: { title: true, deleted: true } });

        expect(keysOf(result)).toEqual(["deleted", "id", "title"]);
        expect([result.id, result.deleted]).toEqual([docId, true]);
        expect(await deletedIds()).toEqual([docId]);
    });

    it.each([undefined, { select: { title: true } }, { relations: { pages: true } }])(
        "should return every written record of the *ManyReturning methods with %j",
        async (options: any) => {
            const created = [
                { id: 3, title: "c", deleted: true },
                { id: 4, title: "d", deleted: false },
            ];
            const ids = (docs: Doc[]) => docs.map(doc => doc.id);

            expect(ids(await docRepo().createManyReturning(created, options))).toEqual([3, 4]);
            expect(ids(await docRepo().updateManyReturning({}, { deleted: true }, options))).toEqual([1, 2, 4]);
            expect(await deletedIds()).toEqual([1, 2, 3, 4]);
        },
    );

    it("should keep applying the filters to the relations", async () => {
        const { pages, owner } = await docRepo().update(
            { id: 1 },
            { deleted: true },
            { relations: { pages: true, owner: true } },
        );

        expect(pages.getItems().map(page => page.id)).toEqual([1, 2]);
        expect(owner!.name).toBe("o1");
    });

    it("should load the nested relations as it does for a visible record", async () => {
        const em = docOrm.em.fork();
        await em.insertMany(Owner, [{ id: 2, name: "o2", deleted: true }] as any);
        await em.insertMany(Doc, [{ id: 3, title: "c", owner: 2 }] as any);

        const options = { relations: { pages: { doc: true }, owner: true } } as any;
        const read = async (docId: number, data: object) => {
            const { pages, owner } = await docRepo().update({ id: docId }, data, options);

            return [pages.getItems().map(page => page.id), owner?.name];
        };

        for (const docId of [1, 2, 3]) {
            expect(await read(docId, { deleted: true })).toEqual(
                await (async () => {
                    await docOrm.em.fork().nativeUpdate(Doc, { id: docId }, { deleted: false }, { filters: false });

                    return read(docId, { title: "z" });
                })(),
            );
        }
    });

    it("should respect the filters option of the call", async () => {
        const { pages } = await docRepo().update({ id: 1 }, { deleted: true }, {
            relations: { pages: true },
            adapterOptions: { filters: { alive: false } },
        } as any);

        expect(pages.getItems().map(page => page.id)).toEqual([1, 2, 3]);
    });

    it("should keep select and relationsOptions on the relations", async () => {
        const doc = await docRepo().update(
            { id: 1 },
            { deleted: true },
            {
                select: { title: true, owner: { name: true }, pages: { text: true } },
                relationsOptions: { pages: { order: { text: "desc" }, where: { text: { not: "zzz" } } } },
            },
        );
        const paginated = await docRepo().update(
            { id: 2 },
            { deleted: true },
            {
                relations: { pages: true },
                relationsOptions: { pages: { order: { text: "desc" }, pagination: { limit: 1 } } },
            },
        );

        expect(keysOf(doc)).toEqual(["id", "owner", "pages", "title"]);
        expect(keysOf(doc.owner!)).toEqual(["id", "name"]);
        expect(doc.pages.getItems().map(page => page.text)).toEqual(["p2", "p1"]);
        expect(paginated.pages.getItems()).toEqual([]);
    });

    it("should paginate the relations", async () => {
        const { pages } = await docRepo().update(
            { id: 1 },
            { deleted: true },
            {
                relations: { pages: true },
                relationsOptions: { pages: { order: { text: "desc" }, pagination: { limit: 1 } } },
            },
        );

        expect(pages.getItems().map(page => page.text)).toEqual(["p2"]);
    });

    it("should sync what the user had loaded", async () => {
        const em = docOrm.em.fork();
        const doc = await em.findOneOrFail(Doc, 1, { populate: ["notes"] as any });

        await docRepo(em).update({ id: 1 }, { deleted: true, size: 9, notes: "n9" }, { select: { id: true } });
        expect([doc.deleted, doc.size, doc.notes]).toEqual([true, 9, "n9"]);
    });

    it("should sync the loaded collections of a hidden record", async () => {
        const em = docOrm.em.fork();
        const doc = await em.findOneOrFail(Doc, 1, { populate: ["pages"] as any });
        const data = { deleted: true, pages: [{ id: 1 }] } as any;

        await docRepo(em).update({ id: 1 }, data, { select: { id: true } });
        expect(doc.pages.getItems().map(page => page.id)).toEqual([1]);
    });

    it.each([{ relations: { pages: true } }, { select: { id: true } }])(
        "should keep the loaded collections editable with %j",
        async (options: any) => {
            const em = docOrm.em.fork();
            const doc = await em.findOneOrFail(Doc, 1, { populate: ["pages"] as any });

            await docRepo(em).update({ id: 1 }, { deleted: true, pages: [{ id: 1 }] } as any, options);
            doc.pages.add(em.create(Page, { id: 9, text: "p9", deleted: false } as any));
            await em.flush();

            expect(await docOrm.em.fork().count(Page, { doc: 1 }, { filters: false })).toBeGreaterThan(1);
        },
    );

    it("should not run more queries when no filter hides the record", async () => {
        queries.length = 0;
        await docRepo().update({ id: 1 }, { size: 5 }, { select: { id: true } });

        expect(queries.filter(query => /select|update/.test(query))).toHaveLength(3);
    });

    it("should keep throwing NOT_FOUND for a record hidden before the write", async () => {
        await docRepo().update({ id: 1 }, { deleted: true });

        await expect(docRepo().update({ id: 1 }, { size: 2 }, { select: { id: true } })).rejects.toMatchObject({
            code: "NOT_FOUND",
        });
    });
});

describe("optional to-one relations", () => {
    const byTitle = { title: "asc" } as const;

    const reviewers = async (options: Parameters<ReturnType<typeof postRepo>["findMany"]>[1], where?: object) =>
        (await postRepo().findMany(where, { order: byTitle, ...options })).map(p => `${p.title}:${reviewerOf(p)}`);

    const withAddress = async (options: Parameters<ReturnType<typeof postRepo>["findMany"]>[1]) =>
        (await postRepo().findMany(undefined, { order: byTitle, ...options })).map(reviewerAndStreet);

    describe("where", () => {
        it("should leave the relation null when the related record does not match", async () => {
            const result = await reviewers({
                relations: { reviewer: true },
                relationsOptions: { reviewer: { where: { name: "Bob" } } },
            });

            expect(result).toEqual(["p1:Bob", "p2:null", "p3:null", "p4:null", "p5:null"]);
        });

        it("should filter with the operators of the where", async () => {
            const result = await reviewers({
                relations: { reviewer: true },
                relationsOptions: { reviewer: { where: { name: { in: ["Bob", "Cy"] } } } },
            });

            expect(result).toEqual(["p1:Bob", "p2:Cy", "p3:null", "p4:null", "p5:null"]);
        });

        it("should filter without case", async () => {
            const result = await reviewers({
                relations: { reviewer: true },
                relationsOptions: { reviewer: { where: { name: { contains: "BO", ignoreCase: true } } } },
            });

            expect(result).toEqual(["p1:Bob", "p2:null", "p3:null", "p4:null", "p5:null"]);
        });

        it("should not filter the records that have the relation", async () => {
            const result = await postRepo().findMany(undefined, {
                relations: { reviewer: true },
                relationsOptions: { reviewer: { where: { name: "nobody" } } },
                order: byTitle,
            });

            expect(result.map(p => p.title)).toEqual(["p1", "p2", "p3", "p4", "p5"]);
        });

        it("should work with a select", async () => {
            const result = await postRepo().findMany(undefined, {
                select: { title: true, reviewer: { name: true } },
                relationsOptions: { reviewer: { where: { age: { gt: 35 } } } },
                order: byTitle,
            });

            expect(result.map(p => `${p.title}:${reviewerOf(p)}`)).toEqual([
                "p1:Bob",
                "p2:Cy",
                "p3:null",
                "p4:null",
                "p5:null",
            ]);
            expect(keysOf(result[0]!.reviewer!)).not.toContain("age");
        });

        it("should filter a to-one relation that is nested in another one", async () => {
            const result = await withAddress({
                relations: { reviewer: { address: true } },
                relationsOptions: {
                    reviewer: { relationsOptions: { address: { where: { street: { startsWith: "Rua" } } } } },
                },
            });

            // The reviewers stay, only their address is filtered.
            expect(result).toEqual(["p1:Bob/null", "p2:Cy/null", "p3:null/-", "p4:Ana/Rua A", "p5:null/-"]);
        });

        it("should filter a relation and the to-one relation nested in it", async () => {
            const result = await withAddress({
                relations: { reviewer: { address: true } },
                relationsOptions: {
                    reviewer: {
                        where: { age: { gt: 35 } },
                        relationsOptions: { address: { where: { street: { startsWith: "Av" } } } },
                    },
                },
            });

            expect(result).toEqual(["p1:Bob/Av B", "p2:Cy/null", "p3:null/-", "p4:null/-", "p5:null/-"]);
        });
    });

    describe("where of the root", () => {
        const titlesOf = async (where: object) =>
            (await postRepo().findMany(where, { order: byTitle })).map(p => p.title);

        it("should check whether the relation exists", async () => {
            expect(await titlesOf({ reviewer: { _with: {} } })).toEqual(["p1", "p2", "p4"]);
            expect(await titlesOf({ reviewer: { _without: {} } })).toEqual(["p3", "p5"]);
        });

        it("should filter by the related record, keeping the records without relation on _without", async () => {
            expect(await titlesOf({ reviewer: { _with: { name: "Bob" } } })).toEqual(["p1"]);
            expect(await titlesOf({ reviewer: { _without: { name: "Bob" } } })).toEqual(["p2", "p3", "p4", "p5"]);
        });

        it("should combine with the relationsOptions of the same relation", async () => {
            const result = await postRepo().findMany(
                { reviewer: { _with: { age: { gte: 40 } } } },
                {
                    relations: { reviewer: true },
                    relationsOptions: { reviewer: { where: { name: "Cy" } } },
                    order: byTitle,
                },
            );

            expect(result.map(p => `${p.title}:${reviewerOf(p)}`)).toEqual(["p1:null", "p2:Cy"]);
        });
    });

    describe("when the where of a relation filters an optional to-one relation that is also loaded with its own where", () => {
        const view = (users: User[]) =>
            users.map(u =>
                u.posts
                    .getItems()
                    .map(p => `${p.title}:${reviewerOf(p)}`)
                    .sort(),
            );

        type PostsOptions = NonNullable<VSRepoRelationsOptions<User>["posts"]>;

        // The root is limited to one user so that the reviewers (who are users too) are not also loaded as roots.
        const postsOf = async (root: string, posts: PostsOptions) =>
            view(
                await userRepo().findMany(
                    { name: root },
                    { relations: { posts: { reviewer: true } }, relationsOptions: { posts }, order: byName },
                ),
            )[0];

        const olderThan35 = { reviewer: { where: { age: { gt: 35 } } } };

        it("should select with _with and filter the loaded relation", async () => {
            const posts: PostsOptions = { where: { reviewer: { _with: {} } }, relationsOptions: olderThan35 };

            expect(await postsOf("Ana", posts)).toEqual(["p1:Bob", "p2:Cy"]);
            // p4 is selected because it has a reviewer (Ana), who is then left out of the load by the age.
            expect(await postsOf("Bob", posts)).toEqual(["p4:null"]);
        });

        it("should select with a filter on the related record", async () => {
            const posts: PostsOptions = {
                where: { reviewer: { _with: { name: { in: ["Bob", "Ana"] } } } },
                relationsOptions: olderThan35,
            };

            expect(await postsOf("Ana", posts)).toEqual(["p1:Bob"]);
            expect(await postsOf("Bob", posts)).toEqual(["p4:null"]);
        });

        it("should select with _without, keeping the records without relation", async () => {
            const posts: PostsOptions = {
                where: { reviewer: { _without: { name: "Bob" } } },
                relationsOptions: olderThan35,
            };

            expect(await postsOf("Ana", posts)).toEqual(["p2:Cy", "p3:null"]);
            expect(await postsOf("Bob", posts)).toEqual(["p4:null", "p5:null"]);
        });

        it("should keep the reference when the related record is also loaded as a root record (limitation)", async () => {
            const result = await userRepo().findMany(undefined, {
                relations: { posts: { reviewer: true } },
                relationsOptions: {
                    posts: { where: { reviewer: { _with: {} } }, relationsOptions: olderThan35 },
                },
                order: byName,
            });

            // Ana is a root record, so she is already loaded and Mikro ORM keeps her as the reviewer of p4.
            expect(view(result)).toEqual([["p1:Bob", "p2:Cy"], ["p4:Ana"], []]);
        });

        it("should select with _without on an empty filter", async () => {
            const result = await userRepo().findMany(undefined, {
                relations: { posts: { reviewer: true } },
                relationsOptions: {
                    posts: {
                        where: { reviewer: { _without: {} } },
                        relationsOptions: { reviewer: { where: { age: { gt: 35 } } } },
                    },
                },
                order: byName,
            });

            expect(view(result)).toEqual([["p3:null"], ["p5:null"], []]);
        });

        it("should work inside OR and NOT", async () => {
            const relationsOptions = { reviewer: { where: { age: { gt: 35 } } } };

            const or = await userRepo().findMany(undefined, {
                relations: { posts: { reviewer: true } },
                relationsOptions: {
                    posts: {
                        where: { OR: [{ reviewer: { _with: { name: "Cy" } } }, { title: "p5" }] },
                        relationsOptions,
                    },
                },
                order: byName,
            });
            const not = await userRepo().findMany(undefined, {
                relations: { posts: { reviewer: true } },
                relationsOptions: {
                    posts: { where: { NOT: { reviewer: { _with: {} } } }, relationsOptions },
                },
                order: byName,
            });

            expect(view(or)).toEqual([["p2:Cy"], ["p5:null"], []]);
            expect(view(not)).toEqual([["p3:null"], ["p5:null"], []]);
        });

        it("should work from a relation to the to-one relation nested in it", async () => {
            const result = await withAddress({
                relations: { reviewer: { address: true } },
                relationsOptions: {
                    reviewer: {
                        where: { address: { _with: {} } },
                        relationsOptions: { address: { where: { street: { startsWith: "Rua" } } } },
                    },
                },
            });

            // Bob has an address, so he stays as reviewer of p1, but his address does not match the load filter.
            expect(result).toEqual(["p1:Bob/null", "p2:null/-", "p3:null/-", "p4:Ana/Rua A", "p5:null/-"]);
        });

        it("should work from a relation to the nested to-one relation without case", async () => {
            const result = await withAddress({
                relations: { reviewer: { address: true } },
                relationsOptions: {
                    reviewer: {
                        where: { address: { _with: { street: { contains: "RUA", ignoreCase: true } } } },
                        relationsOptions: { address: { where: { city: { startsWith: "x", ignoreCase: true } } } },
                    },
                },
            });

            expect(result).toEqual(["p1:null/-", "p2:null/-", "p3:null/-", "p4:Ana/Rua A", "p5:null/-"]);
        });

        it("should select with _without on the nested relation", async () => {
            const result = await withAddress({
                relations: { reviewer: { address: true } },
                relationsOptions: {
                    reviewer: {
                        where: { address: { _without: {} } },
                        relationsOptions: { address: { where: { street: "Rua A" } } },
                    },
                },
            });

            // Only Cy has no address, so only p2 keeps its reviewer.
            expect(result).toEqual(["p1:null/-", "p2:Cy/null", "p3:null/-", "p4:null/-", "p5:null/-"]);
        });
    });
});

describe("select of embedded properties", () => {
    class Country {
        id!: number;
        name!: string;
        code!: string;
    }
    class Location {
        street!: string;
        city!: string;
        country?: Country | null;
    }
    class Writer {
        id!: number;
        name!: string;
        location!: Location;
        extra?: Location | null;
        places?: Location[];
        boss?: Writer | null;
    }

    const str = { type: "string" } as const;
    let orm: MikroORM;

    const repo = () => new VSRepoMikroOrmAdapter<Writer>(orm.em.fork(), { entity: Writer });
    const read = async (select: any, relationsOptions?: any) =>
        wrap((await repo().findOne({ id: 2 }, { select, relationsOptions }))!).toObject();

    beforeAll(async () => {
        orm = await MikroORM.init({
            dbName: ":memory:",
            entities: [
                new EntitySchema<Country>({
                    class: Country,
                    properties: { id: { type: "number", primary: true }, name: str, code: str },
                }),
                new EntitySchema<Location>({
                    class: Location,
                    embeddable: true,
                    properties: {
                        street: str,
                        city: str,
                        country: { kind: "m:1", entity: () => Country, nullable: true },
                    },
                }),
                new EntitySchema<Writer>({
                    class: Writer,
                    properties: {
                        id: { type: "number", primary: true },
                        name: str,
                        location: { kind: "embedded", entity: () => Location },
                        extra: { kind: "embedded", entity: () => Location, object: true, nullable: true },
                        places: { kind: "embedded", entity: () => Location, array: true, nullable: true },
                        boss: { kind: "m:1", entity: () => Writer, nullable: true },
                    },
                }),
            ],
        });
    });

    afterAll(async () => {
        await orm.close();
    });

    beforeEach(async () => {
        await orm.schema.refresh();
        const em = orm.em.fork();
        em.create(Country, { id: 1, name: "Brasil", code: "BR" });
        const location = (city: string) => ({ street: `Rua ${city}`, city });
        em.create(Writer, { id: 1, name: "Ana", location: { ...location("SP"), country: 1 as any } });
        em.create(Writer, {
            id: 2,
            name: "Bob",
            location: { ...location("RJ"), country: 1 as any },
            extra: location("BH"),
            places: [location("X"), location("Y")],
            boss: 1 as any,
        });
        await em.flush();
    });

    it("should load only the selected fields", async () => {
        expect(await read({ name: true, location: { city: true } })).toEqual({
            id: 2,
            name: "Bob",
            location: { city: "RJ" },
        });
    });

    it("should load the whole embedded with true or an empty select", async () => {
        const location = { street: "Rua RJ", city: "RJ", country: 1 };

        expect(await read({ location: true })).toEqual({ id: 2, location });
        expect(await read({ location: {} })).toEqual({ id: 2, location });
    });

    it("should load a relation of the embedded", async () => {
        expect(await read({ location: { country: { name: true } } })).toEqual({
            id: 2,
            location: { country: { id: 1, name: "Brasil" } },
        });
        expect(await read({ location: { city: true, country: true } })).toEqual({
            id: 2,
            location: { city: "RJ", country: { id: 1, name: "Brasil", code: "BR" } },
        });
    });

    it("should load the embedded of a relation", async () => {
        expect(await read({ boss: { location: { city: true } } })).toEqual({
            id: 2,
            boss: { id: 1, location: { city: "SP" } },
        });
    });

    it("should not lose the data of an embedded stored as JSON", async () => {
        const [json, array] = [await read({ extra: { city: true } }), await read({ places: { city: true } })] as any[];

        expect(json.extra.city).toBe("BH");
        expect(array.places.map((place: Location) => place.city)).toEqual(["X", "Y"]);
    });

    it("should write the other fields correctly after a write with such a select", async () => {
        const em = orm.em.fork();
        const adapter = new VSRepoMikroOrmAdapter<Writer>(em, { entity: Writer });

        const updated = await adapter.update({ id: 2 }, { location: { city: "POA" } } as any, {
            select: { location: { city: true } } as any,
        });

        expect(updated.location.city).toBe("POA");
        updated.location.city = "CWB";
        await em.flush();
        expect(
            await orm.em.getConnection().execute("select location_street s, location_city c from writer where id = 2"),
        ).toEqual([{ s: "Rua RJ", c: "CWB" }]);
    });
});

describe("relationsOptions of relations that depend on each other", () => {
    class Country {
        id!: number;
        name!: string;
    }

    class Home {
        street!: string;
        country?: Country | null;
    }

    class Writer {
        id!: number;
        name!: string;
        age!: number;
        home?: Home | null;
        boss?: Writer | null;
        badge?: Badge | null;
        articles = new Collection<Article>(this);
        articlesDesc = new Collection<Article>(this);
    }

    class Badge {
        id!: number;
        code!: string;
        writer!: Writer;
    }

    class Article {
        id!: number;
        title!: string;
        author!: Writer;
        reviewer?: Writer | null;
        cover?: Cover | null;
        notes = new Collection<Note>(this);
        labels = new Collection<Label>(this);
    }

    class Cover {
        id!: number;
        color!: string;
        article!: Article;
    }

    class Note {
        id!: number;
        text!: string;
        article!: Article;
    }

    class Label {
        id!: number;
        name!: string;
        articles = new Collection<Article>(this);
    }

    const id = { type: "number", primary: true } as const;
    const text = { type: "string" } as const;

    let library: MikroORM;
    const queries: string[] = [];

    const repo = <T extends object>(entity: new () => T, em = library.em.fork()) =>
        new VSRepoMikroOrmAdapter<any>(em, { entity }) as any;
    const ids = (list: any): number[] => (list.getItems ? list.getItems() : list).map((item: any) => item.id);

    beforeAll(async () => {
        library = await MikroORM.init({
            dbName: ":memory:",
            logger: message => queries.push(message),
            debug: ["query"],
            colors: false,
            entities: [
                new EntitySchema<Country>({ class: Country, properties: { id, name: text } }),
                new EntitySchema<Home>({
                    class: Home,
                    embeddable: true,
                    properties: { street: text, country: { kind: "m:1", entity: () => Country, nullable: true } },
                }),
                new EntitySchema<Writer>({
                    class: Writer,
                    properties: {
                        id,
                        name: text,
                        age: { type: "number" },
                        home: { kind: "embedded", entity: () => Home, nullable: true },
                        boss: { kind: "m:1", entity: () => Writer, nullable: true },
                        badge: { kind: "1:1", entity: () => Badge, mappedBy: "writer", nullable: true },
                        articles: { kind: "1:m", entity: () => Article, mappedBy: "author" },
                        articlesDesc: {
                            kind: "1:m",
                            entity: () => Article,
                            mappedBy: "author",
                            orderBy: { title: "desc" },
                        },
                    },
                }),
                new EntitySchema<Badge>({
                    class: Badge,
                    properties: {
                        id,
                        code: text,
                        writer: { kind: "1:1", entity: () => Writer, inversedBy: "badge", owner: true },
                    },
                }),
                new EntitySchema<Article>({
                    class: Article,
                    properties: {
                        id,
                        title: text,
                        author: { kind: "m:1", entity: () => Writer },
                        reviewer: { kind: "m:1", entity: () => Writer, nullable: true },
                        cover: { kind: "1:1", entity: () => Cover, mappedBy: "article", nullable: true },
                        notes: { kind: "1:m", entity: () => Note, mappedBy: "article" },
                        labels: { kind: "m:n", entity: () => Label, inversedBy: "articles", fixedOrder: true },
                    },
                }),
                new EntitySchema<Cover>({
                    class: Cover,
                    properties: {
                        id,
                        color: text,
                        article: { kind: "1:1", entity: () => Article, inversedBy: "cover", owner: true },
                    },
                }),
                new EntitySchema<Note>({
                    class: Note,
                    properties: { id, text, article: { kind: "m:1", entity: () => Article } },
                }),
                new EntitySchema<Label>({
                    class: Label,
                    properties: {
                        id,
                        name: text,
                        articles: { kind: "m:n", entity: () => Article, mappedBy: "labels" },
                    },
                }),
            ],
        });
    });

    afterAll(async () => {
        await library.close();
    });

    // Articles 1 to 4 are by Ana, reviewed by Cid, Bob, Bob and nobody. Article 1 has three notes, 2 has two and 4 has one.
    beforeEach(async () => {
        await library.schema.refresh();

        const em = library.em.fork();

        await em.insertMany(Country, [{ id: 1, name: "Brasil" }]);
        em.create(Writer, { id: 1, name: "Ana", age: 30, home: { street: "A", country: 1 as any } });
        await em.flush();
        await em.insertMany(Writer, [
            { id: 2, name: "Bob", age: 40, boss: 1 },
            { id: 3, name: "Cid", age: 40, boss: 2 },
        ]);
        await em.insertMany(Badge, [
            { id: 1, code: "AAA", writer: 1 },
            { id: 2, code: "BBB", writer: 2 },
        ]);
        await em.insertMany(Article, [
            { id: 1, title: "a1", author: 1, reviewer: 3 },
            { id: 2, title: "a2", author: 1, reviewer: 2 },
            { id: 3, title: "a3", author: 1, reviewer: 2 },
            { id: 4, title: "a4", author: 1 },
        ]);
        await em.insertMany(Cover, [
            { id: 1, color: "red", article: 1 },
            { id: 2, color: "blue", article: 2 },
        ]);
        await em.insertMany(Note, [
            { id: 1, text: "z", article: 1 },
            { id: 2, text: "y", article: 1 },
            { id: 3, text: "x", article: 1 },
            { id: 4, text: "c", article: 2 },
            { id: 5, text: "b", article: 2 },
            { id: 6, text: "a", article: 4 },
        ]);
        await em.insertMany(Label, [
            { id: 1, name: "red" },
            { id: 2, name: "green" },
            { id: 3, name: "blue" },
        ]);

        // The fixed order of the labels of article 1 is 3, 1, 2.
        for (const [article, label] of [
            [1, 3],
            [1, 1],
            [1, 2],
            [2, 1],
            [3, 1],
        ] as const) {
            (await em.findOneOrFail(Article, article, { populate: ["labels"] })).labels.add(
                em.getReference(Label, label),
            );
            await em.flush();
        }

        queries.length = 0;
    });

    describe("where of a relation that filters by another relation", () => {
        it.each<[string, object, number[]]>([
            ["_some", { notes: { _some: { text: "a" } } }, [4]],
            ["_none", { notes: { _none: {} } }, [3]],
            ["_every", { notes: { _every: { text: { in: ["a", "b", "c"] } } } }, [2, 3, 4]],
            ["_with", { reviewer: { _with: { name: "Bob" } } }, [2, 3]],
            ["_without", { reviewer: { _without: {} } }, [4]],
            ["scalar and _some", { title: { not: "a1" }, notes: { _some: {} } }, [2, 4]],
            ["ignoreCase", { title: { equals: "A3", ignoreCase: true } }, [3]],
            ["OR", { OR: [{ title: "a3" }, { notes: { _some: { text: "a" } } }] }, [3, 4]],
            ["empty OR", { OR: [] }, []],
        ])("should filter a 1:m and a m:n with %s", async (_case, where, expected) => {
            const options = { articles: { where, order: { id: "asc" } } };
            const [ana] = await repo(Writer).findMany(
                { id: 1 },
                { relations: { articles: true }, relationsOptions: options },
            );
            const [red] = await repo(Label).findMany(
                { id: 1 },
                { relations: { articles: true }, relationsOptions: options },
            );

            expect(ids(ana.articles)).toEqual(expected);
            expect(ids(red.articles)).toEqual(expected.filter(article => article !== 4));
        });

        it("should filter also when the filtered relation is loaded", async () => {
            const [ana] = await repo(Writer).findMany(
                { id: 1 },
                {
                    relations: { articles: { notes: true, reviewer: true } },
                    relationsOptions: {
                        articles: {
                            where: { notes: { _some: { text: "z" } }, reviewer: { _with: { name: "Cid" } } },
                            relationsOptions: { notes: { order: { text: "asc" } } },
                        },
                    },
                },
            );

            expect(ids(ana.articles)).toEqual([1]);
            expect(ana.articles[0].reviewer.name).toBe("Cid");
            expect(ids(ana.articles[0].notes)).toEqual([3, 2, 1]);
        });

        it("should filter an inverse 1:1", async () => {
            const badgeOf = async (code: string) =>
                (
                    await repo(Writer).findOne(
                        { id: 1 },
                        {
                            relations: { badge: true },
                            relationsOptions: { badge: { where: { code: { equals: code, ignoreCase: true } } } },
                        },
                    )
                ).badge;

            expect(await badgeOf("zzz")).toBeNull();
            expect((await badgeOf("aaa")).id).toBe(1);
        });
    });

    describe("where of a relation and the records that have it", () => {
        it("should not leave out a root record, with a m:1", async () => {
            const found = await repo(Writer).findMany(
                { boss: { _with: { name: "Ana" } } },
                { relations: { boss: true }, relationsOptions: { boss: { where: { age: { gt: 35 } } } } },
            );

            expect(ids(found)).toEqual([2]);
            expect(found[0].boss).toBeNull();
        });

        it.each(["findMany", "updateManyReturning", "deleteManyReturning"])(
            "should not leave out a root record in %s, with an inverse 1:1",
            async method => {
                const where = { badge: { _with: { code: "BBB" } } };
                const options = {
                    relations: { badge: true },
                    relationsOptions: { badge: { where: { code: "CCC" } } },
                };
                const target = repo(Writer) as any;

                if (method === "deleteManyReturning") {
                    await library.em.fork().nativeUpdate(Article, { id: { $in: [2, 3] } }, { reviewer: null });
                    await library.em.fork().nativeUpdate(Writer, { id: 3 }, { boss: null });
                }

                const args = method === "updateManyReturning" ? [where, { age: 41 }, options] : [where, options];
                const deleting = target[method](...args);

                if (method === "deleteManyReturning") {
                    // The badge still points to the record, so the DELETE fails, but only if the record was found.
                    await expect(deleting).rejects.toMatchObject({ code: "FOREIGN_KEY_VIOLATION" });
                    return;
                }

                const found = await deleting;

                expect(ids(found)).toEqual([2]);
                expect(found[0].badge).toBeNull();
            },
        );

        it("should keep the order and the pagination of the root", async () => {
            const found = await repo(Writer).findMany(
                { boss: { _with: {} } },
                {
                    relations: { boss: true },
                    relationsOptions: { boss: { where: { name: "nobody" } } },
                    order: [{ boss: { name: "desc" } }, { id: "asc" }],
                    pagination: { limit: 1 },
                },
            );

            expect(ids(found)).toEqual([3]);
        });

        it("should filter a to-one whose record is also loaded by another relation of the call", async () => {
            await library.em.fork().nativeUpdate(Article, { id: 1 }, { reviewer: 1 });

            const [article] = await repo(Article).findMany(
                { id: 1 },
                {
                    relations: { author: { badge: true }, reviewer: true },
                    relationsOptions: { reviewer: { where: { name: "Bob" } } },
                },
            );

            expect(article.author.badge.code).toBe("AAA");
            expect(article.reviewer).toBeNull();
        });

        it("should not leave out a nested record", async () => {
            const [ana] = await repo(Writer).findMany(
                { id: 1 },
                {
                    relations: { articles: { cover: true } },
                    relationsOptions: {
                        articles: {
                            where: { cover: { _with: { color: "red" } } },
                            relationsOptions: { cover: { where: { color: "blue" } } },
                        },
                    },
                },
            );

            expect(ids(ana.articles)).toEqual([1]);
            expect(ana.articles[0].cover).toBeNull();
        });
    });

    describe("pagination of a relation and options of the nested one", () => {
        it.each<[string, object, object]>([
            ["the order of a 1:m", { notes: true }, { notes: { order: { text: "asc" } } }],
            ["the where of a 1:m", { notes: true }, { notes: { where: { text: { gte: "a" } } } }],
            ["the where of a m:n", { labels: true }, { labels: { where: { name: { contains: "e" } } } }],
            ["the where of an inverse 1:1", { cover: true }, { cover: { where: { color: "blue" } } }],
        ])("should limit the parents, with %s", async (_case, relations, relationsOptions) => {
            const options = {
                relations: { articles: relations },
                relationsOptions: { articles: { order: { id: "asc" }, pagination: { limit: 2 }, relationsOptions } },
            };
            const [ana] = await repo(Writer).findMany({ id: 1 }, options);
            const [red] = await repo(Label).findMany({ id: 1 }, options);

            expect(ids(ana.articles)).toEqual([1, 2]);
            expect(ids(red.articles)).toEqual([1, 2]);
        });

        it("should not limit a nested m:n without options", async () => {
            const [ana] = await repo(Writer).findMany(
                { id: 1 },
                {
                    relations: { articles: { labels: true } },
                    relationsOptions: { articles: { order: { id: "asc" }, pagination: { limit: 1 } } },
                },
            );

            expect(ids(ana.articles)).toEqual([1]);
            expect(ids(ana.articles[0].labels)).toEqual([3, 1, 2]);
        });

        it("should load a nested to-one of a limited relation in the same query", async () => {
            queries.length = 0;

            const [ana] = await repo(Writer).findMany(
                { id: 1 },
                {
                    relations: { articles: { reviewer: { badge: true } } },
                    relationsOptions: { articles: { order: { id: "asc" }, pagination: { limit: 2 } } },
                },
            );

            expect(queries).toHaveLength(2);
            expect(ids(ana.articles)).toEqual([1, 2]);
            expect(ana.articles[0].reviewer).toMatchObject({ name: "Cid", badge: null });
            expect(ana.articles[1].reviewer).toMatchObject({ name: "Bob", badge: { code: "BBB" } });
        });

        it("should paginate both", async () => {
            const [ana] = await repo(Writer).findMany(
                { id: 1 },
                {
                    relations: { articles: { notes: true } },
                    relationsOptions: {
                        articles: {
                            order: { id: "desc" },
                            pagination: { limit: 2, offset: 2 },
                            relationsOptions: { notes: { order: { text: "asc" }, pagination: { limit: 1 } } },
                        },
                    },
                },
            );

            expect(ids(ana.articles)).toEqual([2, 1]);
            expect(ana.articles.getItems().map((article: Article) => ids(article.notes))).toEqual([[5], [3]]);
        });
    });

    describe("order", () => {
        it("should keep the priority of a list that repeats a relation", async () => {
            await library.em.fork().nativeUpdate(Article, { id: 1 }, { title: "a9" });

            const [ana] = await repo(Writer).findMany(
                { id: 1 },
                {
                    relations: { articles: true },
                    relationsOptions: {
                        articles: {
                            where: { reviewer: { _with: {} } },
                            order: [{ reviewer: { age: "asc" } }, { title: "desc" }, { reviewer: { name: "asc" } }],
                        },
                    },
                },
            );

            expect(ids(ana.articles)).toEqual([1, 3, 2]);
        });

        it("should keep the order of the metadata and the fixed order when only the nested relation is ordered", async () => {
            const [ana] = await repo(Writer).findMany(
                { id: 1 },
                {
                    relations: { articlesDesc: { notes: true, labels: { articles: true } } },
                    relationsOptions: {
                        articlesDesc: {
                            relationsOptions: {
                                notes: { order: { text: "asc" } },
                                labels: { relationsOptions: { articles: { order: { id: "desc" } } } },
                            },
                        },
                    },
                },
            );

            const [, , , first] = ana.articlesDesc.getItems();

            expect(ids(ana.articlesDesc)).toEqual([4, 3, 2, 1]);
            expect(ids(first.notes)).toEqual([3, 2, 1]);
            expect(ids(first.labels)).toEqual([3, 1, 2]);
            expect(ids(first.labels[1].articles)).toEqual([3, 2, 1]);
        });
    });

    describe("result", () => {
        const options = {
            relationsOptions: {
                articles: {
                    where: { id: { lte: 2 } },
                    order: { id: "desc" },
                    relationsOptions: { notes: { order: { text: "asc" }, pagination: { limit: 1 } } },
                },
            },
        } as const;
        const relations = { boss: true, articles: { notes: true, reviewer: true } } as const;
        const select = {
            name: true,
            articles: { title: true, notes: { text: true }, reviewer: { name: true } },
        } as const;

        const selected = {
            id: 1,
            name: "Ana",
            articles: [
                { id: 2, title: "a2", reviewer: { id: 2, name: "Bob" }, notes: [{ id: 5, text: "b" }] },
                { id: 1, title: "a1", reviewer: { id: 3, name: "Cid" }, notes: [{ id: 3, text: "x" }] },
            ],
        };

        it.each([undefined, { disableIdentityMap: true }, { refresh: true }])(
            "should serialize only what was selected, with %j",
            async adapterOptions => {
                const [ana] = await repo(Writer).findMany({ id: 1 }, { ...options, select, adapterOptions });
                const json = JSON.parse(JSON.stringify(ana));

                for (const article of json.articles) for (const note of article.notes) delete note.article;
                for (const article of json.articles) delete article.author;

                expect(json).toEqual(selected);
            },
        );

        it("should serialize every relation", async () => {
            const [ana] = await repo(Writer).findMany({ id: 1 }, { ...options, relations });
            const json = JSON.parse(JSON.stringify(ana));

            expect(json.articles.map((article: any) => [article.reviewer.name, article.notes[0].text])).toEqual([
                ["Bob", "b"],
                ["Cid", "x"],
            ]);
        });

        it("should leave the identity map untouched with disableIdentityMap", async () => {
            const em = library.em.fork();

            await repo(Writer, em).findMany(
                { id: 1 },
                { ...options, relations, adapterOptions: { disableIdentityMap: true } },
            );

            expect([...(em.getUnitOfWork().getIdentityMap() as Iterable<object>)]).toEqual([]);
        });

        it("should run one query per relation with options", async () => {
            await repo(Writer).findMany({ id: 1 }, { ...options, relations });

            expect(queries).toHaveLength(3);
        });

        it("should not write anything when the loaded entity is flushed", async () => {
            const em = library.em.fork();

            await repo(Writer, em).findMany({ id: 1 }, { ...options, relations });
            await repo(Article, em).findMany(
                {},
                {
                    relations: { labels: true, reviewer: true, cover: true },
                    relationsOptions: {
                        labels: { where: { name: "red" } },
                        reviewer: { where: { name: "nobody" } },
                        cover: { where: { color: "none" } },
                    },
                },
            );
            queries.length = 0;
            await em.flush();

            expect(queries).toEqual([]);
        });

        it.each(["update", "save"])("should apply the options to the result of %s", async method => {
            const target = repo(Writer) as any;
            const args = method === "save" ? [{ id: 1, age: 31 }] : [{ id: 1 }, { age: 31 }];
            const ana = await target[method](...args, { ...options, relations });

            expect(ana.age).toBe(31);
            expect(ids(ana.articles)).toEqual([2, 1]);
            expect(ids(ana.articles[0].notes)).toEqual([5]);
        });

        it("should keep loading the relation of an embedded", async () => {
            const countryOf = async (name: string) =>
                (
                    await repo(Writer).findOne(
                        { id: 1 },
                        {
                            select: { home: { street: true, country: { name: true } } },
                            relationsOptions: { home: { relationsOptions: { country: { where: { name } } } } } as any,
                        },
                    )
                ).home.country;

            expect((await countryOf("Brasil")).name).toBe("Brasil");
        });
    });
});

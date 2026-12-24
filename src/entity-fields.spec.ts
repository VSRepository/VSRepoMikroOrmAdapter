import { Collection, EntitySchema, MikroORM } from "@mikro-orm/sqlite";
import { DynamicMethod, VSLogLevel, VSRepoError, VSRepository } from "vsrepo";
import { VSRepoMikroOrmAdapter } from "./mikro-orm.adapter.js";
import "reflect-metadata";

class Address {
    street!: string;
    city!: string;
}

class Profile {
    id!: number;
    bio!: string;
}

class Passport {
    id!: number;
    code!: string;
    user!: User;
}

class Tag {
    id!: number;
    label!: string;
    users = new Collection<User>(this);
}

class Post {
    id!: number;
    title!: string;
    author!: User;
}

class User {
    id!: number;
    name!: string;
    age!: number;
    address!: Address;
    boss?: User | null;
    profile?: Profile | null;
    passport?: Passport | null;
    posts = new Collection<Post>(this);
    tags = new Collection<Tag>(this);
}

const AddressSchema = new EntitySchema<Address>({
    class: Address,
    embeddable: true,
    properties: { street: { type: "string" }, city: { type: "string" } },
});

const ProfileSchema = new EntitySchema<Profile>({
    class: Profile,
    properties: { id: { type: "number", primary: true }, bio: { type: "string" } },
});

const PassportSchema = new EntitySchema<Passport>({
    class: Passport,
    properties: {
        id: { type: "number", primary: true },
        code: { type: "string" },
        user: { kind: "1:1", entity: () => User, owner: true },
    },
});

const TagSchema = new EntitySchema<Tag>({
    class: Tag,
    properties: {
        id: { type: "number", primary: true },
        label: { type: "string" },
        users: { kind: "m:n", entity: () => User, mappedBy: "tags" },
    },
});

const PostSchema = new EntitySchema<Post>({
    class: Post,
    properties: {
        id: { type: "number", primary: true },
        title: { type: "string" },
        author: { kind: "m:1", entity: () => User },
    },
});

const UserSchema = new EntitySchema<User>({
    class: User,
    properties: {
        id: { type: "number", primary: true },
        name: { type: "string" },
        age: { type: "number" },
        address: { kind: "embedded", entity: () => Address },
        boss: { kind: "m:1", entity: () => User, nullable: true },
        profile: { kind: "1:1", entity: () => Profile, owner: true, nullable: true },
        passport: { kind: "1:1", entity: () => Passport, mappedBy: "user", nullable: true },
        posts: { kind: "1:m", entity: () => Post, mappedBy: "author" },
        tags: { kind: "m:n", entity: () => Tag, owner: true },
    },
});

class ValidUserRepository extends VSRepository<User, number> {
    constructor(adapter: VSRepoMikroOrmAdapter<User>) {
        super({ adapter, logLevel: VSLogLevel.NONE });
    }

    @DynamicMethod()
    declare findByName: (name: string) => Promise<User[]>;

    @DynamicMethod()
    declare findByNameOrderByAgeDesc: (name: string) => Promise<User[]>;

    @DynamicMethod()
    declare findByBoss: (boss: number) => Promise<User[]>;

    @DynamicMethod()
    declare findByBossWithName: (name: string) => Promise<User[]>;

    @DynamicMethod()
    declare findByPostsSomeTitle: (title: string) => Promise<User[]>;

    @DynamicMethod()
    declare findByPassportWithUser: (user: number) => Promise<User[]>;

    @DynamicMethod()
    declare findByProfileWithBio: (bio: string) => Promise<User[]>;

    @DynamicMethod()
    declare findByAddressWithCity: (city: string) => Promise<User[]>;
}

class ValidPostRepository extends VSRepository<Post, number> {
    constructor(adapter: VSRepoMikroOrmAdapter<Post>) {
        super({ adapter, logLevel: VSLogLevel.NONE });
    }

    @DynamicMethod()
    declare findByAuthor: (author: number) => Promise<Post[]>;

    @DynamicMethod()
    declare findByAuthorWithName: (name: string) => Promise<Post[]>;

    @DynamicMethod()
    declare findByAuthorWithBoss: (boss: number) => Promise<Post[]>;

    @DynamicMethod()
    declare findByAuthorWithPosts: (post: number) => Promise<Post[]>;

    @DynamicMethod()
    declare findByAuthorWithPassport: (passport: number) => Promise<Post[]>;

    @DynamicMethod()
    declare findByAuthorWithTags: (tag: number) => Promise<Post[]>;
}

let orm: MikroORM;

const userAdapter = () => new VSRepoMikroOrmAdapter<User>(orm.em.fork(), { entity: User });
const postAdapter = () => new VSRepoMikroOrmAdapter<Post>(orm.em.fork(), { entity: Post });

const names = (users: User[]) => users.map(user => user.name).sort();

let ana: User;
let bruno: User;
let passport: Passport;
let tag: Tag;
let brunoPost: Post;

beforeAll(async () => {
    orm = await MikroORM.init({
        dbName: ":memory:",
        entities: [UserSchema, AddressSchema, ProfileSchema, PassportSchema, PostSchema, TagSchema],
        allowGlobalContext: true,
    });
});

afterAll(async () => {
    await orm.close();
});

beforeEach(async () => {
    await orm.schema.refresh();

    const em = orm.em.fork();

    ana = em.create(User, {
        name: "Ana",
        age: 40,
        address: { street: "A", city: "Rio" },
        profile: em.create(Profile, { bio: "hello" }),
    });
    bruno = em.create(User, { name: "Bruno", age: 30, address: { street: "B", city: "SP" }, boss: ana });
    passport = em.create(Passport, { code: "X1", user: bruno });
    tag = em.create(Tag, { label: "vip" });
    bruno.tags.add(tag);
    em.create(Post, { title: "p1", author: ana });
    brunoPost = em.create(Post, { title: "p2", author: bruno });

    await em.flush();
});

const catchError = (fn: () => unknown): VSRepoError => {
    try {
        fn();
    } catch (error) {
        return error as VSRepoError;
    }

    throw new Error("Expected the function to throw");
};

describe("VSRepoMikroOrmAdapter - getEntityFields", () => {
    it("should describe the entity from MikroORM's metadata", () => {
        const fields = userAdapter().getEntityFields();

        expect([...fields.scalarFields].sort()).toEqual(["age", "id", "name"]);
        expect(Object.keys(fields.relations!).sort()).toEqual([
            "address",
            "boss",
            "passport",
            "posts",
            "profile",
            "tags",
        ]);
    });

    describe("getEntityReference", () => {
        it("should be the class, whether the entity is given as a class, a name or a schema", () => {
            const referenceOf = (entity: any) =>
                new VSRepoMikroOrmAdapter<User>(orm.em.fork(), { entity }).getEntityReference();

            expect(referenceOf(User)).toBe(User);
            expect(referenceOf("User")).toBe(User);
            expect(referenceOf(UserSchema)).toBe(User);
        });

        it("should match the entityReference of the relations to the entity", () => {
            const { relations } = userAdapter().getEntityFields();

            expect(relations!.posts!.entityReference).toBe(postAdapter().getEntityReference());
            expect(postAdapter().getEntityFields().relations!.author!.entityReference).toBe(
                userAdapter().getEntityReference(),
            );
            expect(relations!.boss!.entityReference).toBe(User);
            expect(relations!.tags!.entityReference).toBe(Tag);
            expect(relations!.passport!.entityReference).toBe(Passport);
        });

        it("should leave the entityReference out of embedded properties", () => {
            expect(userAdapter().getEntityFields().relations!.address).not.toHaveProperty("entityReference");
        });
    });

    describe("dynamic methods validation", () => {
        it("should accept dynamic methods that match the entity", () => {
            expect(() => new ValidUserRepository(userAdapter())).not.toThrow();
            expect(() => new ValidPostRepository(postAdapter())).not.toThrow();
        });

        it("should filter a to-one relation directly by its key", async () => {
            const repo = new ValidUserRepository(userAdapter());

            expect(names(await repo.findByBoss(ana.id))).toEqual(["Bruno"]);
        });

        it("should filter by the key of a to-one relation of the related entity", async () => {
            const posts = new ValidPostRepository(postAdapter());
            const users = new ValidUserRepository(userAdapter());

            expect((await posts.findByAuthor(ana.id)).map(post => post.title)).toEqual(["p1"]);
            expect((await posts.findByAuthorWithBoss(ana.id)).map(post => post.title)).toEqual(["p2"]);
            expect(names(await users.findByPassportWithUser(bruno.id))).toEqual(["Bruno"]);
        });

        it("should filter by the key of any kind of relation of the related entity", async () => {
            const posts = new ValidPostRepository(postAdapter());
            const titles = async (promise: Promise<Post[]>) => (await promise).map(post => post.title);

            // 1:m (Post -> author -> posts), 1:1 inverse (author -> passport) and m:n (author -> tags)
            expect(await titles(posts.findByAuthorWithPosts(brunoPost.id))).toEqual(["p2"]);
            expect(await titles(posts.findByAuthorWithPassport(passport.id))).toEqual(["p2"]);
            expect(await titles(posts.findByAuthorWithTags(tag.id))).toEqual(["p2"]);
        });

        it("should run the relation modifiers", async () => {
            const repo = new ValidUserRepository(userAdapter());
            const posts = new ValidPostRepository(postAdapter());

            expect(names(await repo.findByBossWithName("Ana"))).toEqual(["Bruno"]);
            expect(names(await repo.findByPostsSomeTitle("p2"))).toEqual(["Bruno"]);
            expect(names(await repo.findByProfileWithBio("hello"))).toEqual(["Ana"]);
            expect((await posts.findByAuthorWithName("Bruno")).map(post => post.title)).toEqual(["p2"]);
        });

        it("should filter by a field of an embedded property", async () => {
            const repo = new ValidUserRepository(userAdapter());

            expect(names(await repo.findByAddressWithCity("Rio"))).toEqual(["Ana"]);
        });

        it("should report typos when the repository is created, all at once", () => {
            class InvalidRepository extends VSRepository<User, number> {
                constructor(adapter: VSRepoMikroOrmAdapter<User>) {
                    super({ adapter, logLevel: VSLogLevel.NONE });
                }

                @DynamicMethod()
                declare findByBos: (boss: number) => Promise<User[]>;

                @DynamicMethod()
                declare findByBossWithNmae: (name: string) => Promise<User[]>;

                @DynamicMethod()
                declare findByPostsWithTitle: (title: string) => Promise<User[]>;

                @DynamicMethod()
                declare findByNameOrderByBoss: (name: string) => Promise<User[]>;

                @DynamicMethod()
                declare findByAddressWithCty: (city: string) => Promise<User[]>;
            }

            const error = catchError(() => new InvalidRepository(userAdapter()));

            expect(error.message).toContain("(5 problem(s))");
            expect(error.message).toContain("the field 'bos' was not found. Did you mean 'boss'?");
            expect(error.message).toContain(
                "the field 'nmae' was not found in the relation 'boss'. Did you mean 'name'?",
            );
            expect(error.message).toContain("'With' only applies to to-one relations, but 'posts' is a to-many");
            expect(error.message).toContain("cannot order by 'boss' because it is a relation");
            expect(error.message).toContain("the field 'cty' was not found in the relation 'address'");
        });

        it("should let the validation be disabled", () => {
            class LooseRepository extends VSRepository<User, number> {
                constructor(adapter: VSRepoMikroOrmAdapter<User>) {
                    super({ adapter, logLevel: VSLogLevel.NONE, validateDynamicMethods: false, registerEntity: false });
                }

                @DynamicMethod()
                declare findByBos: (boss: number) => Promise<User[]>;
            }

            expect(() => new LooseRepository(userAdapter())).not.toThrow();
        });
    });
});

import { Collection, EntitySchema, MikroORM } from "@mikro-orm/sqlite";
import { describeEntityFields } from "./entity-fields.util.js";

class Address {
    street!: string;
    city!: string;
}

class Profile {
    id!: number;
    bio!: string;
    user?: User;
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

/** `Group.members` is a unidirectional m:n: `Member` doesn't declare it, so MikroORM adds a synthetic property to it. */
class Member {
    id!: number;
    email!: string;
}

class Group {
    id!: number;
    name!: string;
    members = new Collection<Member>(this);
}

class User {
    id!: number;
    name!: string;
    role!: string;
    meta!: object;
    full?: string;
    temp?: string;
    address!: Address;
    history!: Address[];
    profile?: Profile;
    passport?: Passport;
    boss?: User;
    tags = new Collection<Tag>(this);
    posts = new Collection<Post>(this);
}

const AddressSchema = new EntitySchema<Address>({
    class: Address,
    embeddable: true,
    properties: { street: { type: "string" }, city: { type: "string" } },
});

const ProfileSchema = new EntitySchema<Profile>({
    class: Profile,
    properties: {
        id: { type: "number", primary: true },
        bio: { type: "string" },
        user: { kind: "1:1", entity: () => User, mappedBy: "profile" },
    },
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

const MemberSchema = new EntitySchema<Member>({
    class: Member,
    properties: { id: { type: "number", primary: true }, email: { type: "string" } },
});

const GroupSchema = new EntitySchema<Group>({
    class: Group,
    properties: {
        id: { type: "number", primary: true },
        name: { type: "string" },
        members: { kind: "m:n", entity: () => Member, owner: true },
    },
});

const UserSchema = new EntitySchema<User>({
    class: User,
    properties: {
        id: { type: "number", primary: true },
        name: { type: "string" },
        role: { enum: true, items: () => ["admin", "member"] },
        meta: { type: "json" },
        full: { type: "string", formula: "name || 'x'", nullable: true },
        temp: { type: "string", persist: false, nullable: true },
        address: { kind: "embedded", entity: () => Address },
        history: { kind: "embedded", entity: () => Address, array: true },
        profile: { kind: "1:1", entity: () => Profile, owner: true, nullable: true },
        passport: { kind: "1:1", entity: () => Passport, mappedBy: "user", nullable: true },
        boss: { kind: "m:1", entity: () => User, nullable: true },
        tags: { kind: "m:n", entity: () => Tag, owner: true },
        posts: { kind: "1:m", entity: () => Post, mappedBy: "author" },
    },
});

let orm: MikroORM;
let fields: ReturnType<typeof describeEntityFields>;

beforeAll(async () => {
    orm = await MikroORM.init({
        dbName: ":memory:",
        entities: [
            UserSchema,
            AddressSchema,
            ProfileSchema,
            PassportSchema,
            TagSchema,
            PostSchema,
            GroupSchema,
            MemberSchema,
        ],
        allowGlobalContext: true,
    });

    fields = describeEntityFields(orm.em.getMetadata(User));
});

afterAll(async () => {
    await orm.close();
});

describe("describeEntityFields", () => {
    describe("scalarFields", () => {
        it("should list columns, enums, JSON and formulas", () => {
            expect([...fields.scalarFields].sort()).toEqual(["full", "id", "meta", "name", "role"]);
        });

        it("should leave out relations, even the to-one ones that can be filtered by key", () => {
            for (const relation of ["profile", "passport", "boss", "tags", "posts", "address", "history"]) {
                expect(fields.scalarFields).not.toContain(relation);
            }
        });

        it("should leave out non-persisted properties without a formula", () => {
            expect(fields.scalarFields).not.toContain("temp");
        });

        it("should leave out the columns an embeddable is flattened into", () => {
            expect(fields.scalarFields.some(field => field.includes("street") || field.includes("city"))).toBe(false);
        });
    });

    describe("relations", () => {
        it("should have every relation and embedded property, and nothing else", () => {
            expect(Object.keys(fields.relations!).sort()).toEqual([
                "address",
                "boss",
                "history",
                "passport",
                "posts",
                "profile",
                "tags",
            ]);
        });

        it("should classify the cardinality", () => {
            const relations = fields.relations!;

            expect(relations.profile!.kind).toBe("to-one");
            expect(relations.passport!.kind).toBe("to-one");
            expect(relations.boss!.kind).toBe("to-one");
            expect(relations.tags!.kind).toBe("to-many");
            expect(relations.posts!.kind).toBe("to-many");
        });

        it("should describe an embedded property as a to-one relation", () => {
            expect(fields.relations!.address!.kind).toBe("to-one");
            expect(fields.relations!.address!.scalarFields!()).toEqual(["street", "city"]);
        });

        it("should not set the cardinality of an array of embeddables", () => {
            expect(fields.relations!.history!.kind).toBeUndefined();
            expect(fields.relations!.history!.scalarFields!()).toEqual(["street", "city"]);
        });

        it("should list the scalar fields of the related entity first", () => {
            expect(fields.relations!.profile!.scalarFields!().slice(0, 2)).toEqual(["id", "bio"]);
            expect(fields.relations!.tags!.scalarFields!().slice(0, 2)).toEqual(["id", "label"]);
        });

        it("should include, in the related entity, its relations of every kind", () => {
            // Post.author is m:1
            expect(fields.relations!.posts!.scalarFields!()).toEqual(["id", "title", "author"]);
            // Passport.user is the owning side of a 1:1
            expect(fields.relations!.passport!.scalarFields!()).toEqual(["id", "code", "user"]);
            // Profile.user is the inverse side of a 1:1
            expect(fields.relations!.profile!.scalarFields!()).toEqual(["id", "bio", "user"]);
            // Tag.users is a m:n
            expect(fields.relations!.tags!.scalarFields!()).toEqual(["id", "label", "users"]);
        });

        it("should include the collections and the 1:1 of the related entity, but not its embedded properties", () => {
            const userFields = fields.relations!.boss!.scalarFields!();

            for (const field of ["boss", "profile", "passport", "tags", "posts"]) {
                expect(userFields).toContain(field);
            }

            expect(userFields).not.toContain("address");
            expect(userFields).not.toContain("history");
        });

        it("should resolve scalarFields lazily, which is what makes circular relations safe", () => {
            expect(typeof fields.relations!.boss!.scalarFields).toBe("function");
        });
    });

    describe("unidirectional m:n", () => {
        it("should not describe the synthetic inverse property MikroORM adds to the other side", () => {
            const member = orm.em.getMetadata(Member);

            // Sanity check: MikroORM really adds it, so the assertions below prove something.
            expect(Object.keys(member.properties).some(name => name.endsWith("__inverse"))).toBe(true);

            const memberFields = describeEntityFields(member);

            expect(memberFields.scalarFields).toEqual(["id", "email"]);
            expect(memberFields.relations).toEqual({});
        });

        it("should not list it in the fields of the related entity either", () => {
            const group = describeEntityFields(orm.em.getMetadata(Group));

            expect(Object.keys(group.relations!)).toEqual(["members"]);
            expect(group.relations!.members!.kind).toBe("to-many");
            expect(group.relations!.members!.scalarFields!()).toEqual(["id", "email"]);
        });

        it("should not list it when it is the one being described from the owning side", () => {
            const nested = describeEntityFields(orm.em.getMetadata(Member));

            expect(JSON.stringify(nested)).not.toContain("__inverse");
        });
    });
});

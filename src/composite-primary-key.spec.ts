import { Collection, EntitySchema, MikroORM } from "@mikro-orm/sqlite";
import { AdapterErrorCode, VSRepoAdapterError } from "vsrepo";
import { VSRepoMikroOrmAdapter } from "./mikro-orm.adapter.js";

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

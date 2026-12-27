import { EntitySchema, MikroORM } from "@mikro-orm/sqlite";
import { VSRepoMikroOrmAdapter } from "./mikro-orm.adapter.js";

class Address {
    street?: string | null;
    city?: string | null;
}

class User {
    id!: number;
    name?: string | null;
    age!: number;
    address?: Address | null;
}

const AddressSchema = new EntitySchema<Address>({
    class: Address,
    embeddable: true,
    properties: { street: { type: "string", nullable: true }, city: { type: "string", nullable: true } },
});

const UserSchema = new EntitySchema<User>({
    class: User,
    properties: {
        id: { type: "number", primary: true },
        name: { type: "string", nullable: true },
        age: { type: "number" },
        address: { kind: "embedded", entity: () => Address, nullable: true },
    },
});

describe("undefined in the bulk updates", () => {
    let orm: MikroORM;

    const repo = () => new VSRepoMikroOrmAdapter<User>(orm.em.fork(), { entity: User });

    const stored = async () => {
        const [row] = await orm.em.getConnection().execute("select name, age, address_street, address_city from user");

        return row;
    };

    const initial = { name: "Ana", age: 10, address_street: "A", address_city: "B" };

    beforeAll(async () => {
        orm = await MikroORM.init({ dbName: ":memory:", entities: [AddressSchema, UserSchema] });
    });

    afterAll(async () => {
        await orm.close();
    });

    beforeEach(async () => {
        await orm.schema.refresh();

        const em = orm.em.fork();

        em.create(User, { id: 1, name: "Ana", age: 10, address: { street: "A", city: "B" } });

        await em.flush();
    });

    describe.each(["updateMany", "updateManyReturning"] as const)("%s", method => {
        it("should ignore undefined and still write null", async () => {
            await repo()[method]({ id: 1 }, { name: undefined, age: 5 });
            expect(await stored()).toEqual({ ...initial, age: 5 });

            await repo()[method]({ id: 1 }, { name: null });
            expect(await stored()).toEqual({ ...initial, age: 5, name: null });
        });

        it("should ignore undefined inside an embedded property", async () => {
            await repo()[method]({ id: 1 }, { address: { street: "C", city: undefined } });
            expect(await stored()).toEqual({ ...initial, address_street: "C" });

            await repo()[method]({ id: 1 }, { age: 5, address: { street: undefined } });
            expect(await stored()).toEqual({ ...initial, address_street: "C", age: 5 });
        });

        it("should not change the object it receives", async () => {
            const data = { name: undefined, age: 5, address: { street: "C", city: undefined } };

            await repo()[method]({ id: 1 }, data);

            expect(Object.keys(data)).toEqual(["name", "age", "address"]);
            expect(Object.keys(data.address)).toEqual(["street", "city"]);
        });
    });

    it("should write nothing when every value is undefined", async () => {
        expect(await repo().updateMany({ id: 1 }, { name: undefined })).toBe(0);
        expect(await repo().updateManyReturning({ id: 1 }, { name: undefined })).toMatchObject([{ name: "Ana" }]);
        expect(await stored()).toEqual(initial);
    });
});

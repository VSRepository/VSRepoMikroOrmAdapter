import { Collection, EntitySchema, MikroORM, ScalarReference } from "@mikro-orm/sqlite";
import type { Ref } from "@mikro-orm/sqlite";
import { VSRepoMikroOrmAdapter } from "./mikro-orm.adapter.js";

class Store {
    id!: number;
}

class Tag {
    id!: number;
}

class Sale {
    id!: number;
    variant!: Variant;
}

class Variant {
    id!: number;
    stock!: number;
    store!: Ref<Store>;
    notes!: ScalarReference<string>;
    sales = new Collection<Sale>(this);
    tags = new Collection<Tag>(this);
}

const StoreSchema = new EntitySchema<Store>({
    class: Store,
    properties: { id: { type: "number", primary: true } },
});

const TagSchema = new EntitySchema<Tag>({
    class: Tag,
    properties: { id: { type: "number", primary: true } },
});

const SaleSchema = new EntitySchema<Sale>({
    class: Sale,
    properties: {
        id: { type: "number", primary: true },
        variant: { kind: "m:1", entity: () => Variant },
    },
});

const VariantSchema = new EntitySchema<Variant>({
    class: Variant,
    properties: {
        id: { type: "number", primary: true },
        stock: { type: "number" },
        store: { kind: "m:1", entity: () => Store, ref: true },
        notes: { type: "text", lazy: true, ref: true },
        sales: { kind: "1:m", entity: () => Sale, mappedBy: "variant" },
        tags: { kind: "m:n", entity: () => Tag, owner: true },
    } as any,
});

describe("writing an entity that was read from the database", () => {
    let orm: MikroORM;

    beforeAll(async () => {
        orm = await MikroORM.init({
            dbName: ":memory:",
            entities: [StoreSchema, TagSchema, SaleSchema, VariantSchema],
        });
    });

    afterAll(async () => {
        await orm.close();
    });

    beforeEach(async () => {
        await orm.schema.refresh();

        const em = orm.em.fork();

        em.create(Store, { id: 1 });
        em.create(Tag, { id: 1 });
        em.create(Tag, { id: 2 });
        em.create(Variant, { id: 1, stock: 1, store: 1, notes: "old", tags: [1], sales: [{ id: 1 }] } as any);

        await em.flush();
    });

    /** Lê a variante e devolve o adapter do mesmo EM. */
    const load = async (populate: string[] = []) => {
        const em = orm.em.fork();
        const variant = await em.findOneOrFail(Variant, 1, { populate: populate as any });

        return { variant, repo: new VSRepoMikroOrmAdapter<Variant>(em, { entity: Variant }) };
    };

    const stored = async () => {
        const variant = await orm.em.fork().findOneOrFail(Variant, 1, { populate: ["sales", "tags", "notes"] as any });

        return {
            stock: variant.stock,
            store: variant.store.id,
            notes: variant.notes.unwrap(),
            sales: variant.sales.getItems().map(s => s.id),
            tags: variant.tags
                .getItems()
                .map(t => t.id)
                .sort((a, b) => a - b),
        };
    };

    const untouched = { stock: 9, store: 1, notes: "old", sales: [1], tags: [1] };

    const writes: [string, (repo: VSRepoMikroOrmAdapter<Variant>, v: Variant, options?: any) => Promise<Variant>][] = [
        ["save", (repo, v, options) => repo.save(v as any, options)],
        ["update", (repo, v, options) => repo.update({ id: 1 }, v as any, options)],
        ["upsert", (repo, v, options) => repo.upsert({ id: 1 }, v as any, v as any, options)],
    ];

    describe.each(writes)("%s", (_name, write) => {
        it("should leave the fields that are not loaded untouched", async () => {
            const { variant, repo } = await load();
            variant.stock = 9;

            expect(await write(repo, variant)).toBe(variant);
            expect(await stored()).toEqual(untouched);
        });

        it("should leave them untouched with a select", async () => {
            const { variant, repo } = await load();
            variant.stock = 9;

            await write(repo, variant, { select: { id: true, stock: true } });

            expect(await stored()).toEqual(untouched);
        });

        it("should leave them untouched when written through another EntityManager", async () => {
            const { variant, repo } = await load();
            variant.stock = 9;

            await write(repo, variant, { db: orm.em.fork() });

            expect(await stored()).toEqual(untouched);
        });

        it.each([false, true])("should write a loaded ScalarReference (another EntityManager: %s)", async other => {
            const { variant, repo } = await load(["notes"]);
            variant.notes.set("new");

            const result = await write(repo, variant, other ? { db: orm.em.fork() } : undefined);

            expect(ScalarReference.isScalarReference(result.notes)).toBe(true);
            expect(result.notes.unwrap()).toBe("new");
            expect((await stored()).notes).toBe("new");
        });

        it("should still empty a loaded collection", async () => {
            const { variant, repo } = await load(["tags"]);
            variant.tags.removeAll();

            await write(repo, variant);

            expect((await stored()).tags).toEqual([]);
        });

        it.each([undefined, { select: { id: true } }])(
            "should persist an item added to a collection that is not loaded (options: %j)",
            async options => {
                const { variant, repo } = await load();
                variant.tags.add(orm.em.fork().getReference(Tag, 2));

                await write(repo, variant, options);

                expect((await stored()).tags).toEqual([1, 2]);
            },
        );

        it("should reject, instead of losing, an item added to it when written through another EntityManager", async () => {
            const { variant, repo } = await load();
            variant.stock = 9;
            variant.tags.add(orm.em.fork().getReference(Tag, 2));

            await expect(write(repo, variant, { db: orm.em.fork() })).rejects.toThrow("not initialized");
            expect(await stored()).toEqual({ ...untouched, stock: 1 });
        });
    });
});

describe.each([false, true])("writing an entity with the inverse side of a 1:1 (nullable FK: %s)", nullable => {
    class User {
        id!: number;
        name!: string;
        passport?: Ref<Passport> | null;
    }

    class Passport {
        id!: number;
        user?: Ref<User> | null;
    }

    const UserSchema = new EntitySchema<User>({
        class: User,
        properties: {
            id: { type: "number", primary: true },
            name: { type: "string" },
            passport: { kind: "1:1", entity: () => Passport, mappedBy: "user", ref: true, nullable: true },
        },
    });

    const PassportSchema = new EntitySchema<Passport>({
        class: Passport,
        properties: {
            id: { type: "number", primary: true },
            user: { kind: "1:1", entity: () => User, inversedBy: "passport", owner: true, ref: true, nullable },
        },
    });

    let orm: MikroORM;

    beforeAll(async () => {
        orm = await MikroORM.init({ dbName: ":memory:", entities: [UserSchema, PassportSchema] });
    });

    afterAll(async () => {
        await orm.close();
    });

    beforeEach(async () => {
        await orm.schema.refresh();

        const em = orm.em.fork();

        em.create(User, { id: 1, name: "Ana" });
        em.create(Passport, { id: 1, user: 1 });
        if (nullable) em.create(Passport, { id: 2 });

        await em.flush();
    });

    const owners = async () => {
        const passports = await orm.em.fork().find(Passport, {}, { orderBy: { id: "asc" } });

        return passports.map(p => p.user?.id ?? null);
    };

    const kept = nullable ? [1, null] : [1];

    const writes: [string, (repo: VSRepoMikroOrmAdapter<User>, data: any, options?: any) => Promise<User>][] = [
        ["save", (repo, data, options) => repo.save(data, options)],
        ["update", (repo, data, options) => repo.update({ id: 1 }, data, options)],
        ["upsert", (repo, data, options) => repo.upsert({ id: 1 }, data, data, options)],
    ];

    describe.each(writes)("%s", (_name, write) => {
        it.each([
            ["same EntityManager", false, () => undefined],
            ["select", false, () => ({ select: { id: true, name: true } })],
            ["another EntityManager", false, () => ({ db: orm.em.fork() })],
            ["select, loaded", true, () => ({ select: { id: true, name: true } })],
            ["another EntityManager, loaded", true, () => ({ db: orm.em.fork() })],
        ] as [string, boolean, () => any][])("should keep the link (%s)", async (_case, loaded, options) => {
            const em = orm.em.fork();
            const user = await em.findOneOrFail(User, 1, { populate: loaded ? ["passport"] : [] });
            user.name = "Bia";

            await write(new VSRepoMikroOrmAdapter<User>(em, { entity: User }), user, options());

            expect(await owners()).toEqual(kept);
            expect((await orm.em.fork().findOneOrFail(User, 1)).name).toBe("Bia");
        });

        it.runIf(nullable)("should still replace and remove the link", async () => {
            const repo = () => new VSRepoMikroOrmAdapter<User>(orm.em.fork(), { entity: User });

            await write(repo(), { id: 1, passport: 2 });
            expect(await owners()).toEqual([null, 1]);

            await write(repo(), { id: 1, passport: null });
            expect(await owners()).toEqual([null, null]);
        });
    });
});

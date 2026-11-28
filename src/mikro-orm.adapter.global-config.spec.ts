import { EntityManager, EntitySchema, LockMode, MikroORM } from "@mikro-orm/sqlite";
import { AdapterErrorCode, VSLogLevel } from "vsrepo";
import { VSRepoMikroOrmAdapter } from "./mikro-orm.adapter.js";

class Book {
    id!: number;
    title!: string;
}

const BookSchema = new EntitySchema<Book>({
    class: Book,
    properties: {
        id: { type: "number", primary: true },
        title: { type: "string" },
    },
});

let orm: MikroORM;

const repo = (config: Partial<ConstructorParameters<typeof VSRepoMikroOrmAdapter<Book>>[1]> = {}) =>
    new VSRepoMikroOrmAdapter<Book>(orm.em.fork(), { entity: Book, ...config });

/** An `EntityManager` whose platform can't be detected, to make the provider be required by config. */
const emWithUndetectablePlatform = () => {
    const em = orm.em.fork();
    const platform = em.getPlatform();

    return new Proxy(em, {
        get: (target, prop) =>
            prop === "getPlatform"
                ? () => Object.create(Object.getPrototypeOf(Object.getPrototypeOf(platform)))
                : (target as any)[prop],
    }) as unknown as EntityManager;
};

/** The `where` that a `findMany({ title: { contains: "100%" } })` sends to the Mikro ORM. */
async function likeSentBy(adapter: VSRepoMikroOrmAdapter<Book>): Promise<string> {
    vi.restoreAllMocks();
    const spy = vi.spyOn(EntityManager.prototype, "find");

    await adapter.findMany({ title: { contains: "100%" } });

    return (spy.mock.calls[0]![1] as any).title.$like;
}

/** The lock mode of the first query of `updateManyReturning`, which selects the rows. */
async function lockModeUsedBy(adapter: VSRepoMikroOrmAdapter<Book>): Promise<LockMode | undefined> {
    vi.restoreAllMocks();
    const spy = vi.spyOn(EntityManager.prototype, "find");

    await adapter.updateManyReturning({ title: "x" }, { title: "y" });

    return spy.mock.calls.find(call => (call[2] as any)?.lockMode !== undefined)?.[2]?.lockMode;
}

beforeAll(async () => {
    orm = await MikroORM.init({
        dbName: ":memory:",
        entities: [BookSchema],
        allowGlobalContext: true,
    });
    await orm.schema.refresh();
});

afterAll(async () => {
    await orm.close();
});

afterEach(() => {
    vi.restoreAllMocks();
    VSRepoMikroOrmAdapter.setGlobalConfig({});
});

describe("MikroOrmGlobalConfig", () => {
    describe("defaults (no global config)", () => {
        it("should not escape the LIKE wildcards", async () => {
            expect(await likeSentBy(repo())).toBe("%100%%");
        });

        it("should lock with PESSIMISTIC_WRITE", async () => {
            expect(await lockModeUsedBy(repo())).toBe(LockMode.PESSIMISTIC_WRITE);
        });

        it("should detect the provider from the platform", () => {
            expect(() => repo()).not.toThrow();
        });
    });

    describe("escapeLikeWildcards", () => {
        it("should be used when the adapter config doesn't set it", async () => {
            VSRepoMikroOrmAdapter.setGlobalConfig({ escapeLikeWildcards: true });

            expect(await likeSentBy(repo())).toBe("%100\\%%");
        });

        it("should be overridden by the adapter config, even by `false`", async () => {
            VSRepoMikroOrmAdapter.setGlobalConfig({ escapeLikeWildcards: true });

            expect(await likeSentBy(repo({ escapeLikeWildcards: false }))).toBe("%100%%");
        });

        it("should be overridden the other way around too", async () => {
            VSRepoMikroOrmAdapter.setGlobalConfig({ escapeLikeWildcards: false });

            expect(await likeSentBy(repo({ escapeLikeWildcards: true }))).toBe("%100\\%%");
        });
    });

    describe("manyReturningLockMode", () => {
        it("should be used when the adapter config doesn't set it", async () => {
            VSRepoMikroOrmAdapter.setGlobalConfig({ manyReturningLockMode: LockMode.NONE });

            expect(await lockModeUsedBy(repo())).toBe(LockMode.NONE);
        });

        it("should be overridden by the adapter config", async () => {
            VSRepoMikroOrmAdapter.setGlobalConfig({ manyReturningLockMode: LockMode.NONE });

            expect(await lockModeUsedBy(repo({ manyReturningLockMode: LockMode.PESSIMISTIC_WRITE_OR_FAIL }))).toBe(
                LockMode.PESSIMISTIC_WRITE_OR_FAIL,
            );
        });
    });

    describe("logLevel", () => {
        const levelOf = (adapter: VSRepoMikroOrmAdapter<Book>): VSLogLevel => (adapter as any).logger.getLogLevel();

        it("should default to WARN", () => {
            expect(levelOf(repo())).toBe(VSLogLevel.WARN);
        });

        it("should be used when the adapter config doesn't set it", () => {
            vi.spyOn(console, "log").mockImplementation(() => {});
            VSRepoMikroOrmAdapter.setGlobalConfig({ logLevel: VSLogLevel.DEBUG });

            expect(levelOf(repo())).toBe(VSLogLevel.DEBUG);
        });

        it("should be overridden by the adapter config", () => {
            VSRepoMikroOrmAdapter.setGlobalConfig({ logLevel: VSLogLevel.DEBUG });

            expect(levelOf(repo({ logLevel: VSLogLevel.NONE }))).toBe(VSLogLevel.NONE);
        });

        it("should log the initialization at INFO and the resolved operations at DEBUG", async () => {
            const log = vi.spyOn(console, "log").mockImplementation(() => {});

            const adapter = repo({ logLevel: VSLogLevel.DEBUG });
            await adapter.query("select 1");

            const output = log.mock.calls.map(call => String(call[0]));

            expect(output.some(line => line.includes("[INFO]") && line.includes("initialized for entity 'Book'"))).toBe(
                true,
            );
            expect(output.some(line => line.includes("[DEBUG]") && line.includes("Running raw query:"))).toBe(true);
        });

        it("should not log anything with NONE", async () => {
            const log = vi.spyOn(console, "log").mockImplementation(() => {});

            await repo({ logLevel: VSLogLevel.NONE }).query("select 1");

            expect(log).not.toHaveBeenCalled();
        });
    });

    describe("provider", () => {
        it("should be used when the platform can't be detected and the adapter config doesn't set it", () => {
            expect(() => new VSRepoMikroOrmAdapter<Book>(emWithUndetectablePlatform(), { entity: Book })).toThrow(
                expect.objectContaining({ code: AdapterErrorCode.NOT_SUPPORTED }),
            );

            VSRepoMikroOrmAdapter.setGlobalConfig({ provider: "sqlite" });

            expect(() => new VSRepoMikroOrmAdapter<Book>(emWithUndetectablePlatform(), { entity: Book })).not.toThrow();
        });

        it("should be overridden by the adapter config", () => {
            VSRepoMikroOrmAdapter.setGlobalConfig({ provider: "mongodb" as any });

            expect(() => repo()).toThrow(expect.objectContaining({ code: AdapterErrorCode.INVALID_ADAPTER_CONFIG }));
            expect(() => repo({ provider: "sqlite" })).not.toThrow();
        });
    });

    describe("setGlobalConfig", () => {
        it("should replace the previous config instead of merging it", async () => {
            VSRepoMikroOrmAdapter.setGlobalConfig({ escapeLikeWildcards: true });
            VSRepoMikroOrmAdapter.setGlobalConfig({ manyReturningLockMode: LockMode.NONE });

            expect(await likeSentBy(repo())).toBe("%100%%");
            expect(await lockModeUsedBy(repo())).toBe(LockMode.NONE);
        });

        it("should reset to the built-in defaults when called with `{}`", async () => {
            VSRepoMikroOrmAdapter.setGlobalConfig({ escapeLikeWildcards: true, manyReturningLockMode: LockMode.NONE });
            VSRepoMikroOrmAdapter.setGlobalConfig({});

            expect(await likeSentBy(repo())).toBe("%100%%");
            expect(await lockModeUsedBy(repo())).toBe(LockMode.PESSIMISTIC_WRITE);
        });

        it("should not affect adapters created before the call", async () => {
            const before = repo();

            VSRepoMikroOrmAdapter.setGlobalConfig({ escapeLikeWildcards: true, manyReturningLockMode: LockMode.NONE });

            expect(await likeSentBy(before)).toBe("%100%%");
            expect(await lockModeUsedBy(before)).toBe(LockMode.PESSIMISTIC_WRITE);
            expect(await likeSentBy(repo())).toBe("%100\\%%");
        });

        it("should apply the same config to every adapter created afterwards", async () => {
            VSRepoMikroOrmAdapter.setGlobalConfig({ escapeLikeWildcards: true });

            expect(await likeSentBy(repo())).toBe("%100\\%%");
            expect(await likeSentBy(repo())).toBe("%100\\%%");
        });
    });
});

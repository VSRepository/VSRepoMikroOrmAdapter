import { EntitySchema, MikroORM } from "@mikro-orm/sqlite";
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

const repo = () => new VSRepoMikroOrmAdapter<Book>(orm.em.fork(), { entity: Book });
const titles = async () => (await repo().findMany(undefined, { order: { id: "asc" } })).map(b => b.title);

class DomainError extends Error {}

beforeAll(async () => {
    orm = await MikroORM.init({ dbName: ":memory:", entities: [BookSchema], allowGlobalContext: true });
});

afterAll(async () => {
    await orm.close();
});

beforeEach(async () => {
    await orm.schema.refresh();
});

describe("transações aninhadas (runInTransaction com db)", () => {
    it("deve gravar tudo quando a transação aninhada e a externa terminam", async () => {
        const adapter = repo();

        await adapter.runInTransaction(async tx => {
            await adapter.create({ title: "externa" }, { db: tx });

            await adapter.runInTransaction(
                async inner => {
                    await adapter.create({ title: "interna" }, { db: inner });
                },
                { db: tx },
            );
        });

        expect(await titles()).toEqual(["externa", "interna"]);
    });

    it("deve abrir a aninhada num savepoint, e não numa transação nova", async () => {
        const adapter = repo();
        const contexts: string[] = [];

        await adapter.runInTransaction(async tx => {
            await adapter.runInTransaction(
                async inner => {
                    expect(inner.isInTransaction()).toBe(true);
                    contexts.push(inner.getTransactionContext() === tx.getTransactionContext() ? "mesma" : "outra");
                },
                { db: tx },
            );
        });

        // A aninhada tem o próprio contexto (o savepoint), distinto do da externa.
        expect(contexts).toEqual(["outra"]);
    });

    it("deve desfazer só a aninhada quando o erro dela é tratado na externa", async () => {
        const adapter = repo();

        await adapter.runInTransaction(async tx => {
            await adapter.create({ title: "externa" }, { db: tx });

            await adapter
                .runInTransaction(
                    async inner => {
                        await adapter.create({ title: "interna" }, { db: inner });

                        throw new DomainError("falhou");
                    },
                    { db: tx },
                )
                .catch(error => {
                    expect(error).toBeInstanceOf(DomainError);
                });

            await adapter.create({ title: "depois" }, { db: tx });
        });

        expect(await titles()).toEqual(["externa", "depois"]);
    });

    it("deve desfazer tudo quando o erro da aninhada sobe pela externa", async () => {
        const adapter = repo();

        await expect(
            adapter.runInTransaction(async tx => {
                await adapter.create({ title: "externa" }, { db: tx });
                await adapter.runInTransaction(
                    async inner => {
                        await adapter.create({ title: "interna" }, { db: inner });

                        throw new DomainError("falhou");
                    },
                    { db: tx },
                );
            }),
        ).rejects.toBeInstanceOf(DomainError);

        expect(await titles()).toEqual([]);
    });

    it("deve desfazer a aninhada que terminou quando a externa falha depois", async () => {
        const adapter = repo();

        await expect(
            adapter.runInTransaction(async tx => {
                await adapter.runInTransaction(
                    async inner => {
                        await adapter.create({ title: "interna" }, { db: inner });
                    },
                    { db: tx },
                );

                throw new DomainError("falhou");
            }),
        ).rejects.toBeInstanceOf(DomainError);

        expect(await titles()).toEqual([]);
    });

    it("deve aceitar vários níveis e desfazer só o nível que falhou", async () => {
        const adapter = repo();

        await adapter.runInTransaction(async tx1 => {
            await adapter.create({ title: "n1" }, { db: tx1 });

            await adapter.runInTransaction(
                async tx2 => {
                    await adapter.create({ title: "n2" }, { db: tx2 });

                    await adapter
                        .runInTransaction(
                            async tx3 => {
                                await adapter.create({ title: "n3" }, { db: tx3 });

                                throw new DomainError("falhou");
                            },
                            { db: tx2 },
                        )
                        .catch(() => undefined);
                },
                { db: tx1 },
            );
        });

        expect(await titles()).toEqual(["n1", "n2"]);
    });

    it("deve abrir uma transação nova quando o db é um EntityManager fora de transação", async () => {
        const adapter = repo();

        await adapter.runInTransaction(
            async tx => {
                expect(tx.isInTransaction()).toBe(true);
                await adapter.create({ title: "no db passado" }, { db: tx });
            },
            { db: orm.em.fork() },
        );

        expect(await titles()).toEqual(["no db passado"]);
    });

    it("deve ignorar o isolationLevel numa aninhada, valendo o da externa", async () => {
        const adapter = repo();

        await expect(
            adapter.runInTransaction(
                async tx =>
                    await adapter.runInTransaction(async inner => await adapter.count(undefined, { db: inner }), {
                        db: tx,
                        isolationLevel: "Serializable",
                    }),
            ),
        ).resolves.toBe(0);
    });

    it("deve abrir a aninhada pelo execInTransaction estático quando o db é uma transação", async () => {
        const adapter = repo();

        await adapter.runInTransaction(async tx => {
            await adapter.create({ title: "externa" }, { db: tx });

            await VSRepoMikroOrmAdapter.execInTransaction(tx, async inner => {
                await adapter.create({ title: "interna" }, { db: inner });
            });

            await VSRepoMikroOrmAdapter.execInTransaction(tx, async inner => {
                await adapter.create({ title: "descartada" }, { db: inner });

                throw new DomainError("falhou");
            }).catch(() => undefined);
        });

        expect(await titles()).toEqual(["externa", "interna"]);
    });
});

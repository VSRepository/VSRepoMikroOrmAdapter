import { EntitySchema, MikroORM, RequestContext, SqlEntityManager } from "@mikro-orm/sqlite";
import { VSRepoMikroOrmAdapter } from "./mikro-orm.adapter.js";

describe("transações aninhadas", () => {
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
});

describe("detachDbClient", () => {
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

    const root = () => orm.em as unknown as SqlEntityManager;
    const repo = () => new VSRepoMikroOrmAdapter<Book>(orm.em.fork(), { entity: Book });

    beforeAll(async () => {
        orm = await MikroORM.init({ dbName: ":memory:", entities: [BookSchema], allowGlobalContext: true });
    });

    afterAll(async () => {
        await orm.close();
    });

    beforeEach(async () => {
        await orm.schema.refresh();
    });

    // SQLite tem uma conexão só: aqui só dá para checar o que o fork é, sem rodar queries nele enquanto uma transação
    // está aberta (elas esperariam a transação terminar). O comportamento com outra conexão (escritas que sobrevivem ao
    // rollback, transação independente) fica nos testes de integração com bancos que têm várias conexões.
    describe("detachDbClient", () => {
        it("deve retornar um EntityManager fora de transação a partir do EntityManager raiz", () => {
            const detached = VSRepoMikroOrmAdapter.detachDbClient(root());

            expect(detached).not.toBe(root());
            expect(detached.isInTransaction()).toBe(false);
        });

        it("deve retornar um EntityManager fora de transação mesmo recebendo uma transação", async () => {
            await repo().runInTransaction(async tx => {
                const detached = VSRepoMikroOrmAdapter.detachDbClient(tx);

                expect(tx.isInTransaction()).toBe(true);
                expect(detached.isInTransaction()).toBe(false);
                expect(detached.getTransactionContext()).toBeUndefined();
            });
        });

        it("deve ignorar a transação ativa no contexto assíncrono, para a qual o EntityManager raiz resolve", async () => {
            await repo().runInTransaction(async tx => {
                const detached = VSRepoMikroOrmAdapter.detachDbClient(root());

                // o problema que o hook resolve: dentro da transação, o raiz resolve para ela
                expect(root().getContext(false)).toBe(tx);
                expect(root().isInTransaction()).toBe(true);

                expect(detached.getContext(false)).toBe(detached);
                expect(detached.isInTransaction()).toBe(false);
            });
        });

        it("deve ignorar o RequestContext", async () => {
            await RequestContext.create(orm.em, async () => {
                const detached = VSRepoMikroOrmAdapter.detachDbClient(root());

                expect(root().getContext(false)).not.toBe(root());
                expect(detached.getContext(false)).toBe(detached);
            });
        });

        it("deve começar com o identity map vazio, sem as entidades da transação ativa", async () => {
            await repo().runInTransaction(async tx => {
                await repo().create({ title: "não comitado" }, { db: tx });

                expect(tx.getUnitOfWork().getIdentityMap().keys()).toHaveLength(1);
                expect(VSRepoMikroOrmAdapter.detachDbClient(tx).getUnitOfWork().getIdentityMap().keys()).toHaveLength(
                    0,
                );
            });
        });

        it("não deve tirar da transação o EntityManager recebido", async () => {
            await repo().runInTransaction(async tx => {
                VSRepoMikroOrmAdapter.detachDbClient(tx);

                expect(tx.isInTransaction()).toBe(true);
                expect(root().getContext(false)).toBe(tx);
            });
        });

        it("deve funcionar como um EntityManager comum quando não há transação aberta", async () => {
            const detached = VSRepoMikroOrmAdapter.detachDbClient(root());

            await repo().create({ title: "direto" }, { db: detached });
            await VSRepoMikroOrmAdapter.execInTransaction(detached, async tx => {
                expect(tx.isInTransaction()).toBe(true);
                await repo().create({ title: "em transação" }, { db: tx });
            });

            expect(await repo().count()).toBe(2);
        });
    });
});

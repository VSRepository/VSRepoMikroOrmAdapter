import { EntitySchema, MikroORM, RequestContext, SqlEntityManager } from "@mikro-orm/sqlite";
import { AdapterErrorCode, VSRepoAdapterError } from "vsrepo";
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

describe("erros nas transações", () => {
    class Author {
        id!: number;
    }

    class Book {
        id!: number;
        title!: string;
        author?: Author | null;
    }

    const AuthorSchema = new EntitySchema<Author>({
        class: Author,
        properties: { id: { type: "number", primary: true } },
    });

    // A FK só é conferida no commit.
    const BookSchema = new EntitySchema<Book>({
        class: Book,
        properties: {
            id: { type: "number", primary: true },
            title: { type: "string" },
            author: { kind: "m:1", entity: () => Author, nullable: true, deferMode: "deferred" as any },
        },
    });

    let orm: MikroORM;

    const repo = () => new VSRepoMikroOrmAdapter<Book>(orm.em.fork(), { entity: Book });
    const orphan = { title: "a", author: 999 as any };
    const errorOf = (promise: Promise<unknown>) =>
        promise.then(
            () => undefined,
            error => error,
        );

    /** Um erro do usuário que se parece com um erro de driver. */
    const userError = () => Object.assign(new Error("user already exists"), { code: "E_BUSINESS" });

    beforeAll(async () => {
        orm = await MikroORM.init({ dbName: ":memory:", entities: [AuthorSchema, BookSchema] });
    });

    afterAll(async () => {
        await orm.close();
    });

    beforeEach(async () => {
        await orm.schema.refresh();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("deve converter o erro do commit na transação que o próprio adapter abre", async () => {
        const error = await errorOf(repo().create(orphan));

        expect(error).toBeInstanceOf(VSRepoAdapterError);
        expect(error.code).toBe(AdapterErrorCode.FOREIGN_KEY_VIOLATION);
        expect(error.message).toContain("'create' failed");
        expect(await repo().count()).toBe(0);
    });

    it("deve converter o erro do commit no runInTransaction e no execInTransaction", async () => {
        const adapter = repo();
        const errors = [
            await errorOf(adapter.runInTransaction(async tx => await adapter.create(orphan, { db: tx }))),
            await errorOf(
                VSRepoMikroOrmAdapter.execInTransaction(
                    orm.em.fork(),
                    async tx => await adapter.create(orphan, { db: tx }),
                ),
            ),
        ];

        for (const error of errors) {
            expect(error).toBeInstanceOf(VSRepoAdapterError);
            expect(error.code).toBe(AdapterErrorCode.FOREIGN_KEY_VIOLATION);
        }
    });

    it("deve converter o erro ao abrir a transação", async () => {
        const refused = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED", errno: -4078 });
        vi.spyOn(orm.em.getConnection("write"), "begin").mockRejectedValue(refused);

        const errors = [
            await errorOf(repo().create({ title: "a" })),
            await errorOf(repo().runInTransaction(async () => 1)),
        ];

        for (const error of errors) {
            expect(error).toBeInstanceOf(VSRepoAdapterError);
            expect(error.code).toBe(AdapterErrorCode.CONNECTION_FAILED);
        }
    });

    it("deve devolver intacto um erro do usuário que tem `code`", async () => {
        const original = userError();

        const error = await errorOf(
            repo().runInTransaction(async () => {
                throw original;
            }),
        );

        expect(error).toBe(original);
    });

    it("deve devolver intacto o erro com `code` de um hook do usuário no flush do fim da transação", async () => {
        const original = userError();
        const em = orm.em.fork({ freshEventManager: true });
        em.getEventManager().registerSubscriber({
            beforeCreate: () => {
                throw original;
            },
        });

        const error = await errorOf(
            VSRepoMikroOrmAdapter.execInTransaction(em, async tx => {
                tx.create(Book, { title: "a" } as any);
            }),
        );

        expect(error).toBe(original);
    });

    it("deve devolver intacto um TimeoutError do usuário, com e sem timeoutMs", async () => {
        const original = new DOMException("The operation timed out", "TimeoutError");

        for (const timeoutMs of [undefined, 5000]) {
            const error = await errorOf(
                repo().runInTransaction(
                    async () => {
                        throw original;
                    },
                    { timeoutMs },
                ),
            );

            expect(error).toBe(original);
        }
    });

    it("deve devolver intacto um TimeoutError de um hook do usuário", async () => {
        const original = new DOMException("The operation timed out", "TimeoutError");
        const em = orm.em.fork({ freshEventManager: true });
        em.getEventManager().registerSubscriber({
            beforeCreate: () => {
                throw original;
            },
        });

        expect(await errorOf(new VSRepoMikroOrmAdapter<Book>(em, { entity: Book }).create({ title: "a" }))).toBe(
            original,
        );
    });

    it("deve converter em TIMEOUT a query abortada pelo timeoutMs", async () => {
        const adapter = repo();

        const error = await errorOf(
            adapter.runInTransaction(
                async tx => {
                    await new Promise(resolve => setTimeout(resolve, 60));
                    await adapter.count({}, { db: tx });
                },
                { timeoutMs: 20 },
            ),
        );

        expect(error).toBeInstanceOf(VSRepoAdapterError);
        expect(error.code).toBe(AdapterErrorCode.TIMEOUT);
    });
});

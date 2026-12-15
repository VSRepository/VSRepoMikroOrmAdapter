import { EntitySchema, MikroORM } from "@mikro-orm/sqlite";
import { AdapterErrorCode, VSRepoAdapterError } from "vsrepo";
import { VSRepoMikroOrmAdapter } from "./mikro-orm.adapter.js";

class User {
    id!: number;
    email!: string;
    name!: string;
}

class Post {
    id!: number;
    title!: string;
    owner!: User;
}

const UserSchema = new EntitySchema<User>({
    class: User,
    properties: {
        id: { type: "number", primary: true },
        email: { type: "string", unique: true },
        name: { type: "string" },
    },
});

const PostSchema = new EntitySchema<Post>({
    class: Post,
    properties: {
        id: { type: "number", primary: true },
        title: { type: "string" },
        owner: { kind: "m:1", entity: () => User },
    },
});

let orm: MikroORM;

const userRepo = () => new VSRepoMikroOrmAdapter<User>(orm.em.fork(), { entity: User });
const postRepo = () => new VSRepoMikroOrmAdapter<Post>(orm.em.fork(), { entity: Post });

async function codeOf(promise: Promise<unknown>): Promise<AdapterErrorCode> {
    const error = await promise.then(
        () => {
            throw new Error("expected the promise to reject");
        },
        (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(VSRepoAdapterError);

    return (error as VSRepoAdapterError).code;
}

beforeAll(async () => {
    orm = await MikroORM.init({
        dbName: ":memory:",
        entities: [UserSchema, PostSchema],
        allowGlobalContext: true,
    });
});

afterAll(async () => {
    await orm.close();
});

beforeEach(async () => {
    await orm.schema.refresh();

    const em = orm.em.fork();
    em.create(User, { email: "ana@test.com", name: "Ana" });
    await em.flush();
});

describe("mapeamento de erros do MikroORM", () => {
    it("create com e-mail duplicado -> UNIQUE_CONSTRAINT_VIOLATION", async () => {
        expect(await codeOf(userRepo().create({ email: "ana@test.com", name: "Outra Ana" }))).toBe(
            AdapterErrorCode.UNIQUE_CONSTRAINT_VIOLATION,
        );
    });

    it("createMany com e-mail duplicado -> UNIQUE_CONSTRAINT_VIOLATION", async () => {
        expect(await codeOf(userRepo().createMany([{ email: "ana@test.com", name: "Outra Ana" }]))).toBe(
            AdapterErrorCode.UNIQUE_CONSTRAINT_VIOLATION,
        );
    });

    it("update violando unique -> UNIQUE_CONSTRAINT_VIOLATION", async () => {
        const repo = userRepo();
        await repo.create({ email: "bia@test.com", name: "Bia" });

        expect(await codeOf(repo.update({ email: "bia@test.com" }, { email: "ana@test.com" }))).toBe(
            AdapterErrorCode.UNIQUE_CONSTRAINT_VIOLATION,
        );
    });

    it("save sem campo obrigatório -> NOT_NULL_VIOLATION", async () => {
        expect(await codeOf(userRepo().createMany([{ email: "x@test.com" }]))).toBe(
            AdapterErrorCode.NOT_NULL_VIOLATION,
        );
    });

    it("create com FK inexistente -> FOREIGN_KEY_VIOLATION", async () => {
        await orm.em.getConnection().execute("PRAGMA foreign_keys = ON");

        expect(await codeOf(postRepo().createMany([{ title: "Oi", owner: 999 as any }]))).toBe(
            AdapterErrorCode.FOREIGN_KEY_VIOLATION,
        );
    });

    it("query com tabela inexistente -> TABLE_OR_COLUMN_NOT_FOUND", async () => {
        expect(await codeOf(userRepo().query("select * from tabela_que_nao_existe"))).toBe(
            AdapterErrorCode.TABLE_OR_COLUMN_NOT_FOUND,
        );
    });

    it("query com SQL inválido -> INVALID_QUERY", async () => {
        expect(await codeOf(userRepo().query("selec nada from"))).toBe(AdapterErrorCode.INVALID_QUERY);
    });

    it("preserva o erro original em originalError", async () => {
        const error = await userRepo()
            .create({ email: "ana@test.com", name: "Outra Ana" })
            .catch((e: unknown) => e);

        expect((error as VSRepoAdapterError).originalError).toBeInstanceOf(Error);
        expect((error as VSRepoAdapterError).message).toContain("'create' failed");
    });

    it("saveMany atribui o erro a 'saveMany' (e não a 'save')", async () => {
        const error = await userRepo()
            .saveMany([{ email: "ana@test.com", name: "Outra Ana" }])
            .catch((e: unknown) => e);

        expect((error as VSRepoAdapterError).code).toBe(AdapterErrorCode.UNIQUE_CONSTRAINT_VIOLATION);
        expect((error as VSRepoAdapterError).message).toContain("'saveMany' failed");
    });

    it("erro lançado pelo usuário dentro de runInTransaction segue intacto", async () => {
        class DomainError extends Error {}
        const original = new DomainError("regra de negócio");

        const error = await userRepo()
            .runInTransaction(async () => {
                throw original;
            })
            .catch((e: unknown) => e);

        expect(error).toBe(original);
    });

    it("erro do MikroORM dentro de runInTransaction vira VSRepoAdapterError", async () => {
        const repo = userRepo();

        const code = await codeOf(
            repo.runInTransaction(async tx => {
                await tx.execute("select * from tabela_que_nao_existe");
            }),
        );

        expect(code).toBe(AdapterErrorCode.TABLE_OR_COLUMN_NOT_FOUND);
    });

    it("VSRepoAdapterError próprio do adapter (notFound) não é reembrulhado", async () => {
        const error = await userRepo()
            .findOneOrThrow({ email: "nao@existe.com" })
            .catch((e: unknown) => e);

        expect((error as VSRepoAdapterError).code).toBe(AdapterErrorCode.NOT_FOUND);
        expect((error as VSRepoAdapterError).originalError).toBeNull();
    });
});

describe("erros do próprio adapter", () => {
    it("update sem registro -> NOT_FOUND", async () => {
        expect(await codeOf(userRepo().update({ email: "nao@existe.com" }, { name: "X" }))).toBe(
            AdapterErrorCode.NOT_FOUND,
        );
    });

    it("delete sem registro -> NOT_FOUND", async () => {
        expect(await codeOf(userRepo().delete({ email: "nao@existe.com" }))).toBe(AdapterErrorCode.NOT_FOUND);
    });

    it("incrementOne sem registro -> NOT_FOUND", async () => {
        expect(await codeOf(userRepo().incrementOne("id", 1, { email: "nao@existe.com" }))).toBe(
            AdapterErrorCode.NOT_FOUND,
        );
    });

    it("incrementOne/incrementMany/incrementManyReturning/sum em propriedade inexistente -> FIELD_NOT_FOUND", async () => {
        const repo = userRepo();

        expect(await codeOf(repo.incrementOne("nope" as any, 1, { email: "ana@test.com" }))).toBe(
            AdapterErrorCode.FIELD_NOT_FOUND,
        );
        expect(await codeOf(repo.incrementMany("nope" as any, 1, {}))).toBe(AdapterErrorCode.FIELD_NOT_FOUND);
        expect(await codeOf(repo.incrementManyReturning("nope" as any, 1, {}))).toBe(AdapterErrorCode.FIELD_NOT_FOUND);
        expect(await codeOf(repo.sum("nope" as any))).toBe(AdapterErrorCode.FIELD_NOT_FOUND);
    });
});

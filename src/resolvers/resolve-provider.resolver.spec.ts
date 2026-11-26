import { BaseMySqlPlatform, BasePostgreSqlPlatform, SqlitePlatform } from "@mikro-orm/sql";
import { AdapterErrorCode, VSRepoAdapterError } from "vsrepo";
import { resolveProvider } from "./resolve-provider.resolver.js";

// As plataformas são abstratas/pesadas de construir, e aqui só importa a cadeia de protótipos.
const fakePlatform = (proto: object) => Object.create(proto) as object;

describe("resolveProvider", () => {
    it("reconhece PostgreSQL, MySQL/MariaDB e SQLite pelas plataformas do Mikro ORM", () => {
        expect(resolveProvider(fakePlatform(BasePostgreSqlPlatform.prototype))).toBe("postgresql");
        expect(resolveProvider(fakePlatform(BaseMySqlPlatform.prototype))).toBe("mysql");
        expect(resolveProvider(fakePlatform(SqlitePlatform.prototype))).toBe("sqlite");
    });

    it("reconhece SQL Server e Oracle pelo nome da classe, inclusive em subclasses", () => {
        class MsSqlPlatform {}
        class OraclePlatform {}
        class CustomOraclePlatform extends OraclePlatform {}

        expect(resolveProvider(fakePlatform(MsSqlPlatform.prototype))).toBe("mssql");
        expect(resolveProvider(fakePlatform(OraclePlatform.prototype))).toBe("oracledb");
        expect(resolveProvider(fakePlatform(CustomOraclePlatform.prototype))).toBe("oracledb");
    });

    it("lança NOT_SUPPORTED quando a plataforma não é reconhecida", () => {
        class UnknownPlatform {}

        let error: unknown;

        try {
            resolveProvider(new UnknownPlatform());
        } catch (e) {
            error = e;
        }

        expect(error).toBeInstanceOf(VSRepoAdapterError);
        expect((error as VSRepoAdapterError).code).toBe(AdapterErrorCode.NOT_SUPPORTED);
        expect((error as VSRepoAdapterError).message).toContain("UnknownPlatform");
    });

    it("usa o override sem olhar a plataforma", () => {
        class UnknownPlatform {}

        expect(resolveProvider(new UnknownPlatform(), "postgresql")).toBe("postgresql");
        expect(resolveProvider(fakePlatform(SqlitePlatform.prototype), "mysql")).toBe("mysql");
    });

    it("lança INVALID_ADAPTER_CONFIG para um override inválido", () => {
        expect(() => resolveProvider({}, "mongodb" as any)).toThrow(
            expect.objectContaining({ code: AdapterErrorCode.INVALID_ADAPTER_CONFIG }),
        );
    });
});

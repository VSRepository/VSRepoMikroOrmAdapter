import { BaseMySqlPlatform, BasePostgreSqlPlatform, SqlitePlatform } from "@mikro-orm/sql";
import { AdapterErrorCode, VSRepoAdapterError } from "vsrepo";
import { MikroOrmProvider } from "../types/mikro-orm-provider.type.js";

export const MIKRO_ORM_PROVIDERS: readonly MikroOrmProvider[] = ["postgresql", "mysql", "sqlite", "mssql", "oracledb"];

/**
 * As plataformas do SQL Server (`MsSqlPlatform`) e do Oracle (`OraclePlatform`) ficam em pacotes à parte
 * (`@mikro-orm/mssql` e `@mikro-orm/oracledb`), que não são dependências do adapter e por isso não dá para usar
 * `instanceof` com elas. Elas são reconhecidas pelo nome da classe, subindo a cadeia de protótipos (assim
 * subclasses delas também são reconhecidas).
 */
const PLATFORM_CLASS_NAME_TO_PROVIDER: Readonly<Record<string, MikroOrmProvider>> = {
    MsSqlPlatform: "mssql",
    OraclePlatform: "oracledb",
};

/**
 * Identifica o provider (banco de dados) a partir da plataforma do Mikro ORM do `EntityManager`, ou usa `override`
 * quando informado. Lança `NOT_SUPPORTED` quando a plataforma não é reconhecida e `INVALID_ADAPTER_CONFIG` quando o
 * `override` não é um provider válido.
 */
export function resolveProvider(platform: object, override?: MikroOrmProvider): MikroOrmProvider {
    if (override !== undefined) {
        if (!MIKRO_ORM_PROVIDERS.includes(override)) {
            throw new VSRepoAdapterError(
                `Invalid 'provider' option: '${String(override)}' (one of: ${MIKRO_ORM_PROVIDERS.join(", ")}).`,
                AdapterErrorCode.INVALID_ADAPTER_CONFIG,
                null,
            );
        }

        return override;
    }

    if (platform instanceof BasePostgreSqlPlatform) return "postgresql";
    if (platform instanceof BaseMySqlPlatform) return "mysql";
    if (platform instanceof SqlitePlatform) return "sqlite";

    for (let proto = Object.getPrototypeOf(platform); proto && proto !== Object.prototype;) {
        const provider = PLATFORM_CLASS_NAME_TO_PROVIDER[proto.constructor?.name];

        if (provider) return provider;

        proto = Object.getPrototypeOf(proto);
    }

    throw new VSRepoAdapterError(
        `Could not detect the database provider from the '${platform.constructor?.name ?? "unknown"}' platform. ` +
            `Set the 'provider' option in the adapter config explicitly ` +
            `(one of: ${MIKRO_ORM_PROVIDERS.join(", ")}).`,
        AdapterErrorCode.NOT_SUPPORTED,
        null,
    );
}

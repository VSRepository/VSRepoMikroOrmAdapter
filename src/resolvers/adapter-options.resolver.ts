import { LockMode } from "@mikro-orm/sql";
import { AdapterErrorCode, VSRepoAdapterError } from "vsrepo";
import { MikroOrmAdapterOptions } from "../types/mikro-orm-types.type.js";

type OptionKey = keyof MikroOrmAdapterOptions;

/** Opções que vão para as leituras diretas (`findOne`, `findOneOrThrow`, `findMany`). */
const READ_KEYS = ["connectionType", "filters", "schema", "disableIdentityMap", "refresh", "logging"] as const;

/**
 * Opções que vão para as buscas internas das escritas e para as operações nativas. `connectionType` fica de
 * fora porque uma escrita roda na conexão da transação, `refresh` porque a releitura já usa `refresh` e
 * `disableIdentityMap` porque as escritas precisam das entidades gerenciadas.
 */
const SCOPE_KEYS = ["filters", "schema", "logging"] as const;

/** Opções de `count` e `exists`: uma leitura, só que sem identity map. */
const COUNT_KEYS = ["connectionType", "filters", "schema", "logging"] as const;

/**
 * Como cada grupo de métodos trata o lock:
 *
 * - `single`: o método trabalha em um registro, então aceita o lock pessimista e o otimista (`lockVersion`).
 * - `many`: o método trabalha em vários registros, então só aceita o lock pessimista, já que um `lockVersion` não
 *   tem sentido para mais de um registro.
 */
const SCOPES = {
    read: { keys: READ_KEYS, lock: "single" },
    readMany: { keys: READ_KEYS, lock: "many" },
    write: { keys: SCOPE_KEYS, lock: "single" },
    writeMany: { keys: SCOPE_KEYS, lock: "many" },
} as const;

export type AdapterOptionsScope = keyof typeof SCOPES;

/** Checagem de versão (lock otimista) a fazer na entidade depois de lida. */
export interface OptimisticCheck {
    lockVersion?: number | Date;
}

export interface ResolvedAdapterOptions {
    /** Opções extras do `em.find`/`em.findOne`: escopo (`filters`, `schema`, ...) e lock pessimista. */
    find: Record<string, unknown>;
    /** Presente quando `lockMode` é `OPTIMISTIC`; a checagem roda na entidade lida, depois do `find`. */
    optimistic?: OptimisticCheck;
}

function pick(options: MikroOrmAdapterOptions | undefined, keys: readonly OptionKey[]): Record<string, unknown> {
    const picked: Record<string, unknown> = {};

    for (const key of keys) {
        if (options?.[key] !== undefined) picked[key] = options[key];
    }

    return picked;
}

/** Só as opções de escopo (`filters`, `schema`, `logging`), para as operações que não usam lock. */
export function pickScopeOptions(options: MikroOrmAdapterOptions | undefined): Record<string, unknown> {
    return pick(options, SCOPE_KEYS);
}

/** Opções de `count` e `exists`. */
export function pickCountOptions(options: MikroOrmAdapterOptions | undefined): Record<string, unknown> {
    return pick(options, COUNT_KEYS);
}

/**
 * Converte o `adapterOptions` nas opções de busca do Mikro ORM para um grupo de métodos, validando as
 * combinações de lock antes de qualquer acesso ao banco.
 *
 * - `lockMode` (que não seja `OPTIMISTIC`) e `lockTableAliases` seguem para o `find`.
 * - `lockMode: OPTIMISTIC` não vai para o `find` (o Mikro ORM só o aceita no `findOne`, e o adapter lê com `find`):
 *   vira uma `OptimisticCheck`, que o `findFirst` roda na entidade lida.
 * - `lockVersion` sem `lockMode: OPTIMISTIC` é um erro de uso, e `OPTIMISTIC` num método de vários registros não é
 *   suportado. Ignorar qualquer um dos dois deixaria o usuário achando que está protegido.
 */
export function resolveAdapterOptions(
    options: MikroOrmAdapterOptions | undefined,
    scope: AdapterOptionsScope,
): ResolvedAdapterOptions {
    const { keys, lock } = SCOPES[scope];
    const find = pick(options, keys);

    if (options?.lockVersion != null && options.lockMode !== LockMode.OPTIMISTIC) {
        throw new VSRepoAdapterError(
            "The 'lockVersion' adapter option requires 'lockMode' to be LockMode.OPTIMISTIC.",
            AdapterErrorCode.INVALID_QUERY,
            null,
        );
    }

    if (options?.lockMode === LockMode.OPTIMISTIC) {
        if (lock === "many") {
            throw new VSRepoAdapterError(
                "The optimistic lock (LockMode.OPTIMISTIC) is not supported by methods that work on more than one " +
                    "record. Use it in methods that work on a single record, or use a pessimistic lock mode.",
                AdapterErrorCode.NOT_SUPPORTED,
                null,
            );
        }

        return { find, optimistic: { lockVersion: options.lockVersion } };
    }

    if (options?.lockMode !== undefined) find.lockMode = options.lockMode;
    if (options?.lockTableAliases !== undefined) find.lockTableAliases = options.lockTableAliases;

    return { find };
}

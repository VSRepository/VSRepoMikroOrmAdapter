import { DriverException, SqlEntityManager, TransactionPropagation, ValidationError } from "@mikro-orm/sql";
import { VSRepoAdapterError, VSRepoTransactionOptions } from "vsrepo";
import { resolveIsolationLevel } from "../resolvers/isolation-level.resolver.js";
import { mapMikroOrmError } from "../resolvers/map-mikro-orm-error.resolver.js";
import { MikroOrmTypes } from "../types/mikro-orm-types.type.js";

/**
 * `em.transactional` que também converte o erro do driver no `BEGIN`, no `COMMIT` e nos savepoints. O Mikro ORM só
 * converte os das queries, então uma FK `DEFERRED`, uma falha de serialização no commit ou o banco fora do ar chegariam
 * crus. O erro que sai de `fn` segue intacto, mesmo que se pareça com um de driver.
 */
export async function openTransaction<Em extends SqlEntityManager, R>(
    em: Em,
    fn: (tx: Em) => Promise<R>,
    options?: Parameters<Em["transactional"]>[1],
): Promise<R> {
    let inner: { error: unknown } | undefined;

    try {
        return await em.transactional(async tx => {
            try {
                return await fn(tx);
            } catch (error) {
                inner = { error };

                throw error;
            }
        }, options);
    } catch (error) {
        if (inner?.error === error || !isRawDriverError(error)) throw error;

        throw em.getPlatform().getExceptionConverter().convertException(error);
    }
}

function isRawDriverError(error: unknown): error is Error {
    if (!(error instanceof Error)) return false;
    if ([DriverException, ValidationError, VSRepoAdapterError].some(known => error instanceof known)) return false;

    return typeof (error as { code?: unknown }).code === "string";
}

/**
 * Abre uma transação em `em` e roda `fn` nela. É o que `runInTransaction` e `execInTransaction` compartilham.
 *
 * Se `em` já está numa transação (ex: o `tx` de um `transaction()` externo), abre uma transação aninhada: um
 * savepoint dentro da externa. Se `fn` lançar, só o savepoint sofre rollback: a transação externa segue aberta e
 * quem decide o que fazer com o erro é o chamador (se ele o deixar subir, a externa também sofre rollback). Se
 * `fn` terminar, o savepoint é liberado, mas nada é gravado de verdade até a transação externa dar commit.
 *
 * O Mikro ORM só aceita escolher o `isolationLevel` ao abrir a transação de verdade; num savepoint ele é ignorado
 * e vale o nível da transação externa. O `timeoutMs` continua valendo para o savepoint.
 */
export async function runMikroOrmTransaction<R>(
    em: SqlEntityManager,
    fn: (tx: SqlEntityManager) => Promise<R>,
    options: Omit<VSRepoTransactionOptions<MikroOrmTypes>, "db"> | undefined,
    operation: string,
): Promise<R> {
    const signal = options?.timeoutMs ? AbortSignal.timeout(options.timeoutMs) : undefined;

    try {
        const run = async (tx: SqlEntityManager) => {
            const result = await fn(tx);
            // O Mikro ORM faria este flush logo depois. Aqui dentro, o erro de um hook do usuário não se confunde com o do
            // commit.
            await tx.flush();

            return result;
        };

        return await openTransaction(em, run, {
            // É o padrão do Mikro ORM, mas fica explícito porque o aninhamento via savepoint é parte do contrato
            // do `db` no core: sem transação aberta cria uma nova, com transação aberta cria o savepoint.
            propagation: TransactionPropagation.NESTED,
            isolationLevel: options?.isolationLevel && resolveIsolationLevel(options.isolationLevel),
            signal,
        });
    } catch (error) {
        throw mapMikroOrmError(error, operation, signal);
    }
}

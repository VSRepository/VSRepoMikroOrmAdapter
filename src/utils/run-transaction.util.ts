import { SqlEntityManager, TransactionPropagation } from "@mikro-orm/sql";
import { VSRepoTransactionOptions } from "vsrepo";
import { resolveIsolationLevel } from "../resolvers/isolation-level.resolver.js";
import { mapMikroOrmError } from "../resolvers/map-mikro-orm-error.resolver.js";
import { MikroOrmTypes } from "../types/mikro-orm-types.type.js";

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
        return await em.transactional(fn, {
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

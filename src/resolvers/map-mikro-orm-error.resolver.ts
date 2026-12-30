import {
    CheckConstraintViolationException,
    ConnectionException,
    ConstraintViolationException,
    DatabaseObjectExistsException,
    DatabaseObjectNotFoundException,
    DeadlockException,
    DriverException,
    ForeignKeyConstraintViolationException,
    InvalidFieldNameException,
    LockWaitTimeoutException,
    MetadataError,
    NonUniqueFieldNameException,
    NotFoundError,
    NotNullConstraintViolationException,
    OptimisticLockError,
    ReadOnlyException,
    RowLevelSecurityViolationException,
    SyntaxErrorException,
    TransactionStateError,
    UniqueConstraintViolationException,
    ValidationError,
} from "@mikro-orm/sql";
import { AdapterErrorCode, VSRepoAdapterError } from "vsrepo";

/**
 * Cada entrada é checada em ordem com `instanceof`, então as subclasses precisam vir ANTES das suas classes base
 * (ex: `UniqueConstraintViolationException` antes de `ConstraintViolationException`, que vem antes de
 * `DriverException`). Os erros do driver (`DriverException` e subclasses) já chegam normalizados pelo
 * `ExceptionConverter` de cada plataforma do MikroORM, então a mesma tabela vale para PostgreSQL, MySQL, SQLite etc.
 *
 * @see https://mikro-orm.io/api/core
 */
const DRIVER_ERROR_CODE_MAP: ReadonlyArray<readonly [abstract new (...args: any[]) => Error, AdapterErrorCode]> = [
    // Constraints
    [UniqueConstraintViolationException, AdapterErrorCode.UNIQUE_CONSTRAINT_VIOLATION],
    [ForeignKeyConstraintViolationException, AdapterErrorCode.FOREIGN_KEY_VIOLATION],
    [NotNullConstraintViolationException, AdapterErrorCode.NOT_NULL_VIOLATION],
    [CheckConstraintViolationException, AdapterErrorCode.CHECK_VIOLATION],
    [RowLevelSecurityViolationException, AdapterErrorCode.ROW_NOT_ALLOWED],
    [ConstraintViolationException, AdapterErrorCode.CONSTRAINT_VIOLATION],

    // Locks
    [DeadlockException, AdapterErrorCode.DEADLOCK],
    [LockWaitTimeoutException, AdapterErrorCode.LOCK_TIMEOUT],

    // Objetos do schema
    [InvalidFieldNameException, AdapterErrorCode.TABLE_OR_COLUMN_NOT_FOUND],
    [DatabaseObjectNotFoundException, AdapterErrorCode.TABLE_OR_COLUMN_NOT_FOUND],
    [DatabaseObjectExistsException, AdapterErrorCode.INVALID_QUERY],
    [NonUniqueFieldNameException, AdapterErrorCode.INVALID_QUERY],
    [SyntaxErrorException, AdapterErrorCode.INVALID_QUERY],

    // Conexão / permissão
    [ConnectionException, AdapterErrorCode.CONNECTION_FAILED],
    [ReadOnlyException, AdapterErrorCode.ACCESS_DENIED],
];

/** Erros que o `ExceptionConverter` do Mikro ORM deixa como `DriverException` genérico, pelo código do driver. */
const DRIVER_CODE_FALLBACK: Readonly<Record<string, AdapterErrorCode>> = {
    // `NOWAIT` numa linha travada
    "55P03": AdapterErrorCode.LOCK_TIMEOUT, // PostgreSQL
    ER_LOCK_NOWAIT: AdapterErrorCode.LOCK_TIMEOUT, // MySQL

    // `NULL` num `UPDATE`: o Mikro ORM só reconhece o do `INSERT`
    "ORA-01407": AdapterErrorCode.NOT_NULL_VIOLATION,

    // Texto maior que a coluna
    "22001": AdapterErrorCode.VALUE_TOO_LONG, // PostgreSQL
    ER_DATA_TOO_LONG: AdapterErrorCode.VALUE_TOO_LONG, // MySQL e MariaDB
    "ORA-12899": AdapterErrorCode.VALUE_TOO_LONG, // Oracle
    "2628": AdapterErrorCode.VALUE_TOO_LONG, // SQL Server
    "8152": AdapterErrorCode.VALUE_TOO_LONG, // SQL Server até o 2017

    // Conexão recusada e host inexistente
    ECONNREFUSED: AdapterErrorCode.CONNECTION_FAILED,
    ENOTFOUND: AdapterErrorCode.CONNECTION_FAILED,
    "NJS-503": AdapterErrorCode.CONNECTION_FAILED, // Oracle
    "NJS-530": AdapterErrorCode.CONNECTION_FAILED, // Oracle
};

function mapDriverError(error: DriverException, operation: string): VSRepoAdapterError {
    const match = DRIVER_ERROR_CODE_MAP.find(([errorClass]) => error instanceof errorClass);
    // No SQL Server o `code` é sempre `EREQUEST`: quem identifica o erro é o `number`.
    const nativeCode = String((error as { number?: number }).number ?? error.code);
    const code = match?.[1] ?? DRIVER_CODE_FALLBACK[nativeCode] ?? AdapterErrorCode.UNKNOWN;
    const driverCode = error.code ?? (error.errno !== undefined ? String(error.errno) : undefined);

    return new VSRepoAdapterError(
        `'${operation}' failed${driverCode ? ` (driver code: ${driverCode})` : ""}: ${error.message}`,
        code,
        error,
    );
}

/**
 * Erros do próprio ORM (não vêm do driver). As subclasses de `ValidationError` (`OptimisticLockError`,
 * `MetadataError`, `NotFoundError`, `TransactionStateError`) vêm antes dela.
 */
function mapOrmError(error: ValidationError, operation: string): VSRepoAdapterError {
    if (error instanceof OptimisticLockError) {
        return new VSRepoAdapterError(
            `'${operation}' failed due to an optimistic lock conflict: ${error.message}`,
            AdapterErrorCode.TRANSACTION_CONFLICT,
            error,
        );
    }

    if (error instanceof NotFoundError) {
        return new VSRepoAdapterError(`'${operation}' failed: ${error.message}`, AdapterErrorCode.NOT_FOUND, error);
    }

    if (error instanceof MetadataError) {
        return new VSRepoAdapterError(
            `'${operation}' failed due to an invalid or missing entity metadata: ${error.message}`,
            AdapterErrorCode.MODEL_NOT_FOUND,
            error,
        );
    }

    if (error instanceof TransactionStateError) {
        // O MikroORM só diferencia esses casos pela mensagem (todos usam a mesma classe).
        const code = error.message.startsWith("Existing transaction found")
            ? AdapterErrorCode.TRANSACTION_ALREADY_STARTED
            : error.message.startsWith("No existing transaction found")
              ? AdapterErrorCode.TRANSACTION_NOT_STARTED
              : AdapterErrorCode.INVALID_DATA;

        return new VSRepoAdapterError(`'${operation}' failed: ${error.message}`, code, error);
    }

    // `ValidationError` genérico: o MikroORM não expõe um código, então só os casos mais comuns são
    // reconhecidos pela mensagem; o restante cai em `INVALID_DATA`.
    const code = /does not have property/.test(error.message)
        ? AdapterErrorCode.FIELD_NOT_FOUND
        : /open transaction is required/.test(error.message)
          ? AdapterErrorCode.TRANSACTION_NOT_STARTED
          : /Invalid query condition/.test(error.message)
            ? AdapterErrorCode.INVALID_QUERY
            : AdapterErrorCode.INVALID_DATA;

    return new VSRepoAdapterError(`'${operation}' failed: ${error.message}`, code, error);
}

/**
 * Converte um erro lançado pelo MikroORM (ou pelo driver por baixo dele) em `VSRepoAdapterError`, com um
 * `AdapterErrorCode` estável e independente do ORM. O erro original fica em `originalError`.
 *
 * Erros que não são do MikroORM (ex: um `UnauthorizedException` lançado pelo usuário dentro de uma
 * `runInTransaction`) são devolvidos intactos, e um `VSRepoAdapterError` já existente também não é reembrulhado.
 *
 * Quando o `signal` do timeout da transação já abortou, um erro que seria `UNKNOWN` vira `TIMEOUT`: o MikroORM
 * rejeita a query abortada com um `DriverException` genérico, que não guarda o motivo do abort.
 */
export function mapMikroOrmError(error: unknown, operation: string, signal?: AbortSignal): unknown {
    const mapped = mapWithoutSignal(error, operation);

    if (signal?.aborted && mapped instanceof VSRepoAdapterError && mapped.code === AdapterErrorCode.UNKNOWN) {
        return new VSRepoAdapterError(
            `'${operation}' timed out`,
            AdapterErrorCode.TIMEOUT,
            mapped.originalError ?? error,
        );
    }

    return mapped;
}

function mapWithoutSignal(error: unknown, operation: string): unknown {
    if (error instanceof VSRepoAdapterError) return error;

    if (error instanceof DriverException) return mapDriverError(error, operation);

    if (error instanceof ValidationError) return mapOrmError(error, operation);

    // `AbortSignal.timeout()` (usado no `timeoutMs` das transações) rejeita com um `DOMException` `TimeoutError`.
    if (error instanceof DOMException && error.name === "TimeoutError") {
        return new VSRepoAdapterError(`'${operation}' timed out`, AdapterErrorCode.TIMEOUT, error);
    }

    return error;
}

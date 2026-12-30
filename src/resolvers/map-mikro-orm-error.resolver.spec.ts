import {
    CheckConstraintViolationException,
    ConnectionException,
    ConstraintViolationException,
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
    TableExistsException,
    TableNotFoundException,
    TransactionStateError,
    UniqueConstraintViolationException,
    ValidationError,
} from "@mikro-orm/sql";
import { AdapterErrorCode, VSRepoAdapterError } from "vsrepo";
import { mapMikroOrmError } from "./map-mikro-orm-error.resolver.js";

const driverError = () => Object.assign(new Error("driver failure"), { code: "XX000" });

describe("mapMikroOrmError", () => {
    describe("erros do driver", () => {
        const cases: Array<[string, new (previous: Error) => DriverException, AdapterErrorCode]> = [
            [
                "UniqueConstraintViolationException",
                UniqueConstraintViolationException,
                AdapterErrorCode.UNIQUE_CONSTRAINT_VIOLATION,
            ],
            [
                "ForeignKeyConstraintViolationException",
                ForeignKeyConstraintViolationException,
                AdapterErrorCode.FOREIGN_KEY_VIOLATION,
            ],
            [
                "NotNullConstraintViolationException",
                NotNullConstraintViolationException,
                AdapterErrorCode.NOT_NULL_VIOLATION,
            ],
            ["CheckConstraintViolationException", CheckConstraintViolationException, AdapterErrorCode.CHECK_VIOLATION],
            [
                "RowLevelSecurityViolationException",
                RowLevelSecurityViolationException,
                AdapterErrorCode.ROW_NOT_ALLOWED,
            ],
            ["ConstraintViolationException", ConstraintViolationException, AdapterErrorCode.CONSTRAINT_VIOLATION],
            ["DeadlockException", DeadlockException, AdapterErrorCode.DEADLOCK],
            ["LockWaitTimeoutException", LockWaitTimeoutException, AdapterErrorCode.LOCK_TIMEOUT],
            ["TableNotFoundException", TableNotFoundException, AdapterErrorCode.TABLE_OR_COLUMN_NOT_FOUND],
            ["InvalidFieldNameException", InvalidFieldNameException, AdapterErrorCode.TABLE_OR_COLUMN_NOT_FOUND],
            ["TableExistsException", TableExistsException, AdapterErrorCode.INVALID_QUERY],
            ["NonUniqueFieldNameException", NonUniqueFieldNameException, AdapterErrorCode.INVALID_QUERY],
            ["SyntaxErrorException", SyntaxErrorException, AdapterErrorCode.INVALID_QUERY],
            ["ConnectionException", ConnectionException, AdapterErrorCode.CONNECTION_FAILED],
            ["ReadOnlyException", ReadOnlyException, AdapterErrorCode.ACCESS_DENIED],
            ["DriverException", DriverException, AdapterErrorCode.UNKNOWN],
        ];

        it.each(cases)("%s -> código correto, preservando o erro original", (_name, ErrorClass, expected) => {
            const original = new ErrorClass(driverError());

            const mapped = mapMikroOrmError(original, "create");

            expect(mapped).toBeInstanceOf(VSRepoAdapterError);
            expect((mapped as VSRepoAdapterError).code).toBe(expected);
            expect((mapped as VSRepoAdapterError).originalError).toBe(original);
            expect((mapped as VSRepoAdapterError).message).toContain("'create' failed");
        });

        // O `ExceptionConverter` do MikroORM deixa estes como `DriverException` genérico.
        it.each<[string, Record<string, unknown>, AdapterErrorCode]>([
            ["PostgreSQL: NOWAIT", { code: "55P03" }, AdapterErrorCode.LOCK_TIMEOUT],
            ["MySQL: NOWAIT", { code: "ER_LOCK_NOWAIT", errno: 3572 }, AdapterErrorCode.LOCK_TIMEOUT],
            ["Oracle: NULL num UPDATE", { code: "ORA-01407", errorNum: 1407 }, AdapterErrorCode.NOT_NULL_VIOLATION],
            ["PostgreSQL: texto longo", { code: "22001" }, AdapterErrorCode.VALUE_TOO_LONG],
            ["MySQL: texto longo", { code: "ER_DATA_TOO_LONG", errno: 1406 }, AdapterErrorCode.VALUE_TOO_LONG],
            ["Oracle: texto longo", { code: "ORA-12899", errorNum: 12899 }, AdapterErrorCode.VALUE_TOO_LONG],
            ["SQL Server: texto longo", { code: "EREQUEST", number: 2628 }, AdapterErrorCode.VALUE_TOO_LONG],
            ["SQL Server antigo: texto longo", { code: "EREQUEST", number: 8152 }, AdapterErrorCode.VALUE_TOO_LONG],
            ["conexão recusada", { code: "ECONNREFUSED", errno: -4078 }, AdapterErrorCode.CONNECTION_FAILED],
            ["host inexistente", { code: "ENOTFOUND", errno: -3008 }, AdapterErrorCode.CONNECTION_FAILED],
            ["Oracle: conexão recusada", { code: "NJS-503" }, AdapterErrorCode.CONNECTION_FAILED],
            ["Oracle: host inexistente", { code: "NJS-530" }, AdapterErrorCode.CONNECTION_FAILED],
        ])("%s -> reconhecido pelo código do driver", (_name, props, expected) => {
            const original = new DriverException(Object.assign(new Error("driver failure"), props));

            expect((mapMikroOrmError(original, "update") as VSRepoAdapterError).code).toBe(expected);
        });
    });

    describe("erros do ORM", () => {
        it("OptimisticLockError -> TRANSACTION_CONFLICT (e não INVALID_DATA, apesar de ser um ValidationError)", () => {
            const mapped = mapMikroOrmError(OptimisticLockError.lockFailed("Book"), "update") as VSRepoAdapterError;

            expect(mapped.code).toBe(AdapterErrorCode.TRANSACTION_CONFLICT);
        });

        it("NotFoundError -> NOT_FOUND", () => {
            const mapped = mapMikroOrmError(
                NotFoundError.findOneFailed("Book", { id: 1 }),
                "findOne",
            ) as VSRepoAdapterError;

            expect(mapped.code).toBe(AdapterErrorCode.NOT_FOUND);
        });

        it("MetadataError -> MODEL_NOT_FOUND", () => {
            const mapped = mapMikroOrmError(MetadataError.missingMetadata("Book"), "findMany") as VSRepoAdapterError;

            expect(mapped.code).toBe(AdapterErrorCode.MODEL_NOT_FOUND);
        });

        it("TransactionStateError diferencia 'já existe' de 'não existe' pela mensagem", () => {
            const alreadyStarted = mapMikroOrmError(TransactionStateError.transactionNotAllowed("never"), "x");
            const notStarted = mapMikroOrmError(TransactionStateError.requiredTransactionNotFound("mandatory"), "x");
            const other = mapMikroOrmError(TransactionStateError.invalidPropagation("foo"), "x");

            expect((alreadyStarted as VSRepoAdapterError).code).toBe(AdapterErrorCode.TRANSACTION_ALREADY_STARTED);
            expect((notStarted as VSRepoAdapterError).code).toBe(AdapterErrorCode.TRANSACTION_NOT_STARTED);
            expect((other as VSRepoAdapterError).code).toBe(AdapterErrorCode.INVALID_DATA);
        });

        it("ValidationError genérico -> INVALID_DATA, com os casos conhecidos refinados", () => {
            const generic = mapMikroOrmError(new ValidationError("algo inválido"), "save") as VSRepoAdapterError;
            const field = mapMikroOrmError(ValidationError.invalidPropertyName(class Book {}, "foo"), "findMany");
            const tx = mapMikroOrmError(ValidationError.transactionRequired(), "x");
            const cond = mapMikroOrmError(ValidationError.invalidQueryCondition({}), "findMany");

            expect(generic.code).toBe(AdapterErrorCode.INVALID_DATA);
            expect((field as VSRepoAdapterError).code).toBe(AdapterErrorCode.FIELD_NOT_FOUND);
            expect((tx as VSRepoAdapterError).code).toBe(AdapterErrorCode.TRANSACTION_NOT_STARTED);
            expect((cond as VSRepoAdapterError).code).toBe(AdapterErrorCode.INVALID_QUERY);
        });
    });

    describe("timeout", () => {
        it("DOMException TimeoutError (AbortSignal.timeout) -> TIMEOUT", () => {
            const original = new DOMException("The operation timed out", "TimeoutError");

            const mapped = mapMikroOrmError(original, "runInTransaction") as VSRepoAdapterError;

            expect(mapped.code).toBe(AdapterErrorCode.TIMEOUT);
            expect(mapped.originalError).toBe(original);
        });
    });

    describe("signal do timeout da transação", () => {
        const aborted = () => {
            const controller = new AbortController();
            controller.abort();

            return controller.signal;
        };

        it("converte um erro UNKNOWN (DriverException genérico do abort) em TIMEOUT quando o signal abortou", () => {
            const original = new DriverException(driverError());

            const mapped = mapMikroOrmError(original, "runInTransaction", aborted()) as VSRepoAdapterError;

            expect(mapped.code).toBe(AdapterErrorCode.TIMEOUT);
            expect(mapped.originalError).toBe(original);
        });

        it("converte também um VSRepoAdapterError UNKNOWN vindo de uma chamada interna da transação", () => {
            const inner = new VSRepoAdapterError("x", AdapterErrorCode.UNKNOWN, new Error("abort"));

            const mapped = mapMikroOrmError(inner, "runInTransaction", aborted()) as VSRepoAdapterError;

            expect(mapped.code).toBe(AdapterErrorCode.TIMEOUT);
            expect(mapped.originalError).toBe(inner.originalError);
        });

        it("mantém os erros que têm um código específico, mesmo com o signal abortado", () => {
            const mapped = mapMikroOrmError(
                new UniqueConstraintViolationException(driverError()),
                "runInTransaction",
                aborted(),
            ) as VSRepoAdapterError;

            expect(mapped.code).toBe(AdapterErrorCode.UNIQUE_CONSTRAINT_VIOLATION);
        });

        it("não altera os erros do usuário nem o UNKNOWN com o signal ainda ativo", () => {
            const user = new Error("business rule");

            expect(mapMikroOrmError(user, "runInTransaction", aborted())).toBe(user);
            expect(
                (
                    mapMikroOrmError(
                        new DriverException(driverError()),
                        "x",
                        new AbortController().signal,
                    ) as VSRepoAdapterError
                ).code,
            ).toBe(AdapterErrorCode.UNKNOWN);
        });
    });

    describe("passthrough", () => {
        it("não reembrulha um VSRepoAdapterError", () => {
            const error = new VSRepoAdapterError("x", AdapterErrorCode.NOT_FOUND, null);

            expect(mapMikroOrmError(error, "findOne")).toBe(error);
        });

        it("devolve intactos os erros que não são do MikroORM (ex: lançados pelo usuário)", () => {
            class UnauthorizedError extends Error {}
            const error = new UnauthorizedError("no");

            expect(mapMikroOrmError(error, "runInTransaction")).toBe(error);
            expect(mapMikroOrmError("string", "x")).toBe("string");
            expect(mapMikroOrmError(undefined, "x")).toBeUndefined();
        });
    });
});

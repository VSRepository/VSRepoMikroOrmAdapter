import { EntityMetadata, raw, ReferenceKind } from "@mikro-orm/sql";
import { AdapterErrorCode, VSRepoAdapterError, VSRepoWhere } from "vsrepo";
import { escapeLikePattern } from "../utils/escape-like-pattern.util.js";
import { isPlainObject } from "../validators/is-plain-object.validator.js";

export interface WhereParserOptions {
    /** Escapa `%`, `_` e `\` do valor de `contains`/`startsWith`/`endsWith`. */
    escapeLikeWildcards?: boolean;

    /**
     * Cita o alias da tabela no SQL de `ignoreCase` (`lower(<alias>."coluna")`), com as regras do banco. É preciso no
     * Oracle: o MikroORM cria o alias entre aspas (`"b0"`), e um `b0` sem aspas viraria `B0` e não seria encontrado.
     * Sem ele, o alias vai como está.
     */
    quoteIdentifier?: (identifier: string) => string;
}

/** Marcador sem nenhum caractere que algum banco precise escapar, citado no lugar do alias. */
const ALIAS_MARKER = "__vsrepo_alias__";

/**
 * Cita o alias com `quoteIdentifier`. O MikroORM entrega no lugar do alias um placeholder (`[::alias::]`) que ele mesmo
 * troca depois pelo alias real, e esse placeholder tem `]`, que o SQL Server escapa (`]]`) e quebra o identificador
 * (`[b0]].[title]`). Por isso cita-se um marcador neutro e só então ele é trocado pelo placeholder.
 */
function quoteAlias(alias: string, quoteIdentifier: WhereParserOptions["quoteIdentifier"]): string {
    if (!quoteIdentifier) return alias;

    return quoteIdentifier(ALIAS_MARKER).replace(ALIAS_MARKER, () => alias);
}

type Condition = Record<string, unknown>;

/**
 * Resultado da conversão de um campo: `main` é o valor que vai em `{ [campo]: main }` e `extras` são condições
 * que não cabem nele (ex: duas condições `$like` no mesmo campo) e precisam ser combinadas com `$and`.
 */
interface ParsedField {
    main?: unknown;
    extras: Condition[];
}

const identity = (value: string): string => value;

function toArray<V>(value: V | V[]): V[] {
    return Array.isArray(value) ? value : [value];
}

function toCondition(field: string, parsed: ParsedField): Condition {
    const condition: Condition = {};

    if (parsed.main !== undefined) condition[field] = parsed.main;
    if (parsed.extras.length > 0) condition.$and = parsed.extras;

    return condition;
}

function parseField(
    field: string,
    value: unknown,
    meta: EntityMetadata | undefined,
    options: WhereParserOptions,
): ParsedField {
    if (!isPlainObject(value)) {
        return { main: value, extras: [] };
    }

    const prop = meta?.properties[field];
    const targetMeta = prop?.targetMeta;
    const ignoreCase = value.ignoreCase === true;
    const escape = options.escapeLikeWildcards ? escapeLikePattern : identity;

    const ops: Condition = {};
    const extras: Condition[] = [];

    // Dois operadores iguais no mesmo campo (ex: `between` e `gte`) não cabem no mesmo objeto.
    const setOp = (op: string, operand: unknown): void => {
        if (op in ops) {
            extras.push({ [field]: { [op]: operand } });
        } else {
            ops[op] = operand;
        }
    };

    const addLike = (pattern: string): void => {
        if (!ignoreCase) {
            setOp("$like", pattern);
            return;
        }

        // `ilike` só existe no PostgreSQL, então a comparação sem case é feita com `lower()` em qualquer banco.
        const column = prop?.fieldNames?.[0];

        if (!column) {
            throw new VSRepoAdapterError(
                `Property "${field}" not found in the entity, so 'ignoreCase' can't be applied to it.`,
                AdapterErrorCode.FIELD_NOT_FOUND,
                null,
            );
        }

        extras.push({
            [raw((alias: string) => `lower(${quoteAlias(alias, options.quoteIdentifier)}.??)`, [column])]: {
                $like: raw("lower(?)", [pattern]),
            },
        });
    };

    const nested = (operand: unknown): Condition =>
        parseMikroOrmWhere(operand as VSRepoWhere<unknown>, targetMeta, options);

    for (const [key, operand] of Object.entries(value)) {
        if (operand === undefined) continue;

        switch (key) {
            case "ignoreCase":
                break;

            case "equals":
                setOp("$eq", operand);
                break;

            case "not": {
                if (!isPlainObject(operand)) {
                    setOp("$ne", operand);
                    break;
                }

                // O Mikro ORM não tem `$not` no nível do campo, então a negação vai para o nível do `where`.
                const inner = toCondition(field, parseField(field, operand, meta, options));

                if (Object.keys(inner).length > 0) extras.push({ $not: inner });
                break;
            }

            case "between": {
                const [min, max] = operand as [unknown, unknown];

                if (min !== undefined) setOp("$gte", min);
                if (max !== undefined) setOp("$lte", max);
                break;
            }

            case "in":
                setOp("$in", operand);
                break;

            case "notIn":
                setOp("$nin", operand);
                break;

            case "gt":
            case "gte":
            case "lt":
            case "lte":
                setOp(`$${key}`, operand);
                break;

            case "contains":
                addLike(`%${escape(operand as string)}%`);
                break;

            case "startsWith":
                addLike(`${escape(operand as string)}%`);
                break;

            case "endsWith":
                addLike(`%${escape(operand as string)}`);
                break;

            case "like":
                addLike(operand as string);
                break;

            // Filtro vazio: `_some` = existe ao menos um relacionado, `_none` = não existe nenhum. Já o `_every`
            // vazio não restringe nada (todos os relacionados, se houver, batem com "nada").
            case "_some":
            case "_none":
                setOp(`$${key.slice(1)}`, nested(operand));
                break;

            case "_every": {
                const condition = nested(operand);

                if (Object.keys(condition).length > 0) setOp("$every", condition);
                break;
            }

            // Filtro vazio: `_with` = o registro relacionado existe. Com filtro, a existência também é exigida: sem
            // ela, um filtro como `{ deletedAt: null }` bateria com os registros sem relação, já que o `left join`
            // traz `null` em todas as colunas. Uma propriedade embutida não tem uma coluna própria para checar.
            case "_with": {
                const condition = nested(operand);
                const isEmpty = Object.keys(condition).length === 0;

                if (!isEmpty) extras.push({ [field]: condition });
                if (isEmpty || prop?.kind !== ReferenceKind.EMBEDDED) extras.push({ [field]: { $ne: null } });
                break;
            }

            // Filtro vazio: `_without` = o registro relacionado não existe. Com filtro, mantém também os registros
            // sem relação, como o `isNot` do Prisma.
            case "_without": {
                const condition = nested(operand);

                extras.push(
                    Object.keys(condition).length > 0
                        ? { $or: [{ [field]: null }, { $not: { [field]: condition } }] }
                        : { [field]: null },
                );
                break;
            }

            default:
                ops[key] = operand;
        }
    }

    return { main: Object.keys(ops).length > 0 ? ops : undefined, extras };
}

/**
 * Converte um `VSRepoWhere` em um `where` do Mikro ORM.
 *
 * - Operadores de campo (`equals`, `not`, `in`, `gt`, `between`, `contains`, `like`, ...) viram os operadores
 *   `$`-prefixados correspondentes. Com `ignoreCase`, os filtros de texto usam `lower(coluna) like lower(?)`
 *   (no SQLite, `lower()` só converte caracteres ASCII).
 * - `AND`/`OR`/`NOT` viram `$and`/`$or`/`$not` (`NOT` com array: nenhuma condição pode bater).
 * - `_some`/`_every`/`_none` (to-many) viram `$some`/`$every`/`$none`; `_with`/`_without` (to-one) filtram pela
 *   relação, e `_without` também mantém os registros sem relação.
 * - Com filtro vazio (`{}`): `_with` = a relação existe, `_without` = a relação não existe, `_some` = existe ao
 *   menos um relacionado, `_none` = não existe nenhum e `_every` não restringe nada.
 * - Valores `undefined` são ignorados.
 *
 * @param meta Metadata da entidade, usada para achar a coluna dos filtros com `ignoreCase` (e dos aninhados).
 */
export function parseMikroOrmWhere<T>(
    where: VSRepoWhere<T> | undefined,
    meta?: EntityMetadata,
    options: WhereParserOptions = {},
): Condition {
    if (!where) return {};

    const result: Condition = {};
    const and: Condition[] = [];

    const parseNested = (nestedWhere: unknown): Condition =>
        parseMikroOrmWhere(nestedWhere as VSRepoWhere<T>, meta, options);

    for (const [key, value] of Object.entries(where)) {
        if (value === undefined) continue;

        switch (key) {
            case "AND":
                result.$and = toArray(value).map(parseNested);
                break;

            case "OR":
                result.$or = toArray(value).map(parseNested);
                break;

            case "NOT":
                result.$not = Array.isArray(value) ? { $or: value.map(parseNested) } : parseNested(value);
                break;

            default: {
                const parsed = parseField(key, value, meta, options);

                if (parsed.main !== undefined) result[key] = parsed.main;
                and.push(...parsed.extras);
            }
        }
    }

    if (and.length > 0) {
        result.$and = [...((result.$and as Condition[] | undefined) ?? []), ...and];
    }

    return result;
}

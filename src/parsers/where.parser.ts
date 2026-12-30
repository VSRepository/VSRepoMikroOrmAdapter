import { EntityMetadata, EntityProperty, isRaw, JsonType, raw, ReferenceKind } from "@mikro-orm/sql";
import { AdapterErrorCode, VSRepoAdapterError, VSRepoWhere } from "vsrepo";
import { MikroOrmProvider } from "../types/mikro-orm-provider.type.js";
import { escapeLikePattern } from "../utils/escape-like-pattern.util.js";
import { isPlainObject } from "../validators/is-plain-object.validator.js";

export interface WhereParserOptions {
    /** Escapa `%`, `_` e `\` do valor de `contains`/`startsWith`/`endsWith`. */
    escapeLikeWildcards?: boolean;

    /** Define como os curingas são escapados: com colchetes no SQL Server, com `\` nos outros. */
    provider?: MikroOrmProvider;

    /**
     * Cita o alias da tabela no SQL de `ignoreCase` (`lower(<alias>."coluna")`), com as regras do banco. É preciso no
     * Oracle: o MikroORM cria o alias entre aspas (`"b0"`), e um `b0` sem aspas viraria `B0` e não seria encontrado.
     * Sem ele, o alias vai como está.
     */
    quoteIdentifier?: (identifier: string) => string;

    /**
     * Com `false`, o SQL de `ignoreCase` cita as colunas da própria entidade sem o alias, que um `UPDATE`/`DELETE` não
     * tem. As das relações continuam com o alias da subquery ou do join delas.
     */
    rootAlias?: boolean;

    /** Chamado quando o SQL de `ignoreCase` cita uma coluna da própria entidade. */
    onRootIgnoreCase?: () => void;
}

/** Marcador sem nenhum caractere que algum banco precise escapar, citado no lugar do alias. */
const ALIAS_MARKER = "__vsrepo_alias__";

/**
 * `lower()` da coluna (ou da formula) de `prop`, para o `ignoreCase`. O MikroORM entrega no lugar do alias um placeholder
 * (`[::alias::]`) que ele mesmo troca depois pelo alias real, e esse placeholder tem `]`, que o SQL Server escapa (`]]`)
 * e quebra o identificador (`[b0]].[title]`). Por isso cita-se um marcador neutro e só então ele é trocado pelo placeholder.
 */
function lowerColumn(
    prop: EntityProperty,
    meta: EntityMetadata,
    { quoteIdentifier = id => id, rootAlias }: WhereParserOptions,
) {
    const marker = quoteIdentifier(ALIAS_MARKER);
    const column = prop.fieldNames[0]!;
    let sql = `${marker}.??`;
    let params = [column];

    if (prop.formula) {
        // Os mesmos argumentos com que o MikroORM chama a formula: as colunas com o alias sem aspas, e a tabela com aspas.
        const columns = meta.createColumnMappingObject(() => ALIAS_MARKER, marker);
        const schema = meta.schema === "*" ? undefined : meta.schema;
        const qualifiedName = schema ? `${schema}.${meta.tableName}` : meta.tableName;
        const table = { alias: marker, name: meta.tableName, schema, qualifiedName, toString: () => marker };
        const formula = prop.formula(columns as any, table as any);

        // O `quoteIdentifier` da plataforma também resolve um `raw`, inclusive os parâmetros dele.
        sql = isRaw(formula) ? quoteIdentifier(formula as any) : formula;
        params = [];
    } else if (meta.tptParent && rootAlias !== false) {
        // Na herança TPT, é pelo nome da coluna no SQL que o MikroORM acha a tabela dela: como parâmetro, ele não a vê.
        sql = `${marker}.${quoteIdentifier(column)}`;
        params = [];
    }

    if (rootAlias === false) {
        return raw(`lower(${sql.replaceAll(`${marker}.`, "").replaceAll(`${ALIAS_MARKER}.`, "")})`, params);
    }

    return raw((alias: string) => `lower(${sql.replaceAll(ALIAS_MARKER, () => alias)})`, params);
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

/**
 * Diz se algum filtro, em qualquer nível, usa `ignoreCase`, ou `_some`, `_every` ou `_none`, que viram uma subquery na
 * tabela.
 */
export function usesIgnoreCaseOrToMany(where: unknown): boolean {
    if (Array.isArray(where)) return where.some(usesIgnoreCaseOrToMany);
    if (!isPlainObject(where)) return false;

    return (
        where.ignoreCase === true ||
        where._some !== undefined ||
        where._every !== undefined ||
        where._none !== undefined ||
        Object.values(where).some(usesIgnoreCaseOrToMany)
    );
}

function toArray<V>(value: V | V[]): V[] {
    return Array.isArray(value) ? value : [value];
}

function toCondition(field: string, parsed: ParsedField): Condition {
    const condition: Condition = {};

    if (parsed.main !== undefined) condition[field] = parsed.main;
    if (parsed.extras.length > 0) condition.$and = parsed.extras;

    return condition;
}

/**
 * Nega as condições de uma PK dentro do próprio campo (`{ id: { $not: ... } }`). Dentro de uma relação, o Mikro ORM troca o
 * alias da PK pelo da entidade raiz em um `{ $and: [{ $not: { id } }] }`, e compararia a tabela errada.
 *
 * Contorna https://github.com/mikro-orm/mikro-orm/issues/9104: com a correção na versão mínima, basta o `$not` de fora.
 */
function negatePrimaryKey(field: string, { main, extras }: ParsedField): Condition | undefined {
    const conditions = [...(main === undefined ? [] : [{ [field]: main }]), ...extras].map(condition =>
        isPlainObject(condition[field]) ? { [field]: { $not: condition[field] } } : { $not: condition },
    );

    return conditions.length > 1 ? { $or: conditions } : conditions[0];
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
    const escape = (text: string): string =>
        options.escapeLikeWildcards ? escapeLikePattern(text, options.provider) : text;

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

    /** Com `ignoreCase`, compara os textos com `lower()`, que existe em qualquer banco, ao contrário do `ilike`. */
    const addComparison = (op: string, operand: unknown): void => {
        const operands: unknown[] = Array.isArray(operand) ? operand : [operand];

        if (!ignoreCase || !operands.some(item => typeof item === "string")) {
            setOp(op, operand);
            return;
        }

        if (!meta || !prop?.fieldNames?.[0]) {
            throw new VSRepoAdapterError(
                `Property "${field}" not found in the entity, so 'ignoreCase' can't be applied to it.`,
                AdapterErrorCode.FIELD_NOT_FOUND,
                null,
            );
        }

        // Dentro de um `raw`, o MikroORM não converte o valor com o custom type do campo.
        const { customType } = prop;
        const toDatabase = (item: unknown): unknown =>
            customType && !(customType instanceof JsonType) && item != null
                ? customType.convertToDatabaseValue(item, customType.platform!, {
                      fromQuery: true,
                      key: op,
                      mode: "query",
                  })
                : item;
        const lowered = operands.map(item => raw("lower(?)", [toDatabase(item)]));

        options.onRootIgnoreCase?.();

        extras.push({ [lowerColumn(prop, meta, options)]: { [op]: Array.isArray(operand) ? lowered : lowered[0] } });
    };

    const nested = (operand: unknown): Condition =>
        parseMikroOrmWhere(
            operand as VSRepoWhere<unknown>,
            targetMeta,
            // Uma propriedade embutida fica na mesma tabela
            prop?.kind === ReferenceKind.EMBEDDED
                ? options
                : { ...options, rootAlias: true, onRootIgnoreCase: undefined },
        );

    for (const [key, operand] of Object.entries(value)) {
        if (operand === undefined) continue;

        switch (key) {
            case "ignoreCase":
                break;

            case "equals":
                addComparison("$eq", operand);
                break;

            case "not": {
                if (!isPlainObject(operand)) {
                    addComparison("$ne", operand);
                    break;
                }

                const parsed = parseField(field, { ignoreCase, ...operand }, meta, options);

                // Uma PK que é FK já sai com o alias certo no `$not` de fora, e erra com ele dentro do campo.
                if (prop?.primary && !targetMeta) {
                    const negated = negatePrimaryKey(field, parsed);

                    if (negated) extras.push(negated);
                    break;
                }

                const inner = toCondition(field, parsed);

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
                addComparison("$in", operand);
                break;

            case "notIn":
                addComparison("$nin", operand);
                break;

            case "gt":
            case "gte":
            case "lt":
            case "lte":
                addComparison(`$${key}`, operand);
                break;

            case "contains":
                addComparison("$like", `%${escape(operand as string)}%`);
                break;

            case "startsWith":
                addComparison("$like", `${escape(operand as string)}%`);
                break;

            case "endsWith":
                addComparison("$like", `%${escape(operand as string)}`);
                break;

            case "like":
                addComparison("$like", operand);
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
                // Sempre verdadeiro, mas não é um filtro ausente: um `OR` ou `NOT` não pode descartá-lo como vazio.
                else extras.push({ [raw("1 = 1")]: [] });
                break;
            }

            // Filtro vazio: `_with` = o registro relacionado existe. Com filtro, a existência também é exigida: sem
            // ela, um filtro como `{ deletedAt: null }` bateria com os registros sem relação, já que o `left join`
            // traz `null` em todas as colunas. Uma propriedade embutida não tem uma coluna própria para checar, e uma
            // relação que é a PK nunca é nula (dentro de outra relação, o Mikro ORM inverteria essa condição).
            case "_with": {
                const condition = nested(operand);
                const isEmpty = Object.keys(condition).length === 0;

                if (!isEmpty) extras.push({ [field]: condition });
                if (prop?.primary) {
                    if (isEmpty) extras.push({ [raw("1 = 1")]: [] });
                } else if (isEmpty || prop?.kind !== ReferenceKind.EMBEDDED) {
                    extras.push({ [field]: { $ne: null } });
                }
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
 *   `$`-prefixados correspondentes. Com `ignoreCase`, os textos são comparados com `lower(coluna)` e `lower(?)`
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

    const parseNonEmpty = (nestedWhere: unknown): Condition[] =>
        toArray(nestedWhere)
            .map(parseNested)
            .filter(condition => Object.keys(condition).length > 0);

    for (const [key, value] of Object.entries(where)) {
        if (value === undefined) continue;

        switch (key) {
            // Sem condições, não cria o `$and`: assim um `AND` vazio também conta como vazio dentro de um `OR` ou `NOT`.
            case "AND": {
                const conditions = parseNonEmpty(value);

                if (conditions.length > 0) result.$and = conditions;
                break;
            }

            // Só com itens vazios, vira `$or: []`, que não bate com nada. Com `$or: [{}]`, traria todos os registros.
            case "OR":
                result.$or = parseNonEmpty(value);
                break;

            // Uma negação vazia não restringe nada, mas o Mikro ORM converte `$not: {}` em uma condição que nunca bate.
            case "NOT": {
                const negated = parseNonEmpty(value);

                if (negated.length === 0) break;

                // Um `$not` direto dentro de outro gera um SQL inválido dentro de uma relação, então ele vai no `$or`.
                result.$not = negated.length > 1 || "$not" in negated[0]! ? { $or: negated } : negated[0];
                break;
            }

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

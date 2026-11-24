import { Ordering } from "vsrepo";
import { isPlainObject } from "../validators/is-plain-object.validator.js";

type OrderObject = Record<string, unknown>;

function parseOrderByField(order: OrderObject): OrderObject {
    const result: OrderObject = {};

    for (const [key, value] of Object.entries(order)) {
        if (value === undefined) continue;

        result[key] =
            typeof value === "string" ? value.toLowerCase() : isPlainObject(value) ? parseOrderByField(value) : value;
    }

    return result;
}

/**
 * Converte um `Ordering` em um `orderBy` do Mikro ORM: as direções passam para minúsculo (`asc`/`desc`) e a
 * ordenação por campos de relações to-one (objeto aninhado) é mantida.
 */
export function parseMikroOrmOrderBy<T>(order: Ordering<T> | undefined): OrderObject | OrderObject[] | undefined {
    if (!order) return undefined;

    if (Array.isArray(order)) {
        return order.map(o => parseOrderByField(o));
    }

    return parseOrderByField(order);
}

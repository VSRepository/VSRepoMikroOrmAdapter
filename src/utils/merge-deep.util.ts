import { isPlainObject } from "../validators/is-plain-object.validator.js";

/**
 * Junta dois objetos literais recursivamente: objetos de mesma chave são mesclados e, nos demais casos, o valor
 * de `source` vence.
 */
export function mergeDeep(target: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown> {
    const result = { ...target };

    for (const [key, value] of Object.entries(source)) {
        const current = result[key];

        result[key] = isPlainObject(current) && isPlainObject(value) ? mergeDeep(current, value) : value;
    }

    return result;
}

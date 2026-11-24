/**
 * Indica se `value` é um objeto literal (`{}` ou `Object.create(null)`). Instâncias de classe (`Date`, `Decimal`,
 * etc.) e arrays não são considerados objetos literais.
 */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (typeof value !== "object" || value === null) return false;

    const proto = Object.getPrototypeOf(value);

    return proto === Object.prototype || proto === null;
}

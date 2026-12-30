import { SqlEntityManager } from "@mikro-orm/sql";

type LoggerContext = NonNullable<Parameters<SqlEntityManager["setLoggerContext"]>[0]>;

/** Os `context` em uso em cada EntityManager, e o que ele tinha antes do primeiro. */
const active = new WeakMap<SqlEntityManager, { original: LoggerContext; contexts: LoggerContext[] }>();

/**
 * Roda `fn` com `context` somado ao contexto de log de `em`. É a única forma de ele chegar às queries do `flush`, que não
 * recebe opções.
 *
 * Chamadas paralelas no mesmo `em` podem trocar o rótulo entre si, mas, quando todas terminam, o contexto original volta.
 */
export async function withLoggerContext<R>(
    em: SqlEntityManager,
    context: LoggerContext | undefined,
    fn: () => Promise<R>,
): Promise<R> {
    if (!context) return await fn();

    const state = active.get(em) ?? { original: em.getLoggerContext(), contexts: [] };
    const apply = () => em.setLoggerContext(Object.assign({}, state.original, ...state.contexts));

    active.set(em, state);
    state.contexts.push(context);
    apply();

    try {
        return await fn();
    } finally {
        state.contexts.splice(state.contexts.indexOf(context), 1);

        if (state.contexts.length > 0) {
            apply();
        } else {
            active.delete(em);
            em.setLoggerContext(state.original);
        }
    }
}

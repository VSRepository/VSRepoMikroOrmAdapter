import { IsolationLevel } from "@mikro-orm/sql";
import { VSRepoIsolationLevel } from "vsrepo";

const isolationLevelRecord: Readonly<Record<VSRepoIsolationLevel, IsolationLevel>> = {
    ReadCommitted: IsolationLevel.READ_COMMITTED,
    ReadUncommitted: IsolationLevel.READ_UNCOMMITTED,
    RepeatableRead: IsolationLevel.REPEATABLE_READ,
    Serializable: IsolationLevel.SERIALIZABLE,
    Snapshot: IsolationLevel.SNAPSHOT,
};

export function resolveIsolationLevel(
    isolationLevel: VSRepoIsolationLevel | `${VSRepoIsolationLevel}`,
): IsolationLevel {
    return isolationLevelRecord[isolationLevel];
}

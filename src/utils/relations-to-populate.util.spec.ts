import { describe, expect, it } from "vitest";
import { EntityMetadata, ReferenceKind } from "@mikro-orm/sql";
import { resolveRelationsToPopulate } from "./relations-to-populate.util.js";

const meta = {
    properties: {
        name: { kind: ReferenceKind.SCALAR },
        owner: { kind: ReferenceKind.MANY_TO_ONE },
        profile: { kind: ReferenceKind.ONE_TO_ONE },
        notes: { kind: ReferenceKind.ONE_TO_MANY },
        tags: { kind: ReferenceKind.MANY_TO_MANY },
    },
} as unknown as EntityMetadata;

describe("resolveRelationsToPopulate", () => {
    it("populates collections received as an array", () => {
        expect(resolveRelationsToPopulate(meta, { notes: [{ id: 1 }], tags: [1, 2] })).toEqual(["notes", "tags"]);
    });

    it("populates collections received as an empty array (they must be cleared)", () => {
        expect(resolveRelationsToPopulate(meta, { tags: [] })).toEqual(["tags"]);
    });

    it("does not populate to-one relations, whatever they receive", () => {
        expect(resolveRelationsToPopulate(meta, { owner: { id: 1, name: "x" }, profile: { id: 2 } })).toEqual([]);
        expect(resolveRelationsToPopulate(meta, { owner: 1, profile: null })).toEqual([]);
    });

    it("ignores undefined values, null collections, scalars and unknown keys", () => {
        expect(
            resolveRelationsToPopulate(meta, {
                name: "x",
                notes: undefined,
                tags: null,
                unknown: [1],
                owner: undefined,
            }),
        ).toEqual([]);
    });
});

import { mergeDeep } from "./merge-deep.util.js";

describe("mergeDeep", () => {
    it("should merge nested plain objects", () => {
        expect(mergeDeep({ a: { x: 1 }, b: 1 }, { a: { y: 2 }, c: 3 })).toEqual({ a: { x: 1, y: 2 }, b: 1, c: 3 });
    });

    it("should let the source win on non-object values", () => {
        expect(mergeDeep({ a: 1, b: { x: 1 } }, { a: 2, b: "asc" })).toEqual({ a: 2, b: "asc" });
    });

    it("should not mutate its arguments", () => {
        const target = { a: { x: 1 } };

        mergeDeep(target, { a: { y: 2 } });

        expect(target).toEqual({ a: { x: 1 } });
    });
});

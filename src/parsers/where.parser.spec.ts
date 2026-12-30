import { VSRepoWhere } from "vsrepo";
import { AdapterErrorCode, VSRepoAdapterError } from "vsrepo";
import { parseMikroOrmWhere } from "./where.parser.js";

interface Book {
    id: number;
    title: string;
    pages: number;
    author: { name: string } | null;
}

const parse = (where: unknown, options?: { escapeLikeWildcards?: boolean }) =>
    parseMikroOrmWhere(where as VSRepoWhere<Book>, undefined, options) as any;

describe("parseMikroOrmWhere", () => {
    it("should return an empty where for undefined or empty filters", () => {
        expect(parse(undefined)).toEqual({});
        expect(parse({})).toEqual({});
    });

    it("should keep direct values, nulls and skip undefined", () => {
        expect(parse({ title: "a", pages: 1, author: null, id: undefined })).toEqual({
            title: "a",
            pages: 1,
            author: null,
        });
    });

    it("should keep Date values untouched", () => {
        const date = new Date();

        expect(parse({ createdAt: date })).toEqual({ createdAt: date });
    });

    it("should convert comparison operators", () => {
        expect(parse({ pages: { equals: 1, gt: 2, gte: 3, lt: 4, lte: 5 } })).toEqual({
            pages: { $eq: 1, $gt: 2, $gte: 3, $lt: 4, $lte: 5 },
        });
    });

    it("should convert in and notIn", () => {
        expect(parse({ pages: { in: [1, 2], notIn: [3] } })).toEqual({ pages: { $in: [1, 2], $nin: [3] } });
    });

    it("should convert between into an inclusive range", () => {
        expect(parse({ pages: { between: [1, 5] } })).toEqual({ pages: { $gte: 1, $lte: 5 } });
    });

    it("should convert a scalar not into $ne", () => {
        expect(parse({ pages: { not: 5 } })).toEqual({ pages: { $ne: 5 } });
        expect(parse({ pages: { not: null } })).toEqual({ pages: { $ne: null } });
    });

    it("should move a not with operators to a $not condition", () => {
        expect(parse({ pages: { not: { in: [1, 2] } } })).toEqual({ $and: [{ $not: { pages: { $in: [1, 2] } } }] });
    });

    it("should negate a primary key inside the field", () => {
        const meta: any = { properties: { id: { primary: true, fieldNames: ["id"] } } };
        const parsePk = (id: any) => parseMikroOrmWhere({ id } as any, meta);

        expect(parsePk({ not: { in: [1, 2] } })).toEqual({ $and: [{ id: { $not: { $in: [1, 2] } } }] });
        expect(parsePk({ not: { gt: 1, lt: 3 } })).toEqual({ $and: [{ id: { $not: { $gt: 1, $lt: 3 } } }] });
        expect(parsePk({ not: { between: [1, 5], gte: 2 } })).toEqual({
            $and: [{ $or: [{ id: { $not: { $gte: 1, $lte: 5 } } }, { id: { $not: { $gte: 2 } } }] }],
        });
        expect(parsePk({ not: {} })).toEqual({});
    });

    it("should convert the string filters into $like patterns", () => {
        expect(parse({ title: { contains: "a" } })).toEqual({ title: { $like: "%a%" } });
        expect(parse({ title: { startsWith: "a" } })).toEqual({ title: { $like: "a%" } });
        expect(parse({ title: { endsWith: "a" } })).toEqual({ title: { $like: "%a" } });
        expect(parse({ title: { like: "a_c%" } })).toEqual({ title: { $like: "a_c%" } });
    });

    it("should not escape wildcards by default", () => {
        expect(parse({ title: { contains: "100%_" } })).toEqual({ title: { $like: "%100%_%" } });
    });

    it("should escape wildcards of contains/startsWith/endsWith when escapeLikeWildcards is on", () => {
        const options = { escapeLikeWildcards: true };

        expect(parse({ title: { contains: "100%_" } }, options)).toEqual({ title: { $like: "%100\\%\\_%" } });
        expect(parse({ title: { startsWith: "a_" } }, options)).toEqual({ title: { $like: "a\\_%" } });
        expect(parse({ title: { endsWith: "%a" } }, options)).toEqual({ title: { $like: "%\\%a" } });
    });

    it("should never escape the value of like", () => {
        expect(parse({ title: { like: "a_%" } }, { escapeLikeWildcards: true })).toEqual({ title: { $like: "a_%" } });
    });

    it("should combine repeated operators of the same field with $and", () => {
        expect(parse({ title: { contains: "a", startsWith: "b" } })).toEqual({
            title: { $like: "%a%" },
            $and: [{ title: { $like: "b%" } }],
        });
        expect(parse({ pages: { between: [1, 5], gte: 2 } })).toEqual({
            pages: { $gte: 1, $lte: 5 },
            $and: [{ pages: { $gte: 2 } }],
        });
    });

    it("should convert AND, OR and NOT", () => {
        expect(parse({ AND: [{ pages: 1 }, { title: "a" }], OR: { pages: 2 }, NOT: { pages: 3 } })).toEqual({
            $and: [{ pages: 1 }, { title: "a" }],
            $or: [{ pages: 2 }],
            $not: { pages: 3 },
        });
    });

    it("should convert a NOT array into 'none of them'", () => {
        expect(parse({ NOT: [{ pages: 1 }, { pages: 2 }] })).toEqual({ $not: { $or: [{ pages: 1 }, { pages: 2 }] } });
    });

    it("should merge field extras with AND", () => {
        expect(parse({ AND: { pages: 1 }, title: { contains: "a", endsWith: "b" } })).toEqual({
            $and: [{ pages: 1 }, { title: { $like: "%b" } }],
            title: { $like: "%a%" },
        });
    });

    it("should convert the to-many operators", () => {
        expect(parse({ books: { _some: { pages: { gt: 1 } }, _every: { pages: 2 }, _none: { title: "a" } } })).toEqual({
            books: { $some: { pages: { $gt: 1 } }, $every: { pages: 2 }, $none: { title: "a" } },
        });
    });

    it("should convert _with into a filter on the relation", () => {
        expect(parse({ author: { _with: { name: "a" } } })).toEqual({
            $and: [{ author: { name: "a" } }, { author: { $ne: null } }],
        });
    });

    it("should not require the existence of an embedded property on _with", () => {
        const meta: any = { properties: { address: { kind: "embedded" } } };

        expect(parseMikroOrmWhere({ address: { _with: { city: "a" } } } as any, meta)).toEqual({
            $and: [{ address: { city: "a" } }],
        });
    });

    it("should ignore the empty items of an OR", () => {
        expect(parse({ OR: [{}, { pages: 1 }, { title: undefined }] })).toEqual({ $or: [{ pages: 1 }] });
        expect(parse({ OR: [{ title: undefined }] })).toEqual({ $or: [] });
    });

    it("should ignore an empty AND, also inside an OR or a NOT", () => {
        expect(parse({ AND: [] })).toEqual({});
        expect(parse({ AND: [{}, { pages: 1 }] })).toEqual({ $and: [{ pages: 1 }] });
        expect(parse({ OR: [{ AND: [{}] }] })).toEqual({ $or: [] });
        expect(parse({ NOT: { AND: [{ title: undefined }] } })).toEqual({});
    });

    it("should ignore an empty NOT", () => {
        expect(parse({ NOT: {} })).toEqual({});
        expect(parse({ NOT: [] })).toEqual({});
        expect(parse({ NOT: { pages: undefined } })).toEqual({});
        expect(parse({ NOT: [{}, { pages: 1 }] })).toEqual({ $not: { pages: 1 } });
    });

    it("should wrap a NOT directly inside another one", () => {
        expect(parse({ NOT: { NOT: { pages: 1 } } })).toEqual({ $not: { $or: [{ $not: { pages: 1 } }] } });
    });

    it("should convert AND, OR and NOT inside the relation operators", () => {
        expect(
            parse({
                books: {
                    _some: { AND: [{ pages: 1 }, { title: "a" }] },
                    _every: { OR: [{ pages: { gt: 1 } }, { title: "a" }] },
                    _none: { NOT: { pages: 2 } },
                },
            }),
        ).toEqual({
            books: {
                $some: { $and: [{ pages: 1 }, { title: "a" }] },
                $every: { $or: [{ pages: { $gt: 1 } }, { title: "a" }] },
                $none: { $not: { pages: 2 } },
            },
        });
        expect(parse({ author: { _with: { OR: [{ name: "a" }, { name: "b" }] } } })).toEqual({
            $and: [{ author: { $or: [{ name: "a" }, { name: "b" }] } }, { author: { $ne: null } }],
        });
    });

    it("should keep the records without relation on _without", () => {
        expect(parse({ author: { _without: { name: "a" } } })).toEqual({
            $and: [{ $or: [{ author: null }, { $not: { author: { name: "a" } } }] }],
        });
    });

    it("should convert empty relation filters into existence checks", () => {
        expect(parse({ author: { _with: {} } })).toEqual({ $and: [{ author: { $ne: null } }] });
        expect(parse({ author: { _without: {} } })).toEqual({ $and: [{ author: null }] });
        expect(parse({ books: { _some: {} } })).toEqual({ books: { $some: {} } });
        expect(parse({ books: { _none: {} } })).toEqual({ books: { $none: {} } });
    });

    it("should convert an empty _every into a condition that is always true, and not into an empty one", () => {
        const { $and }: any = parse({ books: { _every: {} } });

        expect(Object.getOwnPropertySymbols($and[0]).length + Object.keys($and[0]).length).toBe(1);
        expect(parse({ OR: [{ books: { _every: {} } }] }).$or).toHaveLength(1);
    });

    it("should convert ignoreCase into a lower() comparison", () => {
        const meta: any = { properties: { title: { fieldNames: ["title_col"] } } };
        const result: any = parseMikroOrmWhere({ title: { contains: "A", ignoreCase: true } } as any, meta);

        expect(result.title).toBeUndefined();
        expect(result.$and).toHaveLength(1);
        expect(Object.getOwnPropertySymbols(result.$and[0])).toHaveLength(1);
    });

    it("should apply ignoreCase to every text operator, and only to text values", () => {
        const meta: any = { properties: { title: { fieldNames: ["title_col"] } } };
        const operators = (filter: any): string[] => {
            const { title, $and }: any = parseMikroOrmWhere({ title: { ...filter, ignoreCase: true } } as any, meta);

            expect(title).toBeUndefined();

            return $and.flatMap((c: any) => Object.keys(c[Object.getOwnPropertySymbols(c)[0]!]));
        };

        expect(operators({ equals: "a", not: "b" })).toEqual(["$eq", "$ne"]);
        expect(operators({ in: ["a", "b"], notIn: ["c"] })).toEqual(["$in", "$nin"]);
        expect(operators({ gt: "a", gte: "a", lt: "b", lte: "b" })).toEqual(["$gt", "$gte", "$lt", "$lte"]);
        expect(parseMikroOrmWhere({ title: { equals: null, in: [], ignoreCase: true } } as any, meta)).toEqual({
            title: { $eq: null, $in: [] },
        });
    });

    it("should pass ignoreCase on to the filter of a not", () => {
        const meta: any = { properties: { title: { fieldNames: ["title_col"] } } };
        const result: any = parseMikroOrmWhere({ title: { not: { equals: "A" }, ignoreCase: true } } as any, meta);

        expect(result.$and[0].$not.title).toBeUndefined();
        expect(result.$and[0].$not.$and).toHaveLength(1);
    });

    it("should resolve the column of ignoreCase filters inside relations", () => {
        const meta: any = { properties: { books: { targetMeta: { properties: { title: { fieldNames: ["t"] } } } } } };

        expect(() =>
            parseMikroOrmWhere({ books: { _some: { title: { like: "a", ignoreCase: true } } } } as any, meta),
        ).not.toThrow();
        expect(() =>
            parseMikroOrmWhere({ books: { _some: { nope: { like: "a", ignoreCase: true } } } } as any, meta),
        ).toThrow(VSRepoAdapterError);
    });

    it("should throw FIELD_NOT_FOUND when ignoreCase targets an unknown property", () => {
        const meta: any = { properties: {} };

        try {
            parseMikroOrmWhere({ nope: { contains: "a", ignoreCase: true } } as any, meta);
            expect.unreachable();
        } catch (error) {
            expect(error).toBeInstanceOf(VSRepoAdapterError);
            expect((error as VSRepoAdapterError).code).toBe(AdapterErrorCode.FIELD_NOT_FOUND);
        }
    });
});

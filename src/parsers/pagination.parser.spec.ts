import { parseMikroOrmPagination, UNBOUNDED_LIMIT } from "./pagination.parser.js";

const withoutStandaloneOffset = { supportsStandaloneOffset: false };
const withStandaloneOffset = { supportsStandaloneOffset: true };

describe("parseMikroOrmPagination", () => {
    it("should return an empty object without pagination", () => {
        expect(parseMikroOrmPagination(undefined, withoutStandaloneOffset)).toEqual({});
        expect(parseMikroOrmPagination({}, withoutStandaloneOffset)).toEqual({});
    });

    it("should keep limit and offset", () => {
        expect(parseMikroOrmPagination({ limit: 10, offset: 20 }, withoutStandaloneOffset)).toEqual({
            limit: 10,
            offset: 20,
        });
        expect(parseMikroOrmPagination({ limit: 10, offset: 20 }, withStandaloneOffset)).toEqual({
            limit: 10,
            offset: 20,
        });
    });

    it("should keep only the limit when there is no offset", () => {
        expect(parseMikroOrmPagination({ limit: 10 }, withoutStandaloneOffset)).toEqual({ limit: 10 });
        expect(parseMikroOrmPagination({ limit: 10, offset: 0 }, withoutStandaloneOffset)).toEqual({ limit: 10 });
    });

    it("should keep limit 0", () => {
        expect(parseMikroOrmPagination({ limit: 0 }, withoutStandaloneOffset)).toEqual({ limit: 0 });
    });

    it("should use an unbounded limit when only the offset is given and the database needs a limit", () => {
        expect(parseMikroOrmPagination({ offset: 5 }, withoutStandaloneOffset)).toEqual({
            limit: UNBOUNDED_LIMIT,
            offset: 5,
        });
    });

    it("should keep only the offset when the database supports it", () => {
        expect(parseMikroOrmPagination({ offset: 5 }, withStandaloneOffset)).toEqual({ offset: 5 });
    });

    it("should drop an offset 0 without limit", () => {
        expect(parseMikroOrmPagination({ offset: 0 }, withoutStandaloneOffset)).toEqual({});
        expect(parseMikroOrmPagination({ offset: 0 }, withStandaloneOffset)).toEqual({});
    });
});

import { Ordering } from "vsrepo";
import { parseMikroOrmOrderBy } from "./order-by.parser.js";

interface Book {
    id: number;
    title: string;
    author: { name: string; country: { code: string } };
}

describe("parseMikroOrmOrderBy", () => {
    it("should return undefined without ordering", () => {
        expect(parseMikroOrmOrderBy(undefined)).toBeUndefined();
    });

    it("should lowercase the directions", () => {
        const order: Ordering<Book> = { id: "ASC", title: "DESC" };

        expect(parseMikroOrmOrderBy(order)).toEqual({ id: "asc", title: "desc" });
    });

    it("should convert an Ordering array", () => {
        const order: Ordering<Book> = [{ id: "ASC" }, { title: "desc" }];

        expect(parseMikroOrmOrderBy(order)).toEqual([{ id: "asc" }, { title: "desc" }]);
    });

    it("should convert nested orderings and skip undefined values", () => {
        const order = { author: { name: "DESC", country: { code: "ASC" } }, title: undefined } as Ordering<Book>;

        expect(parseMikroOrmOrderBy(order)).toEqual({ author: { name: "desc", country: { code: "asc" } } });
    });
});

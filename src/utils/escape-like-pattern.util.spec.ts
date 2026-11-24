import { escapeLikePattern } from "./escape-like-pattern.util.js";

describe("escapeLikePattern", () => {
    it("should escape %, _ and the escape character", () => {
        expect(escapeLikePattern("100%_a\\b")).toBe("100\\%\\_a\\\\b");
    });

    it("should keep values without wildcards untouched", () => {
        expect(escapeLikePattern("hello world")).toBe("hello world");
    });
});

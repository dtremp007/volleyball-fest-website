import { expect, it } from "vitest";
import { pickForwardedHeaders } from "./request-headers";

it("forwards only allowlisted headers that are present", () => {
  const headers = new Headers({
    cookie: "session=abc",
    "x-forwarded-for": "203.0.113.7",
    host: "example.com",
    "content-length": "12",
  });

  expect(pickForwardedHeaders(headers)).toEqual({
    cookie: "session=abc",
    "x-forwarded-for": "203.0.113.7",
  });
});

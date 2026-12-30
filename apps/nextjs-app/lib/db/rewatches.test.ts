import { expect, test } from "bun:test";
import { countWatches } from "./rewatches";

test.each([
  ["one play to the end", 1, 1, 1],
  ["finished in a second sitting", 1, 1, 1],
  ["reopened at the credits", 2, 1.02, 1],
  ["twice, skipping the credits", 2, 1.86, 2],
  ["never finished", 0, 1.5, 0],
  ["an import that calls short plays finished", 2, 0.1, 1],
])("%s", (_name, finishedPlays, runtimes, watches) => {
  expect(
    countWatches({
      finishedPlays,
      watchTimeSeconds: runtimes * 6000,
      runtimeSeconds: 6000,
    }),
  ).toBe(watches);
});

test("counts finished plays when the runtime is unknown", () => {
  expect(
    countWatches({
      finishedPlays: 3,
      watchTimeSeconds: 100,
      runtimeSeconds: 0,
    }),
  ).toBe(3);
});

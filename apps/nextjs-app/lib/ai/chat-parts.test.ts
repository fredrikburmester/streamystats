import { describe, expect, test } from "bun:test";
import type { UIMessage } from "ai";
import {
  type ChatStep,
  getStepsTitle,
  getStepTitle,
  groupChatParts,
} from "./chat-parts";

const thought: ChatStep = { type: "reasoning", text: "Look it up" };
const lookup: ChatStep = {
  type: "tool-getUserMostWatchedMovies",
  toolCallId: "a",
  state: "output-available",
  input: {},
  output: {},
};
const failed: ChatStep = {
  type: "tool-searchItems",
  toolCallId: "b",
  state: "output-error",
  input: {},
  errorText: "Timed out",
};

describe("groupChatParts", () => {
  test("joins steps across step markers and keeps text apart", () => {
    const parts: UIMessage["parts"] = [
      { type: "step-start" },
      thought,
      { type: "text", text: "I'll check." },
      lookup,
      { type: "step-start" },
      { type: "text", text: " " },
      failed,
      { type: "text", text: "Here you go." },
    ];
    expect(
      groupChatParts(parts).map((group) =>
        group.kind === "text" ? group.text : group.steps.length,
      ),
    ).toEqual([1, "I'll check.", 2, "Here you go."]);
  });

  test("leaves out empty thoughts", () => {
    expect(groupChatParts([{ type: "reasoning", text: " " }])).toEqual([]);
  });
});

test("step titles read as words", () => {
  expect(getStepTitle(thought)).toBe("Thought");
  expect(getStepTitle(lookup)).toBe("Most watched movies");
  expect(getStepTitle(failed)).toBe("Search items");
});

test("the summary counts steps and failures", () => {
  expect(getStepsTitle({ steps: [thought], isRunning: true })).toBe("Thinking");
  expect(getStepsTitle({ steps: [thought, lookup], isRunning: true })).toBe(
    "Working",
  );
  expect(getStepsTitle({ steps: [lookup], isRunning: false })).toBe(
    "Done in 1 step",
  );
  expect(getStepsTitle({ steps: [lookup, failed], isRunning: false })).toBe(
    "Done in 2 steps, 1 failed",
  );
  const cutOff: ChatStep = {
    type: "tool-searchItems",
    toolCallId: "c",
    state: "input-available",
    input: {},
  };
  expect(getStepsTitle({ steps: [lookup, cutOff], isRunning: false })).toBe(
    "Stopped after 2 steps",
  );
});

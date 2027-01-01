import {
  type DynamicToolUIPart,
  getToolName,
  isReasoningUIPart,
  isTextUIPart,
  isToolUIPart,
  type ReasoningUIPart,
  type ToolUIPart,
  type UIMessage,
} from "ai";

export type ChatStep = ReasoningUIPart | ToolUIPart | DynamicToolUIPart;

export type ChatPartGroup =
  | { kind: "text"; key: string; text: string }
  | { kind: "steps"; key: string; steps: ChatStep[] };

/** Joins the thinking and lookups between two pieces of text into one group. */
export function groupChatParts(parts: UIMessage["parts"]): ChatPartGroup[] {
  const groups: ChatPartGroup[] = [];
  for (const [index, part] of parts.entries()) {
    if (isTextUIPart(part)) {
      if (part.text.trim()) {
        groups.push({ kind: "text", key: `text-${index}`, text: part.text });
      }
      continue;
    }
    const isStep =
      isToolUIPart(part) || (isReasoningUIPart(part) && !!part.text.trim());
    if (!isStep) continue;

    const last = groups.at(-1);
    if (last?.kind === "steps") {
      last.steps.push(part);
    } else {
      groups.push({ kind: "steps", key: `steps-${index}`, steps: [part] });
    }
  }
  return groups;
}

/** `getUserMostWatchedMovies` reads as "Most watched movies". */
export function getStepTitle(step: ChatStep): string {
  if (isReasoningUIPart(step)) return "Thought";
  const words = getToolName(step)
    .replace(/^get(User)?(?=[A-Z])/, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function getStepsTitle({
  steps,
  isRunning,
}: {
  steps: ChatStep[];
  isRunning: boolean;
}): string {
  const last = steps.at(-1);
  if (isRunning) {
    return !last || isReasoningUIPart(last) ? "Thinking" : "Working";
  }
  const failed = steps.filter(isFailedStep).length;
  const count = `${steps.length} ${steps.length === 1 ? "step" : "steps"}`;
  if (steps.some(isUnfinishedStep)) return `Stopped after ${count}`;
  return `Done in ${count}${failed > 0 ? `, ${failed} failed` : ""}`;
}

/** Once nothing is running, a lookup without a result was cut off. */
export function isUnfinishedStep(step: ChatStep): boolean {
  return (
    !isReasoningUIPart(step) &&
    (step.state === "input-streaming" || step.state === "input-available")
  );
}

export function isFailedStep(step: ChatStep): boolean {
  return !isReasoningUIPart(step) && step.state === "output-error";
}

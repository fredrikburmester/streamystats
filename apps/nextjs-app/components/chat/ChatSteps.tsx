"use client";

import { isReasoningUIPart } from "ai";
import {
  CircleAlert,
  CircleCheck,
  CircleStop,
  Lightbulb,
  LoaderCircle,
  Search,
} from "lucide-react";
import { useState } from "react";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace";
import {
  type ChatStep,
  getStepsTitle,
  getStepTitle,
  isFailedStep,
  isUnfinishedStep,
} from "@/lib/ai/chat-parts";

export function ChatThinking() {
  return (
    <TraceLine status="running">
      <TraceIcon>
        <LoaderCircle className="animate-spin" />
      </TraceIcon>
      <TraceTitle>Thinking</TraceTitle>
    </TraceLine>
  );
}

export function ChatStopped() {
  return (
    <TraceLine>
      <TraceIcon>
        <CircleStop />
      </TraceIcon>
      <TraceTitle>Stopped</TraceTitle>
    </TraceLine>
  );
}

function StepRow({ step, isRunning }: { step: ChatStep; isRunning: boolean }) {
  const title = getStepTitle(step);

  if (isReasoningUIPart(step)) {
    return (
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine>
            <TraceIcon>
              <Lightbulb />
            </TraceIcon>
            <TraceTitle>{title}</TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="whitespace-pre-wrap">
          {step.text.trim()}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    );
  }

  if (step.state === "output-error") {
    return (
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine status="error">
            <TraceIcon>
              <CircleAlert />
            </TraceIcon>
            <TraceTitle>{title}</TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>{step.errorText}</TraceCollapsibleContent>
      </TraceCollapsible>
    );
  }

  const isPending = isRunning && isUnfinishedStep(step);
  return (
    <TraceLine status={isPending ? "running" : undefined}>
      <TraceIcon>
        {isPending ? <LoaderCircle className="animate-spin" /> : <Search />}
      </TraceIcon>
      <TraceTitle>{title}</TraceTitle>
    </TraceLine>
  );
}

export function ChatSteps({
  steps,
  isRunning,
  isStopped,
}: {
  steps: ChatStep[];
  isRunning: boolean;
  isStopped: boolean;
}) {
  const [userOpen, setUserOpen] = useState<boolean>();
  const hasLookup = steps.some((step) => !isReasoningUIPart(step));
  const open = userOpen ?? (isRunning && hasLookup);
  const hasFailed = steps.some(isFailedStep);
  // A dropped connection leaves a lookup unfinished without anyone pressing Stop.
  const wasCutOff = !isRunning && (isStopped || steps.some(isUnfinishedStep));

  // A thought on its own needs no list around it.
  if (!isRunning && !wasCutOff && steps.length === 1 && !hasLookup) {
    return <StepRow step={steps[0]} isRunning={false} />;
  }

  return (
    <TraceCollapsible open={open} onOpenChange={setUserOpen}>
      <TraceCollapsibleTrigger>
        <TraceLine
          status={isRunning ? "running" : hasFailed ? "error" : undefined}
        >
          <TraceIcon>
            {isRunning ? (
              <LoaderCircle className="animate-spin" />
            ) : wasCutOff ? (
              <CircleStop />
            ) : hasFailed ? (
              <CircleAlert />
            ) : (
              <CircleCheck />
            )}
          </TraceIcon>
          <TraceTitle>
            {getStepsTitle({ steps, isRunning, wasCutOff })}
          </TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <Trace>
          {steps.map((step, index) => (
            <StepRow key={index} step={step} isRunning={isRunning} />
          ))}
        </Trace>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

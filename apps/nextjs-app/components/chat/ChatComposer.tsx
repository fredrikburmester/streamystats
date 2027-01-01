"use client";

import { ArrowUp, Square } from "lucide-react";
import { type FormEvent, type KeyboardEvent, type Ref, useState } from "react";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/components/ui/input-group";

interface ChatComposerProps {
  inputRef: Ref<HTMLTextAreaElement>;
  isLoading: boolean;
  onSend: (text: string) => void;
  onStop: () => void;
}

export function ChatComposer({
  inputRef,
  isLoading,
  onSend,
  onStop,
}: ChatComposerProps) {
  const [text, setText] = useState("");

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (isLoading || !text.trim()) return;
    onSend(text);
    setText("");
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter also confirms a word in Japanese, Chinese and Korean keyboards.
    if (
      event.key !== "Enter" ||
      event.shiftKey ||
      event.nativeEvent.isComposing
    ) {
      return;
    }
    event.preventDefault();
    event.currentTarget.form?.requestSubmit();
  };

  return (
    <form onSubmit={handleSubmit}>
      <InputGroup className="rounded-3xl border-transparent bg-muted/60 shadow-none has-[[data-slot=input-group-control]:focus-visible]:ring-ring/30 dark:bg-muted/60">
        <InputGroupTextarea
          ref={inputRef}
          aria-label="Message"
          placeholder="Ask about your watch history..."
          className="max-h-48 min-h-0 px-4 pb-1 pt-3.5 [field-sizing:content] focus-visible:ring-offset-0"
          rows={1}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={handleKeyDown}
        />
        <InputGroupAddon align="block-end" className="justify-end px-2 pb-2">
          {isLoading ? (
            <InputGroupButton
              variant="default"
              size="icon-sm"
              className="rounded-full"
              aria-label="Stop"
              onClick={onStop}
            >
              <Square className="fill-current" />
            </InputGroupButton>
          ) : (
            <InputGroupButton
              type="submit"
              variant="default"
              size="icon-sm"
              className="rounded-full"
              aria-label="Send"
              disabled={!text.trim()}
            >
              <ArrowUp />
            </InputGroupButton>
          )}
        </InputGroupAddon>
      </InputGroup>
    </form>
  );
}

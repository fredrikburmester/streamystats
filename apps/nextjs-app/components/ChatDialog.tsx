"use client";

import { useChat } from "@ai-sdk/react";
import {
  DefaultChatTransport,
  isTextUIPart,
  lastAssistantMessageIsCompleteWithToolCalls,
  type UIMessage,
} from "ai";
import { AlertCircle, ExternalLink, Film, Sparkles, Tv } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useParams } from "next/navigation";
import { type ReactNode, useCallback, useMemo, useRef, useState } from "react";
import { Streamdown } from "streamdown";
import { ChatComposer } from "@/components/chat/ChatComposer";
import {
  ChatSteps,
  ChatStopped,
  ChatThinking,
} from "@/components/chat/ChatSteps";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { Message, MessageContent } from "@/components/ui/message";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller";
import { useIsMobile } from "@/hooks/use-mobile";
import { chatRehypePlugins } from "@/lib/ai/chat-markdown";
import { groupChatParts } from "@/lib/ai/chat-parts";

interface ChatDialogProps {
  chatConfigured: boolean;
  server?: { url: string; internalUrl?: string | null };
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

interface ChatItemData {
  id: string;
  name: string;
  type?: string;
  year?: number;
  rating?: number;
  primaryImageTag?: string;
  seriesId?: string;
  seriesPrimaryImageTag?: string;
}

interface ItemCardProps {
  item: ChatItemData;
  serverId: string;
  server: { url: string; internalUrl?: string | null };
}

function ItemCard({ item, serverId, server }: ItemCardProps) {
  const [imageError, setImageError] = useState(false);

  const imageUrl = useMemo(() => {
    const baseUrl = server.url;
    if (item.primaryImageTag) {
      return `${baseUrl}/Items/${item.id}/Images/Primary?fillHeight=120&fillWidth=80&quality=96&tag=${item.primaryImageTag}`;
    }
    if (item.seriesId && item.seriesPrimaryImageTag) {
      return `${baseUrl}/Items/${item.seriesId}/Images/Primary?fillHeight=120&fillWidth=80&quality=96&tag=${item.seriesPrimaryImageTag}`;
    }
    // Fallback: try to load image without tag (Jellyfin will return it if it exists)
    return `${baseUrl}/Items/${item.id}/Images/Primary?fillHeight=120&fillWidth=80&quality=96`;
  }, [item, server]);

  const isMovie = item.type === "Movie";
  const Icon = isMovie ? Film : Tv;

  return (
    <Link
      href={`/servers/${serverId}/library/${item.id}`}
      className="group inline-flex w-full max-w-xs items-center gap-3 rounded-2xl bg-muted/50 p-2 pr-3 align-top transition-colors hover:bg-muted"
    >
      <div className="flex-shrink-0 w-10 h-14 rounded-lg overflow-hidden bg-muted relative">
        {imageUrl && !imageError ? (
          <Image
            src={imageUrl}
            alt={item.name}
            fill
            className="object-cover"
            onError={() => setImageError(true)}
            unoptimized
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center">
            <Icon className="h-4 w-4 text-muted-foreground" />
          </div>
        )}
      </div>
      <div className="flex-1 min-w-0">
        <div className="text-sm font-medium truncate group-hover:text-primary transition-colors">
          {item.name}
        </div>
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          {item.type && (
            <span className="flex items-center gap-1">
              <Icon className="h-3 w-3" />
              {item.type}
            </span>
          )}
          {item.year && (
            <>
              {item.type && <span>•</span>}
              <span>{item.year}</span>
            </>
          )}
          {item.rating && (
            <>
              <span>•</span>
              <span className="text-yellow-500">★</span>
              <span>{item.rating.toFixed(1)}</span>
            </>
          )}
        </div>
      </div>
      <ExternalLink className="h-3 w-3 text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity flex-shrink-0" />
    </Link>
  );
}

const SUGGESTIONS = [
  "What's my most watched movie?",
  "Recommend something new",
  "Recently added movies",
  "Top rated series",
];

function UserMessage({ message }: { message: UIMessage }) {
  const text = message.parts
    .filter(isTextUIPart)
    .map((part) => part.text)
    .join("\n");

  return (
    <Message align="end">
      <MessageContent>
        <Bubble align="end">
          <BubbleContent>{text}</BubbleContent>
        </Bubble>
      </MessageContent>
    </Message>
  );
}

function AssistantMessage({
  message,
  isStreaming,
  isStopped,
  renderText,
}: {
  message: UIMessage;
  isStreaming: boolean;
  isStopped: boolean;
  renderText: (text: string) => ReactNode;
}) {
  const groups = groupChatParts(message.parts);

  return (
    <Message>
      <MessageContent>
        {groups.map((group, index) =>
          group.kind === "text" ? (
            <div key={group.key}>{renderText(group.text)}</div>
          ) : (
            <ChatSteps
              key={group.key}
              steps={group.steps}
              isRunning={isStreaming && index === groups.length - 1}
              isStopped={isStopped && index === groups.length - 1}
            />
          ),
        )}
        {isStreaming && groups.length === 0 && <ChatThinking />}
        {isStopped && groups.at(-1)?.kind !== "steps" && <ChatStopped />}
      </MessageContent>
    </Message>
  );
}

export function ChatDialog({
  chatConfigured,
  server,
  open: controlledOpen,
  onOpenChange: setControlledOpen,
}: ChatDialogProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : uncontrolledOpen;
  const setOpen = isControlled ? setControlledOpen : setUncontrolledOpen;
  const isMobile = useIsMobile();
  const params = useParams();
  const serverId = params.id as string;
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [stoppedIds, setStoppedIds] = useState<string[]>([]);

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: "/api/chat",
        body: { serverId },
      }),
    [serverId],
  );

  const { messages, sendMessage, regenerate, stop, status, error } = useChat({
    transport,
    sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithToolCalls,
    onFinish: ({ message, isAbort }) => {
      if (isAbort) setStoppedIds((ids) => [...ids, message.id]);
    },
  });

  const isLoading = status === "streaming" || status === "submitted";

  const itemsCache = useMemo(() => {
    const cache = new Map<string, ChatItemData>();

    const extractItems = (data: unknown) => {
      if (!data || typeof data !== "object") return;
      const obj = data as Record<string, unknown>;
      const itemArrays = [
        obj.movies,
        obj.series,
        obj.items,
        obj.recommendations,
        obj.similar,
      ];
      for (const arr of itemArrays) {
        if (Array.isArray(arr)) {
          for (const item of arr) {
            const itemData = (item as Record<string, unknown>)?.item || item;
            if (itemData?.id && !cache.has(itemData.id as string)) {
              cache.set(itemData.id as string, {
                id: itemData.id as string,
                name: itemData.name as string,
                type: itemData.type as string | undefined,
                year: (itemData.year || itemData.productionYear) as
                  | number
                  | undefined,
                rating: (itemData.rating || itemData.communityRating) as
                  | number
                  | undefined,
                primaryImageTag: itemData.primaryImageTag as string | undefined,
                seriesId: itemData.seriesId as string | undefined,
                seriesPrimaryImageTag: itemData.seriesPrimaryImageTag as
                  | string
                  | undefined,
              });
            }
          }
        }
      }
      if (
        obj.sourceItem &&
        typeof obj.sourceItem === "object" &&
        (obj.sourceItem as Record<string, unknown>).id &&
        !cache.has((obj.sourceItem as Record<string, unknown>).id as string)
      ) {
        const src = obj.sourceItem as Record<string, unknown>;
        cache.set(src.id as string, {
          id: src.id as string,
          name: src.name as string,
          type: src.type as string | undefined,
          year: (src.year || src.productionYear) as number | undefined,
          rating: (src.rating || src.communityRating) as number | undefined,
          primaryImageTag: src.primaryImageTag as string | undefined,
          seriesId: src.seriesId as string | undefined,
          seriesPrimaryImageTag: src.seriesPrimaryImageTag as
            | string
            | undefined,
        });
      }
    };

    for (const message of messages) {
      for (const part of message.parts) {
        if (part.type.startsWith("tool-") || part.type === "dynamic-tool") {
          const toolPart = part as {
            state: string;
            output?: unknown;
          };
          if (toolPart.state === "output-available" && toolPart.output) {
            extractItems(toolPart.output);
          }
        }
      }
    }

    return cache;
  }, [messages]);

  const handleSend = useCallback(
    (text: string) => {
      if (!text.trim() || isLoading) return;
      void sendMessage({ text });
    },
    [isLoading, sendMessage],
  );

  const handleStop = useCallback(() => {
    void stop();
    // The Stop button goes away with the focus on it. On a phone this would open
    // the keyboard.
    if (!isMobile) inputRef.current?.focus();
  }, [stop, isMobile]);

  const markdownComponents = useMemo(
    () => ({
      a: ({
        href,
        children,
        "data-card": isCard,
      }: {
        href?: string;
        children?: ReactNode;
        "data-card"?: string;
      }) => {
        if (href?.startsWith("item://")) {
          const itemId = href.replace("item://", "");
          const cachedItem = itemsCache.get(itemId);
          const itemName = typeof children === "string" ? children : "Unknown";

          if (server && isCard) {
            return (
              <span className="block my-2">
                <ItemCard
                  item={cachedItem || { id: itemId, name: itemName }}
                  serverId={serverId}
                  server={server}
                />
              </span>
            );
          }

          return (
            <Link
              href={`/servers/${serverId}/library/${itemId}`}
              className="font-semibold underline decoration-muted-foreground/50 underline-offset-4 hover:decoration-current"
            >
              {children || "View Item"}
            </Link>
          );
        }

        return (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary hover:underline"
          >
            {children}
          </a>
        );
      },
    }),
    [itemsCache, server, serverId],
  );

  const renderMessageText = useCallback(
    (text: string): ReactNode => (
      <Streamdown
        components={markdownComponents}
        rehypePlugins={chatRehypePlugins}
        className="w-full leading-relaxed [&>*:first-child]:mt-0 [&>*:last-child]:mb-0 [&_ol]:list-outside [&_ol]:pl-6 [&_ul]:list-outside [&_ul]:pl-5"
      >
        {text}
      </Streamdown>
    ),
    [markdownComponents],
  );

  const handleOpen = useCallback(() => {
    setOpen?.(true);
  }, []);

  const chatContent = (
    <>
      {!chatConfigured ? (
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="text-center space-y-3">
            <AlertCircle className="h-12 w-12 mx-auto text-muted-foreground" />
            <h3 className="font-semibold">AI Chat Not Configured</h3>
            <p className="text-sm text-muted-foreground max-w-sm">
              To use the AI assistant, configure a chat provider in Settings
              &gt; AI Chat.
            </p>
          </div>
        </div>
      ) : (
        <>
          {messages.length === 0 ? (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-5 overflow-y-auto p-6 text-center">
              <div className="space-y-1.5">
                <h3 className="text-lg font-semibold tracking-tight">
                  Ask me about your media library
                </h3>
                <p className="text-sm text-muted-foreground">
                  Try asking things like:
                </p>
              </div>
              <div className="flex max-w-lg flex-wrap justify-center gap-2">
                {SUGGESTIONS.map((suggestion) => (
                  <Button
                    key={suggestion}
                    variant="secondary"
                    size="sm"
                    className="rounded-full px-4 font-normal"
                    onClick={() => handleSend(suggestion)}
                  >
                    {suggestion}
                  </Button>
                ))}
              </div>
            </div>
          ) : (
            <MessageScrollerProvider autoScroll>
              <MessageScroller className="flex-1">
                <MessageScrollerViewport>
                  <MessageScrollerContent className="mx-auto w-full max-w-3xl px-4 pb-8 pt-4">
                    {messages.map((message, messageIndex) => (
                      <MessageScrollerItem
                        key={message.id}
                        messageId={message.id}
                        scrollAnchor={message.role === "user"}
                      >
                        {message.role === "user" ? (
                          <UserMessage message={message} />
                        ) : (
                          <AssistantMessage
                            message={message}
                            isStreaming={
                              isLoading && messageIndex === messages.length - 1
                            }
                            isStopped={stoppedIds.includes(message.id)}
                            renderText={renderMessageText}
                          />
                        )}
                      </MessageScrollerItem>
                    ))}
                    {!error && messages.at(-1)?.role === "user" && (
                      <MessageScrollerItem messageId="thinking">
                        {isLoading ? <ChatThinking /> : <ChatStopped />}
                      </MessageScrollerItem>
                    )}
                  </MessageScrollerContent>
                </MessageScrollerViewport>
                <MessageScrollerButton />
              </MessageScroller>
            </MessageScrollerProvider>
          )}

          <div className="mx-auto w-full max-w-3xl shrink-0 space-y-3 px-4 pb-4">
            {error && (
              <div
                role="alert"
                className="flex items-start gap-3 rounded-2xl bg-destructive/20 py-2 pl-4 pr-2 text-sm text-red-300"
              >
                <p className="max-h-32 min-w-0 flex-1 overflow-y-auto py-1.5 [overflow-wrap:anywhere]">
                  {error.message}
                </p>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 shrink-0 rounded-full"
                  onClick={() => void regenerate()}
                >
                  Try again
                </Button>
              </div>
            )}
            <ChatComposer
              inputRef={inputRef}
              isLoading={isLoading}
              onSend={handleSend}
              onStop={handleStop}
            />
          </div>
        </>
      )}
    </>
  );

  return (
    <>
      {!isControlled && (
        <Button
          variant="outline"
          size="icon"
          className="h-9 w-9"
          onClick={handleOpen}
        >
          <Sparkles className="h-4 w-4" />
        </Button>
      )}

      {isMobile ? (
        <Drawer open={open} onOpenChange={setOpen}>
          <DrawerContent
            data-slot="chat-window"
            className="h-[80vh] max-h-[900px] flex flex-col p-0 gap-0 overflow-hidden"
          >
            <DrawerHeader className="shrink-0 px-4 py-3">
              <DrawerTitle className="flex items-center gap-2 text-base">
                <Sparkles className="h-4 w-4" />
                AI Assistant
              </DrawerTitle>
            </DrawerHeader>
            <div className="flex-1 min-h-0 flex flex-col">{chatContent}</div>
          </DrawerContent>
        </Drawer>
      ) : (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent
            data-slot="chat-window"
            className="flex h-[80vh] max-h-[900px] max-w-2xl flex-col gap-0 overflow-hidden p-0 sm:rounded-3xl lg:max-w-4xl"
            onOpenAutoFocus={(event) => {
              if (!inputRef.current) return;
              event.preventDefault();
              inputRef.current.focus();
            }}
          >
            <DialogHeader className="shrink-0 px-4 py-3.5">
              <DialogTitle className="flex items-center gap-2 text-base">
                <Sparkles className="h-4 w-4" />
                AI Assistant
              </DialogTitle>
            </DialogHeader>
            {chatContent}
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

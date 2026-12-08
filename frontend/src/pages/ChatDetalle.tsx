import { Fragment, useEffect, useRef, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { ArrowLeft, Phone, MoreVertical, Send, Bot, Smile, Paperclip, User, Copy, UserCheck } from "lucide-react";
import { Avatar } from "@/components/Avatar";
import { ChannelIcon } from "@/components/ChannelIcon";
import type { Channel } from "@/data/mockData";
import { cn } from "@/lib/utils";
import { useAuth } from "@/context/AuthContext";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useConversationMessagesQuery, useConversationsQuery } from "@/hooks/useConversationsQuery";
import { crmApi } from "@/services/crm";
import { toast } from "sonner";
import { normalizeApiError } from "@/lib/formErrors";
import { buildTelHref, resolveClientDisplayPhone } from "@/lib/phone";
import { parseAttachmentText } from "@/lib/chatAttachment";
import { formatConversationPreview } from "@/lib/crmEventLabels";
import { formatChatDayLabel, formatMessageTime, getZonedDayKey } from "@/lib/datetime";
import { useBotTimezone } from "@/hooks/useBotTimezone";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { AssignSellerSheet, type AssignSellerTarget } from "@/components/AssignSellerSheet";
import { MessageDeliveryTicks } from "@/components/MessageDeliveryTicks";
import {
  CANCEL_AWAITING_TOAST,
  awaitingClientBanner,
  isComposerLocked,
  outboundSendToast,
} from "@/lib/awaitingClientReply";

const QUICK_EMOJIS = ["😀", "👍", "🙏", "✅", "🚗", "💰", "📍", "⏰"];

type ChatClient = {
  id: string;
  name: string;
  phone?: string;
  displayPhone?: string | null;
  avatarColor?: string;
  interestedIn?: string;
  assignedSellerUserId?: string | null;
  assignedSeller?: { id: string; name: string } | null;
};

type ConversationWithClient = {
  id: string;
  channel: string;
  isHumanControlled?: boolean;
  awaitingClientReply?: boolean;
  pendingOutboundText?: string | null;
  pendingOutboundError?: string | null;
  client?: ChatClient;
};

type ChatMessageRow = {
  id: string;
  from: string;
  text: string;
  time: string;
  createdAt?: string;
  deliveryStatus?: string | null;
  deliveryErrorCode?: number | null;
};

function ChatImageAttachment({ imageUrl, caption }: { imageUrl: string; caption: string }) {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <p className="leading-relaxed whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
        {caption ? (
          <>
            {caption}
            {"\n"}
          </>
        ) : null}
        <a href={imageUrl} target="_blank" rel="noreferrer" className="underline break-all">
          {imageUrl}
        </a>
      </p>
    );
  }

  return (
    <div className="space-y-2">
      {caption ? <p className="leading-relaxed whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{caption}</p> : null}
      <a href={imageUrl} target="_blank" rel="noreferrer" className="block">
        <img
          src={imageUrl}
          alt="Imagen adjunta"
          loading="lazy"
          className="max-h-64 w-auto rounded-lg border border-border/50"
          onError={() => setFailed(true)}
        />
      </a>
    </div>
  );
}

function normalizeConversationChannel(value: string): Channel {
  if (value === "whatsapp" || value === "instagram" || value === "facebook") return value;
  return "facebook";
}

export default function ChatDetalle() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { token, isAdmin } = useAuth();
  const queryClient = useQueryClient();
  const timeZone = useBotTimezone();
  const [assignTarget, setAssignTarget] = useState<AssignSellerTarget | null>(null);
  const { data: conversations } = useConversationsQuery();
  const conv = (conversations as ConversationWithClient[] | undefined)?.find((c) => c.id === id);
  const { data: messages } = useConversationMessagesQuery(id);
  const client = conv?.client;
  const composerLocked = isComposerLocked(conv);
  const awaitingBanner = awaitingClientBanner(conv);
  const pendingError = String(conv?.pendingOutboundError || "").trim();
  const seenAwaitingError = useRef<{ id?: string; error: string }>({ error: "" });
  const [draft, setDraft] = useState("");
  const [emojiOpen, setEmojiOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const hasAutoScrolledRef = useRef(false);
  const isNearBottomRef = useRef(true);
  const refreshConversationData = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["messages", id] }),
      queryClient.invalidateQueries({ queryKey: ["conversations"] }),
    ]);
  };

  const clientDisplayPhone = resolveClientDisplayPhone(client);
  const telHref = buildTelHref(clientDisplayPhone);

  const handleCall = () => {
    if (!telHref) {
      toast.error("No hay un número de teléfono válido para llamar.");
      return;
    }
    window.location.href = telHref;
  };

  const handleCopyPhone = async () => {
    if (!clientDisplayPhone) {
      toast.error("No hay teléfono para copiar.");
      return;
    }
    try {
      await navigator.clipboard.writeText(clientDisplayPhone);
      toast.success("Teléfono copiado al portapapeles.");
    } catch {
      toast.message(clientDisplayPhone);
    }
  };

  const handleAttachClick = () => {
    if (composerLocked) return;
    fileInputRef.current?.click();
  };

  const sendMessageMutation = useMutation({
    mutationFn: (text: string) => crmApi.sendConversationMessage(token!, id!, { text }),
    onSuccess: async (result) => {
      setDraft("");
      await refreshConversationData();
      toast.success(outboundSendToast(result));
    },
    onError: (error: unknown) => toast.error(normalizeApiError(error, "No se pudo enviar el mensaje.").formError),
  });

  const cancelAwaitingMutation = useMutation({
    mutationFn: () => crmApi.cancelAwaitingClientReply(token!, id!),
    onSuccess: async () => {
      await refreshConversationData();
      toast.success(CANCEL_AWAITING_TOAST);
    },
    onError: (error: unknown) => toast.error(normalizeApiError(error, "No se pudo cancelar la espera.").formError),
  });

  const sendAttachmentMutation = useMutation({
    mutationFn: (file: File) => crmApi.sendConversationAttachment(token!, id!, file),
    onSuccess: async () => {
      await refreshConversationData();
      toast.success("Adjunto enviado.");
    },
    onError: (error: unknown) => toast.error(normalizeApiError(error, "No se pudo enviar el adjunto.").formError),
  });

  const controlMutation = useMutation({
    mutationFn: (isHumanControlled: boolean) => crmApi.setConversationControl(token!, id!, { isHumanControlled }),
    onSuccess: async (_data, isHumanControlled) => {
      await refreshConversationData();
      toast.success(isHumanControlled ? "Tomaste el control de la conversación." : "Devolviste el control al bot.");
    },
    onError: (error: unknown) =>
      toast.error(normalizeApiError(error, "No se pudo actualizar el control de la conversación.").formError),
  });

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      toast.error("Solo se permiten imágenes para envío por canal.");
      return;
    }
    const maxBytes = 8 * 1024 * 1024;
    if (file.size > maxBytes) {
      toast.error("La imagen es muy grande. Máximo 8 MB.");
      return;
    }
    sendAttachmentMutation.mutate(file);
  };

  const handleSend = async () => {
    if (composerLocked) return;
    const text = draft.trim();
    if (!text) {
      toast.error("Escribe un mensaje antes de enviar.");
      return;
    }
    sendMessageMutation.mutate(text);
  };

  const handleTakeControl = () => {
    if (!conv) return;
    controlMutation.mutate(!conv.isHumanControlled);
  };

  useEffect(() => {
    hasAutoScrolledRef.current = false;
    isNearBottomRef.current = true;
  }, [id]);

  useEffect(() => {
    const previous = seenAwaitingError.current;
    const sameChat = previous.id === id;
    seenAwaitingError.current = { id, error: pendingError };
    if (!sameChat || !pendingError || previous.error) return;
    toast.error(pendingError);
  }, [id, pendingError]);

  const handleMessagesScroll = () => {
    const container = messagesContainerRef.current;
    if (!container) return;
    const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    isNearBottomRef.current = distanceFromBottom < 80;
  };

  useEffect(() => {
    const messageList = (messages || []) as ChatMessageRow[];
    if (!messageList.length) return;

    const container = messagesContainerRef.current;
    if (!container) return;

    if (!hasAutoScrolledRef.current) {
      container.scrollTo({ top: container.scrollHeight, behavior: "auto" });
      hasAutoScrolledRef.current = true;
      return;
    }

    if (isNearBottomRef.current) {
      container.scrollTo({ top: container.scrollHeight, behavior: "smooth" });
    }
  }, [messages]);

  if (!conv || !client) {
    return (
      <div className="p-6 text-center text-sm text-muted-foreground">
        Chat no encontrado.
        <button type="button" onClick={() => navigate(-1)} className="block mx-auto mt-3 text-primary font-semibold">
          Volver
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full min-w-0 overflow-hidden">
      <input ref={fileInputRef} type="file" className="hidden" accept="image/*,.pdf,.doc,.docx" onChange={handleFileChange} />

      <header className="bg-background/95 backdrop-blur border-b border-border text-foreground px-1.5 py-1.5 flex items-center gap-1 z-10">
        <button
          type="button"
          onClick={() => navigate(-1)}
          className="min-h-11 min-w-11 shrink-0 grid place-items-center rounded-full hover:bg-muted touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label="Volver"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <button
          type="button"
          onClick={() => navigate(`/cliente/${client.id}`)}
          className="relative shrink-0 rounded-full hover:bg-muted touch-manipulation"
          aria-label="Ver ficha del cliente"
        >
          <Avatar name={client.name} color={client.avatarColor} size="sm" />
          <ChannelIcon channel={normalizeConversationChannel(conv.channel)} size={9} className="absolute -bottom-0.5 -right-0.5 ring-2 ring-background" />
        </button>
        <div className="flex flex-1 min-w-0 items-stretch gap-2">
          <span aria-hidden className="w-[3px] self-stretch rounded-full bg-primary shrink-0 my-1" />
          <div className="min-w-0">
            <p className="font-semibold text-sm truncate">{client.name}</p>
            {client.interestedIn?.trim() ? (
              <p className="text-[11px] text-muted-foreground truncate">Interesado en {client.interestedIn.trim()}</p>
            ) : null}
          </div>
        </div>
        <button
          type="button"
          onClick={handleCall}
          className="min-h-11 min-w-11 shrink-0 grid place-items-center rounded-full hover:bg-muted touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label="Llamar al cliente"
        >
          <Phone className="w-4 h-4" />
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="min-h-11 min-w-11 shrink-0 grid place-items-center rounded-full hover:bg-muted touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-label="Más opciones"
            >
              <MoreVertical className="w-4 h-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuItem
              className="gap-2"
              onSelect={() => {
                navigate(`/cliente/${client.id}`);
              }}
            >
              <User className="w-4 h-4" />
              Ver ficha del cliente
            </DropdownMenuItem>
            <DropdownMenuItem className="gap-2" onSelect={handleCopyPhone}>
              <Copy className="w-4 h-4" />
              Copiar teléfono
            </DropdownMenuItem>
            {isAdmin ? (
              <DropdownMenuItem
                className="gap-2"
                onSelect={() =>
                  setAssignTarget({
                    clientId: client.id,
                    clientName: client.name,
                    currentSellerId: client.assignedSellerUserId ?? null,
                  })
                }
              >
                <UserCheck className="w-4 h-4" />
                Asignar vendedor
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
        <AssignSellerSheet target={assignTarget} onOpenChange={(open) => !open && setAssignTarget(null)} />
      </header>

      {/* Bot-active banner */}
      <div className="bg-info/10 border-b border-info/20 px-4 py-2 flex items-center gap-2">
        <Bot className="w-4 h-4 text-info shrink-0" />
        <p className="text-xs text-foreground flex-1">
          {conv.isHumanControlled ? "Control humano activo para esta conversación" : "El bot está respondiendo automáticamente"}
        </p>
        <button
          type="button"
          onClick={handleTakeControl}
          disabled={controlMutation.isPending}
          className="text-[11px] font-bold text-info uppercase touch-manipulation py-2 px-1"
        >
          {controlMutation.isPending ? "Actualizando..." : conv.isHumanControlled ? "Devolver al bot" : "Tomar control"}
        </button>
      </div>

      {/* Messages */}
      <div ref={messagesContainerRef} onScroll={handleMessagesScroll} className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden bg-chat-pattern px-3 py-4 space-y-2">
        {((messages || []) as ChatMessageRow[]).map((m, index, list) => {
          const isSystem = m.from === "system";
          const isBot = m.from === "bot" || m.from === "assistant";
          const mine = m.from !== "client" && !isSystem;
          const attachment = parseAttachmentText(m.text);
          const dayKey = getZonedDayKey(m.createdAt, timeZone);
          const prevDayKey = index > 0 ? getZonedDayKey(list[index - 1]?.createdAt, timeZone) : null;
          const showDaySeparator = Boolean(dayKey && dayKey !== prevDayKey);
          return (
            <Fragment key={m.id}>
              {showDaySeparator ? (
                <div className="flex justify-center py-1">
                  <span className="px-3 py-1 rounded-lg bg-card/95 text-[11px] font-medium text-muted-foreground shadow-soft border border-border/50">
                    {formatChatDayLabel(m.createdAt, timeZone)}
                  </span>
                </div>
              ) : null}
              <div className={cn("flex min-w-0", isSystem ? "justify-center" : mine ? "justify-end" : "justify-start")}>
                <div
                  className={cn(
                    "max-w-[78%] min-w-0 px-3 py-2 rounded-2xl shadow-soft text-sm overflow-hidden",
                    isSystem
                      ? "bg-muted/80 text-muted-foreground rounded-md text-center"
                      : mine
                        ? isBot
                          ? "bg-chat-bot text-foreground rounded-br-md"
                          : "bg-chat-out text-foreground rounded-br-md"
                        : "bg-chat-in text-foreground rounded-bl-md",
                  )}
                >
                  {isBot && (
                    <p className="text-[10px] font-bold text-info mb-1 flex items-center gap-1 uppercase tracking-wide">
                      <Bot className="w-3 h-3" /> AutoBot
                    </p>
                  )}
                  {!isBot && !isSystem && mine && (
                    <p className="text-[10px] font-bold text-primary-dark mb-1 uppercase tracking-wide">Tú (vendedor)</p>
                  )}
                  {isSystem && (
                    <p className="text-[10px] font-bold text-muted-foreground mb-1 uppercase tracking-wide">Sistema</p>
                  )}
                  {attachment ? (
                    <ChatImageAttachment imageUrl={attachment.imageUrl} caption={attachment.caption} />
                  ) : (
                    <p className="leading-relaxed whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                      {formatConversationPreview(m.text)}
                    </p>
                  )}
                  <p className="text-[10px] text-muted-foreground text-right mt-1 flex items-center justify-end gap-1">
                    <span>{formatMessageTime(m.createdAt, timeZone, m.time)}</span>
                    {mine && !isSystem ? (
                      <MessageDeliveryTicks status={m.deliveryStatus} errorCode={m.deliveryErrorCode} />
                    ) : null}
                  </p>
                </div>
              </div>
            </Fragment>
          );
        })}
      </div>

      {awaitingBanner ? (
        <div className="border-t border-border bg-muted/70 px-4 py-3 space-y-2">
          <p className="text-xs text-foreground">{awaitingBanner.title}</p>
          {awaitingBanner.pendingText ? (
            <p className="text-xs text-muted-foreground whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
              {awaitingBanner.pendingText}
            </p>
          ) : null}
          <button
            type="button"
            onClick={() => cancelAwaitingMutation.mutate()}
            disabled={cancelAwaitingMutation.isPending}
            className="text-[11px] font-bold text-primary uppercase touch-manipulation py-1"
          >
            {cancelAwaitingMutation.isPending ? "Cancelando..." : "Cancelar espera"}
          </button>
        </div>
      ) : null}

      {/* Input */}
      <div className="border-t border-border bg-card px-2 py-2 flex items-center gap-2">
        <Popover open={emojiOpen} onOpenChange={setEmojiOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              disabled={composerLocked}
              className="min-h-[44px] min-w-[44px] shrink-0 grid place-items-center rounded-full text-muted-foreground hover:bg-muted touch-manipulation disabled:opacity-40"
              aria-label="Emojis"
            >
              <Smile className="w-5 h-5" />
            </button>
          </PopoverTrigger>
          <PopoverContent side="top" align="start" className="w-auto p-2">
            <p className="text-[10px] text-muted-foreground mb-2 px-1">Toca para insertar</p>
            <div className="flex flex-wrap gap-1 max-w-[220px]">
              {QUICK_EMOJIS.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  className="text-2xl min-h-[44px] min-w-[44px] grid place-items-center rounded-lg hover:bg-muted touch-manipulation"
                  onClick={() => {
                    setDraft((d) => d + emoji);
                    setEmojiOpen(false);
                  }}
                >
                  {emoji}
                </button>
              ))}
            </div>
          </PopoverContent>
        </Popover>
        <div className="flex-1 flex items-center bg-muted rounded-full pl-4 pr-2 min-h-[44px]">
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={composerLocked ? "Esperando respuesta del cliente…" : "Escribe un mensaje…"}
            disabled={composerLocked}
            className="flex-1 min-w-0 bg-transparent text-sm focus:outline-none placeholder:text-muted-foreground py-2 disabled:cursor-not-allowed"
          />
          <button
            type="button"
            onClick={handleAttachClick}
            disabled={composerLocked || sendAttachmentMutation.isPending}
            className="min-h-[44px] min-w-[44px] shrink-0 grid place-items-center text-muted-foreground touch-manipulation disabled:opacity-40"
            aria-label="Adjuntar archivo"
          >
            <Paperclip className="w-4 h-4" />
          </button>
        </div>
        <button
          type="button"
          onClick={handleSend}
          disabled={composerLocked || sendMessageMutation.isPending}
          className="min-h-[44px] min-w-[44px] shrink-0 grid place-items-center rounded-full bg-primary text-primary-foreground shadow-green touch-manipulation disabled:opacity-40"
          aria-label="Enviar"
        >
          <Send className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}

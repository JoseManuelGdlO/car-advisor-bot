import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Filter, MoreVertical, Pause, UserCheck } from "lucide-react";
import { ListToolbar } from "@/components/ListToolbar";
import { Avatar } from "@/components/Avatar";
import { ChannelIcon } from "@/components/ChannelIcon";
import { Channel } from "@/data/mockData";
import { cn } from "@/lib/utils";
import { formatClientPhoneForDisplay, normalizePhoneDigits, resolveClientDisplayPhone } from "@/lib/phone";
import { formatConversationPreview } from "@/lib/crmEventLabels";
import { useConversationsQuery } from "@/hooks/useConversationsQuery";
import { useBotTimezone } from "@/hooks/useBotTimezone";
import { formatDateTime, getZonedDayDifference } from "@/lib/datetime";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAuth } from "@/context/AuthContext";
import { AssignSellerSheet, type AssignSellerTarget } from "@/components/AssignSellerSheet";
import { filterAssignableSellers, sellersApi } from "@/services/sellers";
import { ListPagination } from "@/components/ListPagination";
import { ListRowSkeleton } from "@/components/ListRowSkeleton";
import { usePagedItems } from "@/hooks/usePagedItems";
import { MessageDeliveryTicks } from "@/components/MessageDeliveryTicks";

const channelFilters: { key: "all" | Channel; label: string }[] = [
  { key: "all", label: "Todos" },
  { key: "whatsapp", label: "WhatsApp" },
  { key: "facebook", label: "Facebook" },
  { key: "instagram", label: "Instagram" },
];

// type ReadFilter = "all" | "unread" | "read";
type ControlFilter = "all" | "human" | "bot";
type SellerFilter = "all" | "unassigned";
type SortOrder = "desc" | "asc";
type DateFilter = "all" | "today" | "7d" | "30d";

// const readFilters: { key: ReadFilter; label: string }[] = [
//   { key: "all", label: "Todas" },
//   { key: "unread", label: "Sin leer" },
//   { key: "read", label: "Leídas" },
// ];

const sortFilters: { key: SortOrder; label: string }[] = [
  { key: "desc", label: "Más recientes" },
  { key: "asc", label: "Más antiguas" },
];

const dateFilters: { key: DateFilter; label: string }[] = [
  { key: "all", label: "Todas las fechas" },
  { key: "today", label: "Hoy" },
  { key: "7d", label: "Últimos 7 días" },
  { key: "30d", label: "Último mes" },
];

const controlFilters: { key: ControlFilter; label: string }[] = [
  { key: "all", label: "Todos" },
  { key: "human", label: "Control humano" },
  { key: "bot", label: "Bot activo" },
];

const getConversationTime = (conversation: any) => {
  const raw = conversation.lastTime;
  if (!raw) return 0;
  const time = new Date(raw).getTime();
  return Number.isNaN(time) ? 0 : time;
};

const matchesDateFilter = (conversation: any, dateFilter: DateFilter, timeZone: string) => {
  if (dateFilter === "all") return true;
  const difference = getZonedDayDifference(conversation.lastTime, timeZone);
  if (difference === null || difference < 0) return false;

  if (dateFilter === "today") return difference === 0;
  if (dateFilter === "7d") return difference <= 7;
  if (dateFilter === "30d") return difference <= 30;
  return true;
};

const matchesConversationSearch = (conversation: any, query: string) => {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;

  const name = conversation.client?.name?.toLowerCase() ?? "";
  const phone = resolveClientDisplayPhone(conversation.client);
  const lastMessage = conversation.lastMessage?.toLowerCase() ?? "";
  const queryDigits = normalizePhoneDigits(query);
  const phoneDigits = normalizePhoneDigits(phone);

  return (
    name.includes(needle) ||
    phone.toLowerCase().includes(needle) ||
    lastMessage.includes(needle) ||
    (queryDigits.length >= 3 && phoneDigits.includes(queryDigits))
  );
};

const GENERIC_CLIENT_NAME = "cliente";

const hasRegisteredClientName = (name?: string) => {
  const trimmed = String(name || "").trim();
  return trimmed.length > 0 && trimmed.toLowerCase() !== GENERIC_CLIENT_NAME;
};

export default function Conversaciones() {
  const navigate = useNavigate();
  const { isAdmin, token } = useAuth();
  const timeZone = useBotTimezone();
  const { data, isLoading } = useConversationsQuery();
  const { data: sellers = [] } = useQuery({
    queryKey: ["sellers", "active"],
    queryFn: () => sellersApi.list(token!),
    enabled: isAdmin && Boolean(token),
  });
  const [assignTarget, setAssignTarget] = useState<AssignSellerTarget | null>(null);
  const conversations = (data || []) as any[];
  const [filter, setFilter] = useState<"all" | Channel>("all");
  const [q, setQ] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  // const [readFilter, setReadFilter] = useState<ReadFilter>("all");
  const [controlFilter, setControlFilter] = useState<ControlFilter>("all");
  const [sortOrder, setSortOrder] = useState<SortOrder>("desc");
  const [dateFilter, setDateFilter] = useState<DateFilter>("all");
  const [sellerFilter, setSellerFilter] = useState<SellerFilter | string>("all");

  const sellerOptions = useMemo(
    () =>
      filterAssignableSellers(sellers)
        .map((seller) => ({ id: seller.id, name: seller.name }))
        .sort((a, b) => a.name.localeCompare(b.name, "es")),
    [sellers],
  );

  useEffect(() => {
    if (sellerFilter === "all" || sellerFilter === "unassigned") return;
    if (!sellerOptions.some((seller) => seller.id === sellerFilter)) setSellerFilter("all");
  }, [sellerFilter, sellerOptions]);

  const extraFiltersActive =
    controlFilter !== "all" || sortOrder !== "desc" || dateFilter !== "all" || (isAdmin && sellerFilter !== "all");

  const list = useMemo(() => {
    const filtered = conversations.filter((c) => {
      if (filter !== "all" && c.channel !== filter) return false;
      // Sin estatus de lectura persistido aún:
      // if (readFilter === "unread" && !(c.unread > 0)) return false;
      // if (readFilter === "read" && c.unread > 0) return false;
      if (controlFilter === "human" && !c.isHumanControlled) return false;
      if (controlFilter === "bot" && c.isHumanControlled) return false;
      if (!matchesDateFilter(c, dateFilter, timeZone)) return false;
      if (isAdmin && sellerFilter !== "all") {
        const assignedId = c.client?.assignedSellerUserId || c.client?.assignedSeller?.id || null;
        if (sellerFilter === "unassigned") {
          if (assignedId) return false;
        } else if (assignedId !== sellerFilter) {
          return false;
        }
      }
      return matchesConversationSearch(c, q);
    });

    return [...filtered].sort((a, b) => {
      const diff = getConversationTime(a) - getConversationTime(b);
      return sortOrder === "asc" ? diff : -diff;
    });
  }, [conversations, filter, controlFilter, sortOrder, dateFilter, sellerFilter, isAdmin, q, timeZone]);

  const paging = usePagedItems(list, `${filter}|${q}|${controlFilter}|${sortOrder}|${dateFilter}|${sellerFilter}`);

  const clearExtraFilters = () => {
    // setReadFilter("all");
    setControlFilter("all");
    setSortOrder("desc");
    setDateFilter("all");
    setSellerFilter("all");
  };

  return (
    <>
      <ListToolbar
        query={q}
        onQueryChange={setQ}
        placeholder="Buscar por nombre, teléfono o mensaje…"
        filter={filter}
        onFilterChange={(key) => setFilter(key as "all" | Channel)}
        filters={channelFilters}
        extra={
          <button
            type="button"
            onClick={() => setFiltersOpen(true)}
            className={cn(
              "relative h-11 w-11 shrink-0 grid place-items-center rounded-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              extraFiltersActive ? "bg-primary/10 text-primary" : "hover:bg-muted text-foreground",
            )}
            aria-label="Filtrar conversaciones"
          >
            <Filter className="w-4 h-4" />
            {extraFiltersActive ? (
              <span className="absolute top-2 right-2 w-2 h-2 rounded-full bg-primary" />
            ) : null}
          </button>
        }
      />

      {isLoading ? (
        <div aria-busy="true" aria-live="polite">
          <span className="sr-only">Cargando conversaciones</span>
          <ListRowSkeleton />
        </div>
      ) : (
        <>
          <ul className="divide-y divide-border">
            {paging.pageItems.map((c) => {
              const clientPhone = formatClientPhoneForDisplay(resolveClientDisplayPhone(c.client));
              const registeredName = hasRegisteredClientName(c.client?.name) ? String(c.client.name).trim() : null;
              const displayName = registeredName || clientPhone || String(c.client?.name || "").trim() || "Cliente";
              const nameIsPhone = !registeredName && Boolean(clientPhone);
              const showPhoneUnderName = Boolean(registeredName && clientPhone);
              const sellerName = (c.client?.assignedSeller?.name as string | undefined)?.trim() || "";
              const avatarName = registeredName || clientPhone || c.client?.name;

              return (
                <li key={c.id} className="flex items-start hover:bg-muted/50 transition-colors">
                  <button
                    onClick={() => navigate(`/chat/${c.id}`)}
                    className={cn("flex-1 min-w-0 flex items-start gap-3 py-3 text-left", isAdmin ? "pl-4 pr-1" : "px-4")}
                  >
                    <div className="relative mt-0.5">
                      <Avatar name={avatarName} color={c.client.avatarColor} />
                      <ChannelIcon channel={c.channel} size={10} className="absolute -bottom-0.5 -right-0.5 ring-2 ring-background" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-start justify-between gap-2">
                        <p
                          className={cn(
                            "min-w-0 flex-1 truncate text-sm",
                            nameIsPhone ? "font-mono font-medium tracking-tight" : "font-semibold",
                          )}
                        >
                          {displayName}
                        </p>
                        <span className={cn("text-[10px] shrink-0 pt-0.5 whitespace-nowrap", c.unread > 0 ? "text-primary font-bold" : "text-muted-foreground")}>
                          {formatDateTime(c.lastTime, timeZone)}
                        </span>
                      </div>
                      {showPhoneUnderName || c.isHumanControlled ? (
                        <div className="mt-0.5 flex min-w-0 items-center gap-2">
                          {showPhoneUnderName ? (
                            <p className="min-w-0 truncate font-mono text-xs tracking-tight text-muted-foreground">{clientPhone}</p>
                          ) : null}
                          {c.isHumanControlled ? (
                            <span
                              className="inline-flex items-center gap-0.5 shrink-0 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-warning/15 text-warning"
                              title="Bot pausado · control humano"
                            >
                              <Pause className="w-2.5 h-2.5" fill="currentColor" />
                              Pausada
                            </span>
                          ) : null}
                        </div>
                      ) : null}
                      <div className="flex items-center justify-between gap-2 mt-1">
                        <p className={cn("text-xs truncate", c.unread > 0 ? "text-foreground font-medium" : "text-muted-foreground")}>
                          {formatConversationPreview(c.lastMessage, { compactCampaign: true })}
                        </p>
                        <MessageDeliveryTicks status={c.lastDeliveryStatus} />
                        {c.unread > 0 && (
                          <span className="shrink-0 min-w-[20px] h-5 px-1.5 rounded-full bg-primary text-primary-foreground text-[10px] font-bold grid place-items-center">
                            {c.unread}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                  {isAdmin ? (
                    <div className="flex w-[5.5rem] shrink-0 flex-col items-center pt-1 pr-1 pb-2">
                      {c.client?.id ? (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <button
                              type="button"
                              className="min-h-11 min-w-11 shrink-0 grid place-items-center rounded-full hover:bg-muted touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                              aria-label="Más opciones de la conversación"
                            >
                              <MoreVertical className="w-4 h-4 text-muted-foreground" />
                            </button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-52">
                            <DropdownMenuItem
                              className="gap-2"
                              onSelect={() =>
                                setAssignTarget({
                                  clientId: c.client.id,
                                  clientName: registeredName || clientPhone || "este cliente",
                                  currentSellerId: c.client.assignedSellerUserId ?? null,
                                })
                              }
                            >
                              <UserCheck className="w-4 h-4" />
                              Asignar vendedor
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      ) : (
                        <span className="h-11 w-11 shrink-0" />
                      )}
                      <span
                        className="mt-0.5 inline-flex max-w-full items-center gap-0.5 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium leading-tight text-muted-foreground"
                        title={sellerName || "Sin asignar"}
                      >
                        <UserCheck className="w-2.5 h-2.5 shrink-0" />
                        <span className="truncate">{sellerName || "Sin asignar"}</span>
                      </span>
                    </div>
                  ) : null}
                </li>
              );
            })}
            {list.length === 0 && (
              <li className="px-4 py-12 text-center text-sm text-muted-foreground">Sin resultados</li>
            )}
          </ul>
          <ListPagination
            page={paging.page}
            pageCount={paging.pageCount}
            rangeStart={paging.rangeStart}
            rangeEnd={paging.rangeEnd}
            total={paging.total}
            onPageChange={paging.setPage}
          />
        </>
      )}

      <AssignSellerSheet target={assignTarget} onOpenChange={(open) => !open && setAssignTarget(null)} />

      <Sheet open={filtersOpen} onOpenChange={setFiltersOpen}>
        <SheetContent side="bottom" className="rounded-t-2xl max-h-[85vh] overflow-y-auto">
          <SheetHeader className="text-left">
            <SheetTitle>Filtros</SheetTitle>
            <SheetDescription>Refina la lista sin quitar los filtros de canal.</SheetDescription>
          </SheetHeader>

          <div className="mt-5 space-y-5 pb-safe">
            {/* Lectura: pendiente hasta persistir estatus de conversación en backend
            <div>
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Lectura</p>
              <div className="flex flex-wrap gap-2">
                {readFilters.map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => setReadFilter(f.key)}
                    className={cn(
                      "px-3.5 h-8 rounded-full text-xs font-semibold transition-colors border",
                      readFilter === f.key
                        ? "bg-primary text-primary-foreground border-primary"
                        : "bg-card text-muted-foreground border-border",
                    )}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>
            */}

            <div>
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Orden</p>
              <div className="flex flex-wrap gap-2">
                {sortFilters.map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => setSortOrder(f.key)}
                    className={cn(
                      "px-3.5 h-8 rounded-full text-xs font-semibold transition-colors border",
                      sortOrder === f.key
                        ? "bg-primary text-primary-foreground border-primary"
                        : "bg-card text-muted-foreground border-border",
                    )}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Fecha</p>
              <div className="flex flex-wrap gap-2">
                {dateFilters.map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => setDateFilter(f.key)}
                    className={cn(
                      "px-3.5 h-8 rounded-full text-xs font-semibold transition-colors border",
                      dateFilter === f.key
                        ? "bg-primary text-primary-foreground border-primary"
                        : "bg-card text-muted-foreground border-border",
                    )}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            {isAdmin ? (
              <div>
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Vendedor</p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setSellerFilter("all")}
                    className={cn(
                      "px-3.5 h-8 rounded-full text-xs font-semibold transition-colors border",
                      sellerFilter === "all"
                        ? "bg-primary text-primary-foreground border-primary"
                        : "bg-card text-muted-foreground border-border",
                    )}
                  >
                    Todos
                  </button>
                  <button
                    type="button"
                    onClick={() => setSellerFilter("unassigned")}
                    className={cn(
                      "px-3.5 h-8 rounded-full text-xs font-semibold transition-colors border",
                      sellerFilter === "unassigned"
                        ? "bg-primary text-primary-foreground border-primary"
                        : "bg-card text-muted-foreground border-border",
                    )}
                  >
                    Sin asignar
                  </button>
                  {sellerOptions.map((seller) => (
                    <button
                      key={seller.id}
                      type="button"
                      onClick={() => setSellerFilter(seller.id)}
                      className={cn(
                        "px-3.5 h-8 rounded-full text-xs font-semibold transition-colors border",
                        sellerFilter === seller.id
                          ? "bg-primary text-primary-foreground border-primary"
                          : "bg-card text-muted-foreground border-border",
                      )}
                    >
                      {seller.name}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            <div>
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Control</p>
              <div className="flex flex-wrap gap-2">
                {controlFilters.map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => setControlFilter(f.key)}
                    className={cn(
                      "px-3.5 h-8 rounded-full text-xs font-semibold transition-colors border",
                      controlFilter === f.key
                        ? "bg-primary text-primary-foreground border-primary"
                        : "bg-card text-muted-foreground border-border",
                    )}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            {extraFiltersActive ? (
              <button
                type="button"
                onClick={clearExtraFilters}
                className="w-full h-10 rounded-xl border border-border text-sm font-semibold text-muted-foreground hover:bg-muted/50 transition-colors"
              >
                Limpiar filtros
              </button>
            ) : null}
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}

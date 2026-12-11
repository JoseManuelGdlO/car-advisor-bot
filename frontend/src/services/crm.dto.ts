import type { Channel, ClientStatus } from "@/data/mockData";

export type FinancingRequirementDto = {
  id: string;
  title: string;
  description: string;
  ownerUserId: string;
};

export type FinancingPlanDto = {
  id: string;
  name: string;
  lender: string;
  rate: number;
  maxTermMonths: number;
  minDownPaymentPercent: number | null;
  minTermMonths: number | null;
  active: boolean;
  showRate: boolean;
  requirements?: FinancingRequirementDto[];
  vehicles?: { id: string; brand: string; model: string; year: number }[];
};

export type PromotionDto = {
  id: string;
  title: string;
  description: string;
  validUntil?: string;
  appliesTo?: string;
  active: boolean;
  vehicleIds?: string[];
  vehicleLabels?: string[];
};

export type VehicleDto = {
  id: string;
  brand: string;
  model: string;
  year: number;
  price: number;
  km: number;
  transmission: string;
  engine: string;
  color: string;
  description?: string;
  status: "available" | "reserved" | "sold";
  image: string;
  imageUrls?: string[];
  technicalSheetUrl?: string | null;
  metadata?: Record<string, string | number | boolean>;
  outboundPriority?: number;
  financingPlans?: (FinancingPlanDto & { vehicle_financing_plans?: { customRate: number | null } })[];
};

export type BotScheduleRangeDto = {
  start: string;
  end: string;
};

export type BotWeeklyScheduleDto = {
  monday: BotScheduleRangeDto[];
  tuesday: BotScheduleRangeDto[];
  wednesday: BotScheduleRangeDto[];
  thursday: BotScheduleRangeDto[];
  friday: BotScheduleRangeDto[];
  saturday: BotScheduleRangeDto[];
  sunday: BotScheduleRangeDto[];
};

export type BotSettingsDto = {
  isEnabled: boolean;
  timezone: string;
  weeklySchedule: BotWeeklyScheduleDto;
  tone: "formal" | "cercano" | "vendedor" | "tecnico";
  emojiStyle: "nunca" | "pocos" | "frecuentes";
  salesProactivity: "bajo" | "medio" | "alto";
  customInstructions: string;
  botName: string;
  welcomeMessage: string;
  faqFallbackMessage: string;
  downPaymentMessage: string | null;
  visitIncentiveMessage: string | null;
  reminderEnabled: boolean;
  reminderMessage: string | null;
  reminderHours: number | null;
  reminderOncePerConversation: boolean;
  autoAssignOnMessage: boolean;
  autoAssignAfterDelay: boolean;
  autoAssignDelayMinutes: number;
  calendarSchedulingUrl: string;
};

export type BlacklistEntryDto = {
  id: string;
  phone: string;
  createdAt: string;
};

export type TopProductDto = {
  name: string;
  queries: number;
};

export type TopProductsResponseDto = {
  items: TopProductDto[];
};

export type DashboardKpisDto = {
  activeChats: number;
  newToday: number;
  waiting: number;
  newLeads: number;
  newLeadsChange: number;
  escalations: number;
  escalationsChange: number;
  leadsToday: number;
  leadsMonth: number;
  leadsTotal: number;
  weeklyChats: number[];
  topProducts: TopProductDto[];
};

export type ClientDto = {
  id: string;
  name: string;
  phone: string;
  displayPhone?: string | null;
  channel: Channel;
  status: ClientStatus;
  interestedIn: string;
  lastMessage: string;
  lastMessageAt: string;
  notes: string;
  avatarColor: string;
  /** Vendedor asignado (null = sin asignar; solo el admin ve los leads sin asignar). */
  assignedSellerUserId?: string | null;
  assignedSeller?: { id: string; name: string } | null;
};

export type ConversationMessageDto = {
  id: string;
  from: "client" | "bot" | "seller";
  text: string;
  time: string;
  createdAt: string;
};

export type ConversationDto = {
  id: string;
  channel: Channel;
  unread: number;
  lastMessage: string;
  lastTime: string;
  // Backward-compatible identifiers seen in different screens/contracts.
  clientId?: string;
  clientLeadId?: string;
  client?: {
    id: string;
    name: string;
    phone?: string;
    displayPhone?: string | null;
    avatarColor?: string;
    interestedIn?: string;
    assignedSellerUserId?: string | null;
    assignedSeller?: { id: string; name: string } | null;
  };
  isHumanControlled?: boolean;
  awaitingClientReply?: boolean;
  pendingOutboundText?: string | null;
  pendingOutboundError?: string | null;
  messages?: ConversationMessageDto[];
};

export type FaqDto = {
  id: string;
  question: string;
  answer: string;
};

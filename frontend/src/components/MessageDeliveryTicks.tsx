import { AlertCircle, Check, CheckCheck } from "lucide-react";
import { cn } from "@/lib/utils";

type MessageDeliveryTicksProps = {
  status?: string | null;
  errorCode?: number | null;
  className?: string;
};

export function MessageDeliveryTicks({ status, errorCode, className }: MessageDeliveryTicksProps) {
  if (!status || status === "pending") return null;

  if (status === "failed") {
    const title = errorCode ? `No se pudo entregar (${errorCode})` : "No se pudo entregar";
    return (
      <AlertCircle
        className={cn("h-3.5 w-3.5 shrink-0 text-destructive", className)}
        aria-label={title}
        title={title}
      />
    );
  }

  if (status === "sent") {
    return <Check className={cn("h-3.5 w-3.5 shrink-0 text-muted-foreground", className)} aria-label="Enviado" />;
  }

  if (status === "delivered") {
    return <CheckCheck className={cn("h-3.5 w-3.5 shrink-0 text-muted-foreground", className)} aria-label="Entregado" />;
  }

  if (status === "read") {
    return <CheckCheck className={cn("h-3.5 w-3.5 shrink-0 text-success", className)} aria-label="Leído" />;
  }

  return null;
}

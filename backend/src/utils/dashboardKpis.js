/** Zona del lote. Los KPI de “hoy” y “este mes” siguen el calendario local, no UTC. */
export const KPI_TIMEZONE = "America/Mexico_City";

const partValue = (parts, type) => parts.find((part) => part.type === type)?.value;

const zonedCalendar = (date, timeZone) => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  let hour = Number(partValue(parts, "hour"));
  let day = Number(partValue(parts, "day"));
  if (hour === 24) hour = 0;
  return {
    year: Number(partValue(parts, "year")),
    month: Number(partValue(parts, "month")),
    day,
    hour,
    minute: Number(partValue(parts, "minute")),
    second: Number(partValue(parts, "second")),
  };
};

/** Milisegundos que hay que restar a un reloj de pared para obtener UTC. */
const offsetMs = (date, timeZone) => {
  const wall = zonedCalendar(date, timeZone);
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
};

/** Convierte una hora de pared de `timeZone` al instante UTC correspondiente. */
export const zonedWallToUtc = (year, month, day, hour, minute, second, ms, timeZone) => {
  const wallAsUtc = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  const corrected = new Date(wallAsUtc - offsetMs(new Date(wallAsUtc), timeZone));
  return new Date(wallAsUtc - offsetMs(corrected, timeZone));
};

/** Ventana local de un día (0 = hoy, -1 = ayer) expresada en instantes UTC. */
export const zonedDayBounds = (now, timeZone, dayOffset = 0) => {
  const wall = zonedCalendar(now, timeZone);
  return {
    start: zonedWallToUtc(wall.year, wall.month, wall.day + dayOffset, 0, 0, 0, 0, timeZone),
    end: zonedWallToUtc(wall.year, wall.month, wall.day + dayOffset, 23, 59, 59, 999, timeZone),
  };
};

/** Inicio del mes calendario local, en UTC. */
export const zonedMonthStart = (now, timeZone) => {
  const wall = zonedCalendar(now, timeZone);
  return zonedWallToUtc(wall.year, wall.month, 1, 0, 0, 0, 0, timeZone);
};

/** Ventana UTC de un día (0 = hoy, -1 = ayer). */
export const utcDayBounds = (now, dayOffset = 0) => {
  const start = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + dayOffset, 0, 0, 0, 0),
  );
  const end = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + dayOffset, 23, 59, 59, 999),
  );
  return { start, end };
};

/** Variación porcentual día a día; misma regla que la gráfica semanal del dashboard. */
export const calcDayOverDayChangePct = (today, yesterday) =>
  yesterday > 0 ? Math.round(((today - yesterday) / yesterday) * 100) : 0;

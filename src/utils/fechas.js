// src/utils/fechas.js
// Fechas de Bolivia calculadas en el servidor, sin consultar a la base.
// Cada "SELECT NOW() AT TIME ZONE ..." era una ida y vuelta a Supabase
// (~170 ms desde Bolivia). Bolivia no tiene horario de verano: UTC-4 fijo.
const ZONA = "America/La_Paz";

const formato = new Intl.DateTimeFormat("en-CA", {
  timeZone: ZONA,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

// "YYYY-MM-DD" de hoy en La Paz
const hoyLaPaz = () => formato.format(new Date());

const aFecha = (s) => {
  const [y, m, d] = String(s).slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};
const aTexto = (d) => d.toISOString().slice(0, 10);

const sumarDias = (s, n) => {
  const d = aFecha(s);
  d.setUTCDate(d.getUTCDate() + n);
  return aTexto(d);
};

// Lunes de la semana (igual que date_trunc('week', ...) de PostgreSQL)
const inicioSemana = (s) => {
  const d = aFecha(s);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return aTexto(d);
};

const inicioMes = (s) => `${String(s).slice(0, 7)}-01`;

const finMes = (s) => {
  const d = aFecha(inicioMes(s));
  d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(0);
  return aTexto(d);
};

const formatoCompleto = new Intl.DateTimeFormat("en-CA", {
  timeZone: ZONA,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

// Fecha cuyos campos locales (getHours, getDay, toTimeString...) son la hora
// de La Paz, igual que lo que devolvía pg para TIMEZONE('America/La_Paz', NOW())
const ahoraLaPaz = () => {
  const p = Object.fromEntries(
    formatoCompleto.formatToParts(new Date()).map((x) => [x.type, x.value])
  );
  return new Date(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
};

module.exports = {
  ZONA,
  hoyLaPaz,
  ahoraLaPaz,
  sumarDias,
  inicioSemana,
  inicioMes,
  finMes,
};

const { Pool } = require("pg");
require("dotenv").config();

// Cada viaje a Supabase cuesta ~170 ms desde Bolivia y abrir una conexión
// nueva ~700 ms (TLS + autenticación). Por eso:
// - las conexiones se mantienen abiertas mucho tiempo (antes se cerraban
//   a los 10 s sin uso y la siguiente consulta pagaba los 700 ms),
// - se abren varias al arrancar, en paralelo,
// - y hay más conexiones para que las peticiones simultáneas no esperen.
const MAX_CONEXIONES = Number(process.env.DB_POOL_MAX) || 15;
const CONEXIONES_INICIALES = Math.min(5, MAX_CONEXIONES);

const pool = new Pool({
  user: process.env.DB_USER || "postgres",
  host: process.env.DB_HOST,
  database: process.env.DB_NAME,
  password: process.env.DB_PASSWORD,
  port: process.env.DB_PORT,
  max: MAX_CONEXIONES,
  idleTimeoutMillis: 10 * 60 * 1000,
  connectionTimeoutMillis: 15 * 1000,
  keepAlive: true,
  keepAliveInitialDelayMillis: 10 * 1000,
});

// Sin esto, un corte de una conexión inactiva tumba todo el servidor
pool.on("error", (error) => {
  console.error("Error en conexión inactiva de PostgreSQL:", error.message);
});

// Solo se registran las consultas lentas (antes se escribía cada consulta
// completa, lo que llenaba el registro y gastaba tiempo). DB_LOG=1 las
// muestra todas para depurar.
const LOG_TODAS = process.env.DB_LOG === "1";
const LENTA_MS = Number(process.env.DB_LENTA_MS) || 1500;
const resumen = (text) => String(text).replace(/\s+/g, " ").trim().slice(0, 160);

const query = async (text, params) => {
  const start = Date.now();
  try {
    const res = await pool.query(text, params);
    const duration = Date.now() - start;
    if (LOG_TODAS || duration >= LENTA_MS) {
      console.log(
        duration >= LENTA_MS ? "Consulta lenta" : "Query ejecutada",
        { text: resumen(text), duration, rows: res.rowCount }
      );
    }
    return res;
  } catch (error) {
    console.error("Error en query:", { text: resumen(text), error: error.message });
    throw error;
  }
};

// Abre varias conexiones a la vez para que las primeras pantallas no paguen
// la conexión una por una
const precalentar = async () => {
  const clientes = await Promise.all(
    Array.from({ length: CONEXIONES_INICIALES }, () =>
      pool.connect().catch(() => null)
    )
  );
  clientes.forEach((c) => c && c.release());
};

// Conexión a la base de datos
const connectDB = async () => {
  try {
    // query() devuelve la conexión al pool (connect() la dejaba tomada)
    await pool.query("SELECT 1");
    console.log("PostgreSQL conectado correctamente 🚀");
    precalentar().catch(() => {});
    return pool;
  } catch (error) {
    console.error("Error al conectar a PostgreSQL:", error);
    process.exit(1);
  }
};

module.exports = {
  connectDB,
  query,
  pool,
};

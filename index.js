const express = require("express");
const cors = require("cors");
const { connectDB } = require("./db");
const {
  soloStaff,
  soloAdmin,
  identidadDelToken,
  sucursalPermitida,
  limitar,
  cabecerasSeguras,
} = require("./src/middleware/seguridad");
const { limpiarCacheUsuarios } = require("./src/middleware/loginmiddleware");
const {
  startInscripcionesCron,
} = require("./src/jobs/updateInscripcionesEstados");

const app = express();

// Render/Netlify: un proxy delante, para que req.ip sea la IP real
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(cabecerasSeguras);

// Orígenes exactos. Se pueden agregar más con CORS_ORIGINS (separados por coma)
const allowedOrigins = new Set([
  "http://localhost:8080",
  "https://mutantgym.netlify.app",
  "https://mutantgym.spiderlabsystems.com",
  "https://mutant-back.onrender.com",
  "https://gym-back-zbsh.onrender.com",
  "https://spiderlabsgym.netlify.app",
  ...(process.env.CORS_ORIGINS || "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean),
]);

// Opciones de configuración CORS
const corsOptions = {
  origin: function (origin, callback) {
    if (!origin) return callback(null, true);

    if (allowedOrigins.has(origin)) {
      return callback(null, true);
    }

    const msg = `El origen ${origin} no tiene permiso de acceso.`;
    return callback(new Error(msg), false);
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
};

// Aplica CORS
app.use(cors(corsOptions));

// Maneja solicitudes preflight (OPTIONS)
app.options("*", cors(corsOptions));

// ✅ CONFIGURACIÓN CORREGIDA: Aumentar límite para TODAS las rutas
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ limit: "10mb", extended: true }));

// Si se modifican empleados, cajas, sucursales o alguien inicia sesión, se
// vacía la caché de usuarios autenticados (ver loginmiddleware.js)
const RUTAS_QUE_CAMBIAN_USUARIOS =
  /^\/api\/(employees|cash|sucursales|login|password)(\/|\?|$)/;
app.use((req, res, next) => {
  if (req.method !== "GET" && RUTAS_QUE_CAMBIAN_USUARIOS.test(req.originalUrl)) {
    res.on("finish", () => {
      if (res.statusCode < 400) limpiarCacheUsuarios();
    });
  }
  next();
});

// Rutas
const loginRoutes = require("./src/routes/loginroutes");
const remindersRoutes = require("./src/routes/remindersroutes");
const membersListRoutes = require("./src/routes/memberslistroutes");
const ProductRoutes = require("./src/routes/productsRoutes");
const EmployeeRoutes = require("./src/routes/employeeRoutes");
const cashRoutes = require("./src/routes/cashRoutes");
const servicesRoutes = require("./src/routes/servicesRoutes");
const ReportsRoutes = require("./src/routes/reportsRoutes");
const AccessRoutes = require("./src/routes/accessRoutes");
const RegisterMemberRoutes = require("./src/routes/RegisterMemberRoutes");
const salesControlRoutes = require("./src/routes/salescontrolRoutes");
const newtransactionRoutes = require("./src/routes/newtransactionRoutes");
const sellProductsRoutes = require("./src/routes/sellProductsRoutes");
const suscripcionRoutes = require("./src/routes/suscripcionRoutes");
const pendientesRoutes = require("./src/routes/pendientesRoutes");
const UneteAhoraRoutes = require("./src/routes/UneteAhoraRoutes");
const Planes = require("./src/routes/PlanesRoutes");
const sidebarPasswordRoutes = require("./src/routes/sidebarPasswordRoutes");
const cuponesRoutes = require("./src/routes/cuponesRoutes");
const zumbaRoutes = require("./src/routes/zumbaRoutes");
const sucursalesRoutes = require("./src/routes/sucursalesroutes");


// Operación diaria: admin o recepción, con identidad y sucursal del token
const operacion = [...soloStaff, identidadDelToken, sucursalPermitida];

// Públicas: login, suscripcion, unete-ahora y las lecturas de planes/tienda.
// members, products, sales y sucursales validan el token en su propio router.
app.use("/api/reminders", soloStaff, remindersRoutes);
app.use("/api/login", loginRoutes);
app.use("/api/members", membersListRoutes);
// Imagen de producto: pública y con caché (va antes del router, que exige login)
app.get(
  "/api/products/:id/imagen",
  require("./src/controllers/productsController").getProductImage
);
app.use("/api/products", ProductRoutes);
app.use("/api/employees", soloAdmin, EmployeeRoutes);
app.use("/api/cash", soloAdmin, cashRoutes);
app.use("/api/services", soloAdmin, servicesRoutes);
app.use("/api/reports", soloAdmin, ReportsRoutes);
app.use("/api/access", operacion, AccessRoutes);
app.use("/api/inscription", operacion, RegisterMemberRoutes);
app.use("/api/sales", salesControlRoutes);
app.use("/api/transactions", operacion);
app.use("/api", newtransactionRoutes);
app.use("/api/sell-products", operacion, sellProductsRoutes);
app.use("/api/suscripcion", suscripcionRoutes);
app.use("/api/pendientes", operacion, pendientesRoutes);
// Público (landing): limitado para que no se pueda recorrer la lista de CI
app.use(
  "/api/unete-ahora",
  limitar({
    max: 20,
    ventanaMs: 15 * 60 * 1000,
    mensaje: "Demasiadas consultas. Intenta de nuevo en unos minutos.",
  }),
  UneteAhoraRoutes,
);
app.use("/api/planes", Planes);
app.use("/api/password", soloStaff, sidebarPasswordRoutes);
app.use("/api/cupones", soloAdmin, cuponesRoutes);
app.use("/api/zumba", operacion, zumbaRoutes);
app.use("/api/sucursales", sucursalesRoutes);

// Manejador de errores global
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({
    success: false,
    message: "Error interno del servidor",
    error: process.env.NODE_ENV === "development" ? err.message : undefined,
  });
});

// Ruta 404 para manejar rutas no encontradas
app.use("*", (req, res) => {
  res.status(404).json({
    success: false,
    message: `Ruta no encontrada: ${req.originalUrl}`,
  });
});

// Iniciar el servidor
const startServer = async () => {
  try {
    if (!process.env.JWT_SECRET) {
      throw new Error("Falta JWT_SECRET en las variables de entorno");
    }
    await connectDB();
    const PORT = process.env.PORT || 5000;
    app.listen(PORT, () => {
      console.log(`Servidor corriendo en el puerto ${PORT}`);
    });

    // ✅ Iniciar cron job de actualización de estados de inscripciones
    // Se ejecuta todos los días a las 01:00 AM (America/La_Paz)
    startInscripcionesCron();
  } catch (error) {
    console.error("Error al iniciar el servidor:", error);
    process.exit(1);
  }
};

startServer();
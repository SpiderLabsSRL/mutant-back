// src/middleware/seguridad.js
// ============================================
// Identidad, permisos por sucursal/caja y límites de intentos.
// Regla general: quién es el usuario, su empleado, su sucursal y su caja
// salen SIEMPRE del token, nunca de lo que mande el navegador.
// ============================================
const { query } = require("../../db");
const { authenticate, authorize } = require("./loginmiddleware");

const STAFF = ["admin", "recepcionista"];

const soloStaff = [authenticate, authorize(STAFF)];
const soloAdmin = [authenticate, authorize(["admin"])];

const esAdmin = (req) => req.user?.rol === "admin";

const prohibido = (res, message) =>
  res.status(403).json({ success: false, message, error: message });

// Reemplaza en query y body los campos indicados (solo si fueron enviados)
const reemplazar = (req, campos, valor) => {
  for (const origen of [req.query, req.body]) {
    if (!origen || typeof origen !== "object") continue;
    for (const campo of campos) {
      if (origen[campo] !== undefined) origen[campo] = valor;
    }
  }
};

// El usuario y el empleado que registran son los de la sesión
const identidadDelToken = (req, res, next) => {
  reemplazar(
    req,
    ["userId", "idUsuario", "usuario_id"],
    String(req.user.idusuario)
  );
  if (req.body && typeof req.body === "object") {
    for (const campo of ["empleadoId", "registradoPorId"]) {
      if (req.body[campo] !== undefined) req.body[campo] = req.user.idempleado;
    }
  }
  next();
};

// Recepción solo opera en su sucursal. El admin usa la que seleccionó.
const sucursalPermitida = (req, res, next) => {
  if (esAdmin(req)) return next();
  if (!req.user.idsucursal) {
    return prohibido(res, "Tu usuario no tiene una sucursal asignada");
  }
  // En consultas se fija aunque no venga: sin filtro se verían todas
  for (const campo of ["branchId", "sucursalId"]) {
    req.query[campo] = String(req.user.idsucursal);
  }
  reemplazar(
    req,
    ["branchId", "sucursalId", "sucursal_id", "sucursal"],
    String(req.user.idsucursal)
  );
  next();
};

// Para router.param("sucursalId", ...)
const paramSucursal = (req, res, next, valor) => {
  if (!/^\d+$/.test(String(valor))) {
    return res.status(400).json({ message: "Sucursal inválida" });
  }
  if (!esAdmin(req) && Number(valor) !== Number(req.user.idsucursal)) {
    return prohibido(res, "No tienes acceso a esa sucursal");
  }
  next();
};

// Recepción solo puede usar la caja que tiene asignada
const paramCaja = (req, res, next, valor) => {
  if (!/^\d+$/.test(String(valor))) {
    return res.status(400).json({ message: "Caja inválida" });
  }
  if (!esAdmin(req) && Number(valor) !== Number(req.user.idcaja)) {
    return prohibido(res, "No tienes acceso a esa caja");
  }
  next();
};

// Caja enviada en el body: la asignada (recepción) o, para el admin, una
// caja que exista y que sea de la sucursal en la que se está operando.
const cajaPermitida = async (req, res, next) => {
  try {
    const campo = ["cajaId", "caja_id"].find(
      (c) => req.body && req.body[c] !== undefined
    );
    if (!campo) return next();
    const cajaId = Number(req.body[campo]);
    if (!Number.isInteger(cajaId) || cajaId <= 0) {
      return res
        .status(400)
        .json({ message: "Caja inválida", error: "Caja inválida" });
    }
    if (!esAdmin(req)) {
      if (cajaId !== Number(req.user.idcaja)) {
        return prohibido(res, "No tienes acceso a esa caja");
      }
      return next();
    }
    const r = await query("SELECT sucursal_id FROM cajas WHERE id = $1", [
      cajaId,
    ]);
    const sucursal = req.body.sucursalId;
    if (
      r.rows.length === 0 ||
      (sucursal !== undefined &&
        Number(r.rows[0].sucursal_id) !== Number(sucursal))
    ) {
      return prohibido(res, "La caja no es de la sucursal seleccionada");
    }
    next();
  } catch (error) {
    next(error);
  }
};

// ============================================
// Límite de intentos en memoria (por IP o por la clave que se indique)
// ============================================
const limitar = ({ max, ventanaMs, clave, soloFallos = false, mensaje }) => {
  const registros = new Map();

  const limpiar = setInterval(() => {
    const ahora = Date.now();
    for (const [k, r] of registros) if (r.hasta <= ahora) registros.delete(k);
  }, ventanaMs);
  limpiar.unref();

  return (req, res, next) => {
    const k = clave ? clave(req) : req.ip;
    const ahora = Date.now();
    let r = registros.get(k);
    if (!r || r.hasta <= ahora) {
      r = { cuenta: 0, hasta: ahora + ventanaMs };
      registros.set(k, r);
    }
    if (r.cuenta >= max) {
      res.set("Retry-After", String(Math.ceil((r.hasta - ahora) / 1000)));
      return res
        .status(429)
        .json({ success: false, message: mensaje, error: mensaje, mensaje });
    }
    // Se cuenta al entrar, para que no sirva mandar muchas a la vez
    r.cuenta += 1;
    if (soloFallos) {
      res.on("finish", () => {
        if (res.statusCode < 400) registros.delete(k);
      });
    }
    next();
  };
};

const cabecerasSeguras = (req, res, next) => {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Strict-Transport-Security": "max-age=15552000",
    "Cache-Control": "no-store",
  });
  next();
};

module.exports = {
  soloStaff,
  soloAdmin,
  identidadDelToken,
  sucursalPermitida,
  paramSucursal,
  paramCaja,
  cajaPermitida,
  limitar,
  cabecerasSeguras,
};

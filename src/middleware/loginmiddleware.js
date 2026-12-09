const jwt = require("jsonwebtoken");
const db = require("../../db");

// ============================================
// Caché corta de usuarios autenticados.
// Antes cada petición consultaba la base para validar la sesión (~170 ms
// desde Bolivia, y una pantalla hace 5-10 peticiones). Ahora el usuario se
// guarda 60 s en memoria; si llegan varias peticiones a la vez, comparten
// una sola consulta. Al cambiar empleados, cajas o sucursales se vacía
// (ver index.js), así que bajas y cambios de rol se aplican al instante en
// este servidor y en máximo 60 s en los demás.
// ============================================
const CACHE_USUARIOS_MS = 60 * 1000;
const cacheUsuarios = new Map();

const limpiarCacheUsuarios = () => cacheUsuarios.clear();

const limpiezaCache = setInterval(() => {
  const ahora = Date.now();
  for (const [k, e] of cacheUsuarios) {
    if (e.hasta && e.hasta <= ahora) cacheUsuarios.delete(k);
  }
}, CACHE_USUARIOS_MS);
limpiezaCache.unref();

const usuarioEnCache = (clave, cargar) => {
  const e = cacheUsuarios.get(clave);
  if (e) {
    if (e.promesa) return e.promesa;
    if (e.hasta > Date.now()) return Promise.resolve(e.valor);
  }
  const promesa = cargar().then(
    (valor) => {
      cacheUsuarios.set(clave, { valor, hasta: Date.now() + CACHE_USUARIOS_MS });
      return valor;
    },
    (error) => {
      cacheUsuarios.delete(clave);
      throw error;
    }
  );
  cacheUsuarios.set(clave, { promesa });
  return promesa;
};

// Copia para que ninguna ruta modifique el usuario guardado
const copiar = (u) => (u ? { ...u, horarios: u.horarios ? [...u.horarios] : u.horarios } : null);

const authenticate = async (req, res, next) => {
  try {
    // 1. Obtener el token del header Authorization
    const authHeader = req.headers.authorization;

    if (!authHeader) {
      return res.status(401).json({
        success: false,
        message: "Authorization header is missing",
      });
    }

    // 2. Verificar formato del header
    const tokenParts = authHeader.split(" ");
    if (tokenParts.length !== 2 || tokenParts[0] !== "Bearer") {
      return res.status(401).json({
        success: false,
        message: "Authorization header format should be: Bearer <token>",
      });
    }

    const token = tokenParts[1];

    // 3. Verificar que el token no esté vacío
    if (!token || token === "null" || token === "undefined") {
      return res.status(401).json({
        success: false,
        message: "Authentication token is missing",
      });
    }

    // 4. Verificar y decodificar el token
    const decoded = jwt.verify(token, process.env.JWT_SECRET, {
      algorithms: ["HS256"],
    });

    if (!decoded || !decoded.id) {
      return res.status(401).json({
        success: false,
        message: "Invalid token payload",
      });
    }

    // 5. usuarios y usuarios_clientes tienen ids independientes: hay que
    //    buscar en la tabla que indica el token. Si no, el cliente con id 1
    //    entraría como el empleado con id 1.
    let user = null;
    if (!["empleado", "cliente"].includes(decoded.userType)) {
      return res.status(401).json({
        success: false,
        message: "Invalid token payload",
      });
    }

    const userQuery = `
      SELECT 
        u.id as idusuario,
        u.username,
        e.id as idempleado,
        e.rol,
        e.estado as estado_empleado,
        e.sucursal_id as idsucursal,
        p.id as idpersona,
        p.nombres,
        p.apellidos,
        ec.caja_id as idcaja,
        s.nombre as "sucursalNombre",
        s.estado as estado_sucursal,
        -- Horarios en la misma consulta: antes era una segunda ida a la
        -- base en CADA petición de recepción (el admin no la hacía)
        CASE WHEN e.rol = 'admin' THEN '[]'::json ELSE COALESCE(
          (SELECT json_agg(json_build_object(
                    'dia_semana', he.dia_semana,
                    'hora_ingreso', he.hora_ingreso,
                    'hora_salida', he.hora_salida
                  ) ORDER BY he.dia_semana)
             FROM horarios_empleado he
            WHERE he.empleado_id = e.id),
          '[]'::json) END as horarios
      FROM usuarios u
      INNER JOIN empleados e ON u.empleado_id = e.id
      INNER JOIN personas p ON e.persona_id = p.id
      LEFT JOIN empleado_caja ec ON e.id = ec.empleado_id AND ec.estado = 1
      LEFT JOIN sucursales s ON e.sucursal_id = s.id
      WHERE u.id = $1 AND e.estado = 1 AND COALESCE(u.estado, 1) = 1
    `;
    
    if (decoded.userType === "cliente") {
      const cliente = copiar(
        await usuarioEnCache(`cliente:${decoded.id}`, async () => {
          const r = await db.query(
            // usuarios_clientes solo tiene id, username y password_hash
            `SELECT uc.id as idusuario, uc.username, 'cliente' as rol
             FROM usuarios_clientes uc
             WHERE uc.id = $1`,
            [decoded.id]
          );
          return r.rows[0] || null;
        })
      );

      if (!cliente) {
        return res.status(401).json({
          success: false,
          message: "User not found",
        });
      }

      user = cliente;
      user.userType = "cliente";
    } else {
      const empleado = copiar(
        await usuarioEnCache(`empleado:${decoded.id}`, async () => {
          const r = await db.query(userQuery, [decoded.id]);
          return r.rows[0] || null;
        })
      );

      if (
        !empleado ||
        (empleado.rol !== "admin" &&
          empleado.idsucursal &&
          empleado.estado_sucursal !== 1)
      ) {
        return res.status(401).json({
          success: false,
          message: "User not found",
        });
      }

      user = empleado;
      delete user.estado_sucursal;
      user.userType = 'empleado';
      
      // Horarios ya vienen en la consulta (admin: lista vacía)
      user.horarios = user.horarios || [];

      // Asignar horario principal (Lunes a Viernes) para compatibilidad
      if (user.horarios.length > 0) {
        const horarioPrincipal =
          user.horarios.find((h) => h.dia_semana === 1) || user.horarios[0];
        user.hora_ingreso = horarioPrincipal.hora_ingreso;
        user.hora_salida = horarioPrincipal.hora_salida;
      }
    }

    // 6. Adjuntar información del usuario al request
    req.user = user;

    next();
  } catch (error) {
    console.error("Authentication error:", error);

    const errorDeToken = [
      "TokenExpiredError",
      "JsonWebTokenError",
      "NotBeforeError",
    ].includes(error.name);
    if (!errorDeToken) {
      return res.status(503).json({
        success: false,
        message: "No se pudo validar la sesión. Intenta de nuevo.",
      });
    }

    let errorMessage = "Authentication failed";
    if (error.name === "TokenExpiredError") {
      errorMessage = "Token expired";
    } else if (error.name === "JsonWebTokenError") {
      errorMessage = "Invalid token format";
    }

    return res.status(401).json({
      success: false,
      message: errorMessage,
      error: process.env.NODE_ENV === "development" ? error.message : undefined,
    });
  }
};

const authorize = (requiredRoles) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        message: "User not authenticated",
      });
    }

    if (!requiredRoles.includes(req.user.rol)) {
      return res.status(403).json({
        success: false,
        message: "Insufficient permissions",
      });
    }

    next();
  };
};

module.exports = {
  authenticate,
  authorize,
  limpiarCacheUsuarios,
};
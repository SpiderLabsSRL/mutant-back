const { query } = require("../../db");
const { ahoraLaPaz } = require("../utils/fechas");

// ============================================
// HELPER: DÍA DE LA SEMANA EN BD (1=Lunes, 7=Domingo)
// ============================================
const getDiaSemanaBD = (date) => {
  const jsDay = date.getDay();
  return jsDay === 0 ? 7 : jsDay;
};

// ============================================
// CONFIG: ROLES QUE NO REQUIEREN HORARIO
// ============================================
const ROLES_SIN_HORARIO = new Set(["admin"]);

const rolRequiereHorario = (rol) => !ROLES_SIN_HORARIO.has(rol);

const NOMBRES_DIAS = {
  1: "Lunes",
  2: "Martes",
  3: "Miércoles",
  4: "Jueves",
  5: "Viernes",
  6: "Sábado",
  7: "Domingo",
};

// ============================================
// VALIDAR HORARIO DEL SERVICIO
// ============================================
const validarHorarioServicio = async (
  servicioId,
  fechaActual,
  horariosPrecargados = null
) => {
  try {
    const horariosResult = Array.isArray(horariosPrecargados)
      ? { rows: horariosPrecargados }
      : await query(
          `SELECT
             dia_semana,
             TO_CHAR(hora_inicio, 'HH24:MI:SS') as hora_inicio,
             TO_CHAR(hora_fin, 'HH24:MI:SS') as hora_fin
           FROM horarios_servicio
           WHERE servicio_id = $1`,
          [servicioId]
        );

    if (horariosResult.rows.length === 0) {
      return { valid: true, reason: null };
    }

    const diaActual = getDiaSemanaBD(fechaActual);
    const horaActual = fechaActual.toTimeString().split(" ")[0];

    const horariosDelDia = horariosResult.rows.filter(
      (h) => h.dia_semana === diaActual
    );

    if (horariosDelDia.length === 0) {
      const diasDisponibles = [
        ...new Set(horariosResult.rows.map((h) => h.dia_semana)),
      ].sort();
      const nombresDias = {
        1: "Lunes",
        2: "Martes",
        3: "Miércoles",
        4: "Jueves",
        5: "Viernes",
        6: "Sábado",
        7: "Domingo",
      };
      const listaDias = diasDisponibles.map((d) => nombresDias[d]).join(", ");

      return {
        valid: false,
        reason: `El servicio no está disponible hoy. Días disponibles: ${listaDias}`,
      };
    }

    const horaDentroRango = horariosDelDia.some((h) => {
      return horaActual >= h.hora_inicio && horaActual <= h.hora_fin;
    });

    if (!horaDentroRango) {
      const rangos = horariosDelDia
        .map((h) => `${h.hora_inicio.slice(0, 5)} - ${h.hora_fin.slice(0, 5)}`)
        .join(", ");
      return {
        valid: false,
        reason: `El servicio no está disponible a esta hora. Horarios: ${rangos}`,
      };
    }

    return { valid: true, reason: null };
  } catch (error) {
    console.error("Error en validarHorarioServicio:", error);
    return { valid: true, reason: null };
  }
};

// ============================================
// HELPER: FORMATEAR FECHA
// ============================================
const formatDate = (dateString) => {
  if (!dateString) return "";
  const date = new Date(dateString);
  const day = date.getDate();
  const month = date.toLocaleString("es-ES", { month: "short" });
  const year = date.getFullYear();
  return `${day} ${month} ${year}`;
};

// ============================================
// GET CLIENT SUBSCRIPTIONS
// ============================================
exports.getClientSubscriptions = async (personId, branchId = null) => {
  try {
    const params = [personId];

    let sql = `
      SELECT 
        i.id AS id,
        i.servicio_id,
        i.sucursal_id,
        s.nombre AS service_name,
        i.fecha_inicio::text AS fecha_inicio,
        i.fecha_vencimiento::text AS fecha_vencimiento,
        i.ingresos_disponibles,
        i.estado,
        i.estado_inscripcion,
        s.precio,
        s.numero_ingresos,
        s.multisucursal,
        COALESCE(ts.nombre, 'general') AS tipo_servicio,
        CASE 
          WHEN i.estado_inscripcion = 'inactivo' 
               AND i.fecha_inicio > TIMEZONE('America/La_Paz', NOW())::date 
               THEN 'pending'
          WHEN i.estado_inscripcion = 'activo'
               THEN 'active'
          ELSE 'expired'
        END AS computed_status
      FROM inscripciones i
      INNER JOIN servicios s ON i.servicio_id = s.id
      LEFT JOIN tipos_servicio ts ON s.tipo_servicio_id = ts.id
      WHERE i.persona_id = $1
        AND i.estado = 1
    `;

    if (
      branchId !== null &&
      branchId !== undefined &&
      !Number.isNaN(Number(branchId))
    ) {
      params.push(Number(branchId));
      sql += ` AND (i.sucursal_id = $2 OR s.multisucursal = TRUE)`;
    }

    sql += ` ORDER BY 
      s.nombre,
      i.sucursal_id,
      i.fecha_inicio DESC,
      i.id DESC
    `;

    const result = await query(sql, params);

    const statusPriority = { active: 0, pending: 1, expired: 2 };

    const targetBranchId =
      branchId !== null &&
      branchId !== undefined &&
      !Number.isNaN(Number(branchId))
        ? Number(branchId)
        : null;

    const groupedMap = new Map();

    result.rows.forEach((row) => {
      const key = targetBranchId
        ? `${row.tipo_servicio}`
        : `${row.tipo_servicio}-${row.sucursal_id}`;

      if (!groupedMap.has(key)) {
        groupedMap.set(key, row);
        return;
      }

      const existing = groupedMap.get(key);

      if (targetBranchId) {
        const existingIsLocal = existing.sucursal_id === targetBranchId;
        const newIsLocal = row.sucursal_id === targetBranchId;

        if (newIsLocal && !existingIsLocal) {
          groupedMap.set(key, row);
          return;
        }
        if (!newIsLocal && existingIsLocal) {
          return;
        }
      }

      const existingPriority = statusPriority[existing.computed_status] ?? 3;
      const newPriority = statusPriority[row.computed_status] ?? 3;

      if (newPriority < existingPriority) {
        groupedMap.set(key, row);
        return;
      }

      if (newPriority === existingPriority) {
        const cmpFecha = (row.fecha_vencimiento || "").localeCompare(
          existing.fecha_vencimiento || ""
        );
        if (cmpFecha > 0) {
          groupedMap.set(key, row);
          return;
        }
        if (cmpFecha === 0 && row.id > existing.id) {
          groupedMap.set(key, row);
        }
      }
    });

    const uniqueSubscriptions = Array.from(groupedMap.values());

    uniqueSubscriptions.sort((a, b) => {
      const aOrder = statusPriority[a.computed_status] ?? 3;
      const bOrder = statusPriority[b.computed_status] ?? 3;
      if (aOrder !== bOrder) return aOrder - bOrder;

      return (a.tipo_servicio || "").localeCompare(b.tipo_servicio || "");
    });

    return uniqueSubscriptions.map((row) => ({
      id: row.id,
      serviceName: row.service_name,
      startDate: row.fecha_inicio,
      endDate: row.fecha_vencimiento,
      visitsLeft:
        row.numero_ingresos === null ? null : row.ingresos_disponibles,
      status: row.computed_status,
      price: parseFloat(row.precio) || 0,
      isMultisucursal: row.multisucursal,
    }));
  } catch (error) {
    console.error("❌ Error en getClientSubscriptions service:", error);
    throw error;
  }
};

// ============================================
// GET ACCESS LOGS
// ============================================
exports.getAccessLogs = async (
  searchTerm,
  typeFilter,
  limit = 100,
  branchId
) => {
  let sql = `
    SELECT 
      ra.id, 
      TO_CHAR(ra.fecha, 'YYYY-MM-DD HH24:MI') as fecha, 
      ra.persona_id, 
      ra.servicio_id,
      ra.inscripcion_id,
      ra.detalle, 
      ra.estado, 
      ra.sucursal_id, 
      ra.usuario_registro_id, 
      ra.tipo_persona,
      p.nombres as persona_nombres,
      p.apellidos as persona_apellidos,
      p.ci as persona_ci,
      s.nombre as servicio_nombre
    FROM registros_acceso ra
    INNER JOIN personas p ON ra.persona_id = p.id
    LEFT JOIN servicios s ON ra.servicio_id = s.id
    WHERE ra.fecha::date = TIMEZONE('America/La_Paz', NOW())::date
  `;

  const params = [];
  const whereClauses = [];

  if (branchId && !Number.isNaN(Number(branchId))) {
    whereClauses.push(`ra.sucursal_id = $${params.length + 1}`);
    params.push(Number(branchId));
  }

  if (searchTerm && searchTerm.trim() !== "") {
    const normalizedSearch = searchTerm.trim().replace(/\s+/g, " ");
    const paramIndex = params.length + 1;

    whereClauses.push(`
      (
        unaccent(LOWER(REGEXP_REPLACE(TRIM(p.nombres), '\\s+', ' ', 'g'))) 
          ILIKE unaccent(LOWER($${paramIndex}))
        OR unaccent(LOWER(REGEXP_REPLACE(TRIM(p.apellidos), '\\s+', ' ', 'g'))) 
          ILIKE unaccent(LOWER($${paramIndex}))
        OR TRIM(p.ci) ILIKE $${paramIndex}
        OR unaccent(LOWER(
          REGEXP_REPLACE(
            TRIM(CONCAT(
              REGEXP_REPLACE(TRIM(p.nombres), '\\s+', ' ', 'g'),
              ' ',
              REGEXP_REPLACE(TRIM(p.apellidos), '\\s+', ' ', 'g')
            )),
            '\\s+', ' ', 'g'
          )
        )) ILIKE unaccent(LOWER($${paramIndex}))
        OR unaccent(LOWER(
          REGEXP_REPLACE(
            TRIM(CONCAT(
              REGEXP_REPLACE(TRIM(p.apellidos), '\\s+', ' ', 'g'),
              ' ',
              REGEXP_REPLACE(TRIM(p.nombres), '\\s+', ' ', 'g')
            )),
            '\\s+', ' ', 'g'
          )
        )) ILIKE unaccent(LOWER($${paramIndex}))
      )
    `);
    params.push(`%${normalizedSearch}%`);
  }

  if (typeFilter && typeFilter !== "all") {
    whereClauses.push(`ra.tipo_persona = $${params.length + 1}`);
    params.push(typeFilter);
  }

  if (whereClauses.length > 0) {
    sql += ` AND ${whereClauses.join(" AND ")}`;
  }

  const safeLimit = Number.isNaN(Number(limit)) ? 100 : Number(limit);
  sql += ` ORDER BY ra.fecha DESC LIMIT ${safeLimit}`;

  const result = await query(sql, params);
  return result.rows;
};

// ============================================
// HISTORIAL DE ACCESOS (paginado + búsqueda + rango de fechas)
// --------------------------------------------
// Endpoint independiente de getAccessLogs (que sigue mostrando solo hoy).
// Permite buscar accesos de cualquier día por nombre/CI/detalle sin
// límite fijo de registros: se pagina en el servidor.
// ============================================
const YMD_REGEX = /^\d{4}-\d{2}-\d{2}$/;

exports.getAccessHistory = async ({
  searchTerm,
  typeFilter,
  statusFilter,
  branchId,
  startDate,
  endDate,
  page = 1,
  pageSize = 50,
}) => {
  const params = [];
  const where = [];

  // Rango de fechas (YYYY-MM-DD). Sin fechas → hoy (hora de La Paz).
  const desde = YMD_REGEX.test(startDate || "") ? startDate : null;
  const hasta = YMD_REGEX.test(endDate || "") ? endDate : desde;
  if (desde) {
    params.push(desde, hasta);
    where.push(
      `ra.fecha::date BETWEEN $${params.length - 1}::date AND $${params.length}::date`
    );
  } else {
    where.push(`ra.fecha::date = TIMEZONE('America/La_Paz', NOW())::date`);
  }

  if (branchId && !Number.isNaN(Number(branchId))) {
    params.push(Number(branchId));
    where.push(`ra.sucursal_id = $${params.length}`);
  }

  if (typeFilter === "cliente" || typeFilter === "empleado") {
    params.push(typeFilter);
    where.push(`ra.tipo_persona = $${params.length}`);
  }

  if (statusFilter === "exitoso" || statusFilter === "denegado") {
    params.push(statusFilter);
    where.push(`ra.estado = $${params.length}`);
  }

  // Búsqueda: cada palabra debe aparecer en nombre, apellido, CI o detalle
  // (sin importar mayúsculas ni tildes). Ej: "juan perez" o "perez juan".
  const palabras = (searchTerm || "")
    .trim()
    .replace(/\s+/g, " ")
    .split(" ")
    .filter(Boolean)
    .slice(0, 6);
  for (const palabra of palabras) {
    params.push(`%${palabra}%`);
    const i = params.length;
    where.push(`(
      unaccent(LOWER(COALESCE(p.nombres, ''))) ILIKE unaccent(LOWER($${i}))
      OR unaccent(LOWER(COALESCE(p.apellidos, ''))) ILIKE unaccent(LOWER($${i}))
      OR COALESCE(p.ci, '') ILIKE $${i}
      OR unaccent(LOWER(COALESCE(ra.detalle, ''))) ILIKE unaccent(LOWER($${i}))
    )`);
  }

  const whereSql = `WHERE ${where.join(" AND ")}`;
  const fromSql = `
    FROM registros_acceso ra
    INNER JOIN personas p ON ra.persona_id = p.id
    LEFT JOIN servicios s ON ra.servicio_id = s.id
  `;

  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const size = Math.min(200, Math.max(1, parseInt(pageSize, 10) || 50));
  const offset = (pageNum - 1) * size;

  const [countResult, rowsResult] = await Promise.all([
    query(`SELECT COUNT(*)::int AS total ${fromSql} ${whereSql}`, params),
    query(
      `
      SELECT
        ra.id,
        TO_CHAR(ra.fecha, 'YYYY-MM-DD HH24:MI') as fecha,
        ra.persona_id,
        ra.servicio_id,
        ra.inscripcion_id,
        ra.detalle,
        ra.estado,
        ra.sucursal_id,
        ra.usuario_registro_id,
        ra.tipo_persona,
        p.nombres as persona_nombres,
        p.apellidos as persona_apellidos,
        p.ci as persona_ci,
        s.nombre as servicio_nombre
      ${fromSql}
      ${whereSql}
      ORDER BY ra.fecha DESC, ra.id DESC
      LIMIT ${size} OFFSET ${offset}
      `,
      params
    ),
  ]);

  const total = countResult.rows[0]?.total || 0;
  return {
    logs: rowsResult.rows,
    pagination: {
      page: pageNum,
      pageSize: size,
      total,
      totalPages: Math.max(1, Math.ceil(total / size)),
    },
  };
};

// ============================================
// SEARCH MEMBERS
// ============================================
exports.searchMembers = async (searchTerm, typeFilter = "all", branchId) => {
  const normalizedSearch = (searchTerm || "").trim().replace(/\s+/g, " ");
  const searchParam = `%${normalizedSearch}%`;

  const results = [];

  const filtrarPorSucursal =
    branchId !== null &&
    branchId !== undefined &&
    !Number.isNaN(Number(branchId));

  const buildPersonSearchWhere = (alias = "p", paramIndex = 1) => `
    (
      unaccent(LOWER(REGEXP_REPLACE(TRIM(${alias}.nombres), '\\s+', ' ', 'g'))) 
        ILIKE unaccent(LOWER($${paramIndex}))
      OR unaccent(LOWER(REGEXP_REPLACE(TRIM(${alias}.apellidos), '\\s+', ' ', 'g'))) 
        ILIKE unaccent(LOWER($${paramIndex}))
      OR TRIM(${alias}.ci) ILIKE $${paramIndex}
      OR unaccent(LOWER(
        REGEXP_REPLACE(
          TRIM(CONCAT(
            REGEXP_REPLACE(TRIM(${alias}.nombres), '\\s+', ' ', 'g'),
            ' ',
            REGEXP_REPLACE(TRIM(${alias}.apellidos), '\\s+', ' ', 'g')
          )),
          '\\s+', ' ', 'g'
        )
      )) ILIKE unaccent(LOWER($${paramIndex}))
      OR unaccent(LOWER(
        REGEXP_REPLACE(
          TRIM(CONCAT(
            REGEXP_REPLACE(TRIM(${alias}.apellidos), '\\s+', ' ', 'g'),
            ' ',
            REGEXP_REPLACE(TRIM(${alias}.nombres), '\\s+', ' ', 'g')
          )),
          '\\s+', ' ', 'g'
        )
      )) ILIKE unaccent(LOWER($${paramIndex}))
    )
  `;

  let consultaClientes = null;
  let consultaEmpleados = null;

  // ============================================
  // CLIENTES
  // ============================================
  if (typeFilter === "all" || typeFilter === "cliente") {
    const clientParams = [searchParam];
    let branchFilterIn = "";

    if (filtrarPorSucursal) {
      clientParams.push(Number(branchId));
      branchFilterIn = `AND (i.sucursal_id = $2 OR s.multisucursal = TRUE)`;
    }

    let clientSql = `
      WITH inscripciones_calculadas AS (
        SELECT 
          i.id as idinscripcion,
          i.persona_id,
          i.servicio_id,
          i.ingresos_disponibles,
          i.fecha_inicio::text as fecha_inicio,
          i.fecha_vencimiento::text as fecha_vencimiento,
          i.estado,
          i.estado_inscripcion,
          i.sucursal_id,
          s.nombre as nombre_servicio,
          s.multisucursal,
          s.numero_ingresos as servicio_ingresos_ilimitados,
          COALESCE(ts.nombre, 'general') as tipo_servicio,
          CASE WHEN i.estado_inscripcion = 'activo' THEN true ELSE false END as es_activa
        FROM inscripciones i
        INNER JOIN servicios s ON i.servicio_id = s.id
        LEFT JOIN tipos_servicio ts ON s.tipo_servicio_id = ts.id
        WHERE i.estado = 1
        ${branchFilterIn}
      ),
      candidatas AS (
        SELECT 
          ic.*,
          ROW_NUMBER() OVER (
            PARTITION BY ic.persona_id, ic.tipo_servicio
            ORDER BY 
              CASE WHEN ic.es_activa THEN 0 ELSE 1 END,
              ic.fecha_vencimiento DESC,
              ic.idinscripcion DESC
          ) as rn_por_tipo
        FROM inscripciones_calculadas ic
      )
      SELECT 
        p.id as idpersona,
        p.nombres,
        p.apellidos,
        p.ci,
        p.telefono,
        p.fecha_nacimiento,
        'cliente' as tipo,
        COALESCE(
          json_agg(
            json_build_object(
              'idinscripcion', c.idinscripcion,
              'idservicio', c.servicio_id,
              'nombre_servicio', c.nombre_servicio,
              'ingresos_disponibles', c.ingresos_disponibles,
              'fecha_inicio', c.fecha_inicio,
              'fecha_vencimiento', c.fecha_vencimiento,
              'estado', c.estado,
              'estado_inscripcion', c.estado_inscripcion,
              'sucursal_id', c.sucursal_id,
              'multisucursal', c.multisucursal,
              'tipo_servicio', c.tipo_servicio,
              'servicio_ingresos_ilimitados', (c.servicio_ingresos_ilimitados IS NULL)
            ) ORDER BY 
              CASE WHEN c.es_activa THEN 0 ELSE 1 END,
              c.tipo_servicio ASC,
              c.fecha_vencimiento DESC
          ) FILTER (WHERE c.idinscripcion IS NOT NULL AND c.rn_por_tipo = 1),
          '[]'
        ) as servicios
      FROM personas p
      LEFT JOIN candidatas c ON p.id = c.persona_id AND c.rn_por_tipo = 1
      WHERE ${buildPersonSearchWhere("p", 1)}
    `;

    if (typeFilter === "all") {
      clientSql += ` AND NOT EXISTS (SELECT 1 FROM empleados e WHERE e.persona_id = p.id)`;
    }

    clientSql += ` GROUP BY p.id`;

    // Se lanza ya y se espera al final, junto con la de empleados
    consultaClientes = query(clientSql, clientParams);
  }

  // ============================================
  // EMPLEADOS
  // ============================================
  if (typeFilter === "all" || typeFilter === "empleado") {
    const employeeParams = [searchParam];
    let branchCond = "";

    if (filtrarPorSucursal) {
      employeeParams.push(Number(branchId));
      branchCond = `AND (e.sucursal_id = $2 OR e.rol IN ('admin', 'limpieza'))`;
    }

    let employeeSql = `
      SELECT 
        p.id as idpersona,
        p.nombres,
        p.apellidos,
        p.ci,
        p.telefono,
        p.fecha_nacimiento,
        'empleado' as tipo,
        json_build_object(
          'idempleado', e.id,
          'rol', e.rol,
          'sucursal_id', e.sucursal_id,
          'estado', e.estado,
          'trabaja_hoy', CASE
            WHEN e.rol = 'admin' THEN true
            ELSE EXISTS (
              SELECT 1 FROM horarios_empleado he
              WHERE he.empleado_id = e.id
                AND he.dia_semana = EXTRACT(ISODOW FROM TIMEZONE('America/La_Paz', NOW()))::int
            )
          END,
          'ultimo_registro_entrada', (
            SELECT MAX(ra.fecha) 
            FROM registros_acceso ra 
            WHERE ra.persona_id = p.id 
            AND ra.tipo_persona = 'empleado' 
            AND ra.detalle LIKE '%Entrada%'
            ${filtrarPorSucursal ? "AND ra.sucursal_id = $2" : ""}
          ),
          'ultimo_registro_salida', (
            SELECT MAX(ra.fecha) 
            FROM registros_acceso ra 
            WHERE ra.persona_id = p.id 
            AND ra.tipo_persona = 'empleado' 
            AND ra.detalle LIKE '%Salida%'
            ${filtrarPorSucursal ? "AND ra.sucursal_id = $2" : ""}
          ),
          'estado_actual', CASE 
            WHEN EXISTS (
              SELECT 1 FROM registros_acceso ra 
              WHERE ra.persona_id = p.id 
              AND ra.tipo_persona = 'empleado' 
              AND ra.estado = 'exitoso'
              AND ra.detalle LIKE 'Entrada%'
              AND ra.fecha::date = TIMEZONE('America/La_Paz', NOW())::date
              ${filtrarPorSucursal ? "AND ra.sucursal_id = $2" : ""}
              AND NOT EXISTS (
                SELECT 1 FROM registros_acceso ra2
                WHERE ra2.persona_id = p.id
                  AND ra2.tipo_persona = 'empleado'
                  AND ra2.estado = 'exitoso'
                  AND ra2.detalle LIKE 'Salida%'
                  AND ra2.fecha > ra.fecha
                  AND ra2.fecha::date = TIMEZONE('America/La_Paz', NOW())::date
                  ${filtrarPorSucursal ? "AND ra2.sucursal_id = $2" : ""}
              )
            ) THEN 'in' 
            ELSE 'out' 
          END
        ) as empleado_info
      FROM personas p
      INNER JOIN empleados e ON p.id = e.persona_id
      WHERE ${buildPersonSearchWhere("p", 1)}
      ${branchCond}
    `;

    consultaEmpleados = query(employeeSql, employeeParams);
  }

  // Clientes y empleados se buscan a la vez (antes uno después del otro)
  const [clientResult, employeeResult] = await Promise.all([
    consultaClientes,
    consultaEmpleados,
  ]);
  if (clientResult) results.push(...clientResult.rows);
  if (employeeResult) results.push(...employeeResult.rows);

  return results;
};

// ============================================
// MULTISUCURSAL HELPER
// ============================================
const getLatestMultisucursalInscriptions = async (
  personId,
  serviceId,
  fechaInicio,
  fechaVencimiento
) => {
  const result = await query(
    `
    WITH ranked_inscriptions AS (
      SELECT 
        i.id, 
        i.sucursal_id, 
        i.ingresos_disponibles,
        ROW_NUMBER() OVER (PARTITION BY i.sucursal_id ORDER BY i.fecha_inicio DESC, i.id DESC) as rn
      FROM inscripciones i
      INNER JOIN servicios s ON i.servicio_id = s.id
      WHERE i.persona_id = $1 
      AND i.servicio_id = $2
      AND i.fecha_inicio = $3
      AND i.fecha_vencimiento = $4
      AND i.estado = 1
      AND s.multisucursal = true
    )
    SELECT id, sucursal_id, ingresos_disponibles
    FROM ranked_inscriptions
    WHERE rn = 1
    ORDER BY id DESC
    `,
    [personId, serviceId, fechaInicio, fechaVencimiento]
  );

  return result.rows;
};

// ============================================
// CHECK PAGOS PENDIENTES
// ============================================
const checkPagosPendientes = async (personId) => {
  try {
    const result = await query(
      `
      SELECT 
        pp.monto_pendiente,
        pp.monto_total,
        s.nombre as servicio_nombre
      FROM pagos_pendientes pp
      INNER JOIN ventas_servicios vs ON pp.venta_servicio_id = vs.id
      INNER JOIN detalle_venta_servicios dvs ON vs.id = dvs.venta_servicio_id
      INNER JOIN inscripciones i ON dvs.inscripcion_id = i.id
      INNER JOIN servicios s ON i.servicio_id = s.id
      WHERE pp.persona_id = $1 
      AND pp.estado = 'pendiente'
      AND pp.monto_pendiente > 0
      ORDER BY pp.fecha_inscripcion DESC
      LIMIT 1
      `,
      [personId]
    );

    if (result.rows.length === 0) return null;

    const pago = result.rows[0];

    return {
      monto_pendiente: parseFloat(pago.monto_pendiente),
      monto_total: parseFloat(pago.monto_total),
      servicio_nombre: pago.servicio_nombre,
    };
  } catch (error) {
    console.error("Error en checkPagosPendientes:", error);
    return null;
  }
};

// ============================================
// CHECK: YA INGRESÓ HOY (por inscripción)
// ============================================
const checkYaIngresóHoy = async (inscripcionId) => {
  const result = await query(
    `
    SELECT 
      ra.id,
      ra.sucursal_id,
      s.nombre AS sucursal_nombre,
      TO_CHAR(ra.fecha, 'HH24:MI') AS hora_ingreso
    FROM registros_acceso ra
    INNER JOIN sucursales s ON ra.sucursal_id = s.id
    WHERE ra.inscripcion_id = $1
      AND ra.tipo_persona = 'cliente'
      AND ra.estado = 'exitoso'
      AND ra.fecha::date = TIMEZONE('America/La_Paz', NOW())::date
    ORDER BY ra.fecha DESC
    LIMIT 1
    `,
    [inscripcionId]
  );

  if (result.rows.length === 0) return null;
  return result.rows[0];
};

// ============================================
// REGISTER CLIENT ACCESS
// ============================================
exports.registerClientAccess = async (
  personId,
  serviceId,
  branchId,
  userId
) => {
  // Lo que no depende de nada se consulta a la vez (antes era una consulta
  // tras otra, ~170 ms cada una): la inscripción, si ya ingresó hoy, los
  // horarios del servicio y si tiene deudas.
  const pagoPendientePromesa = checkPagosPendientes(personId);
  const horariosPromesa = query(
    `SELECT
       dia_semana,
       TO_CHAR(hora_inicio, 'HH24:MI:SS') as hora_inicio,
       TO_CHAR(hora_fin, 'HH24:MI:SS') as hora_fin
     FROM horarios_servicio
     WHERE servicio_id = (SELECT servicio_id FROM inscripciones WHERE id = $1)`,
    [serviceId]
  )
    .then((r) => r.rows)
    .catch(() => null);
  const ingresoPrevioPromesa = checkYaIngresóHoy(serviceId);

  const inscripcionPromesa = query(
    `
    SELECT
      i.*,
      s.id as servicio_real_id,
      s.nombre as servicio_nombre, 
      s.multisucursal,
      s.numero_ingresos as servicio_ingresos_ilimitados,
      p.nombres AS persona_nombres,
      p.apellidos AS persona_apellidos,
      p.ci AS persona_ci
    FROM inscripciones i
    INNER JOIN servicios s ON i.servicio_id = s.id
    INNER JOIN personas p ON i.persona_id = p.id
    WHERE i.persona_id = $1 AND i.id = $2
    AND (i.sucursal_id = $3 OR s.multisucursal = TRUE)
  `,
    [personId, serviceId, branchId]
  );

  const [client, ingresoPrevioHoy, horariosServicio] = await Promise.all([
    inscripcionPromesa,
    ingresoPrevioPromesa,
    horariosPromesa,
  ]);

  const insertLogAndReturn = async ({
    inscripcionId,
    servicioId,
    detalle,
    estado,
  }) => {
    const logInsert = await query(
      `
      INSERT INTO registros_acceso 
      (persona_id, servicio_id, inscripcion_id, detalle, estado, sucursal_id, usuario_registro_id, fecha, tipo_persona)
      VALUES ($1, $2, $3, $4, $5, $6, $7, TIMEZONE('America/La_Paz', NOW()), 'cliente')
      RETURNING id, TO_CHAR(fecha, 'YYYY-MM-DD HH24:MI') as fecha
      `,
      [
        personId,
        servicioId,
        inscripcionId,
        detalle,
        estado,
        branchId,
        userId,
      ]
    );

    return {
      id: logInsert.rows[0].id.toString(),
      timestamp: logInsert.rows[0].fecha,
      memberName: "",
      memberType: "client",
      detail: detalle,
      status: estado === "exitoso" ? "success" : "denied",
      ci: undefined,
    };
  };

  if (client.rows.length === 0) {
    const servicioInfo = await query(
      `SELECT s.nombre 
       FROM servicios s
       INNER JOIN inscripciones i ON i.servicio_id = s.id
       WHERE i.id = $1`,
      [serviceId]
    );
    const nombreServicio = servicioInfo.rows[0]?.nombre || "Desconocido";
    const detalle = `Acceso denegado - Inscripción no válida para esta sucursal (${nombreServicio})`;

    const log = await insertLogAndReturn({
      inscripcionId: serviceId,
      servicioId: servicioInfo.rows[0] ? serviceId : null,
      detalle,
      estado: "denegado",
    });

    return {
      success: false,
      message: "Inscripción no encontrada o no válida para esta sucursal",
      log,
    };
  }

  const inscription = client.rows[0];
  const inscripcionId = inscription.id;

  const memberName = `${inscription.persona_nombres} ${inscription.persona_apellidos}`;
  const memberCi = inscription.persona_ci;

  const isUnlimitedService = inscription.servicio_ingresos_ilimitados === null;

  if (inscription.estado_inscripcion !== "activo") {
    const motivo =
      inscription.fecha_vencimiento &&
      inscription.fecha_vencimiento.toISOString().slice(0, 10) <
        new Date().toISOString().slice(0, 10)
        ? `Servicio ${inscription.servicio_nombre} vencido`
        : `Servicio ${inscription.servicio_nombre} sin ingresos disponibles o inactivo`;

    const detalle = `Acceso denegado - ${motivo}`;
    const log = await insertLogAndReturn({
      inscripcionId,
      servicioId: inscription.servicio_real_id,
      detalle,
      estado: "denegado",
    });
    log.memberName = memberName;
    log.ci = memberCi;

    return {
      success: false,
      message: motivo,
      log,
    };
  }

  if (!isUnlimitedService) {
    const ingresoPrevio = ingresoPrevioHoy;

    if (ingresoPrevio) {
      const motivo = `Ya se ingresó una vez hoy a ${ingresoPrevio.sucursal_nombre} con esta inscripción`;
      const detalle = `Acceso denegado - ${motivo}`;

      const log = await insertLogAndReturn({
        inscripcionId,
        servicioId: inscription.servicio_real_id,
        detalle,
        estado: "denegado",
      });
      log.memberName = memberName;
      log.ci = memberCi;

      return {
        success: false,
        message: motivo,
        log,
      };
    }
  }

  // Hora de La Paz calculada aquí (antes era otra consulta a la base)
  const ahora = ahoraLaPaz();

  const validacionHorario = await validarHorarioServicio(
    inscription.servicio_real_id,
    ahora,
    horariosServicio
  );

  if (!validacionHorario.valid) {
    const detalle = `Acceso denegado - ${validacionHorario.reason} (Servicio: ${inscription.servicio_nombre})`;

    const log = await insertLogAndReturn({
      inscripcionId,
      servicioId: inscription.servicio_real_id,
      detalle,
      estado: "denegado",
    });
    log.memberName = memberName;
    log.ci = memberCi;

    return {
      success: false,
      message: validacionHorario.reason,
      log,
    };
  }

  let remainingVisits = 0;
  let latestMultisucursalInscriptions = [];

  if (!isUnlimitedService) {
    // Descontar el ingreso, leer lo que queda y desactivar si llegó a 0 en
    // UNA sola consulta (antes eran 3, más una por cada sucursal).
    // Multisucursal: se descuenta en la última inscripción de cada sucursal.
    const descuento = inscription.multisucursal
      ? await query(
          `
          WITH ranked_inscriptions AS (
            SELECT
              i.id,
              ROW_NUMBER() OVER (PARTITION BY i.sucursal_id ORDER BY i.fecha_inicio DESC, i.id DESC) as rn
            FROM inscripciones i
            INNER JOIN servicios s ON i.servicio_id = s.id
            WHERE i.persona_id = $1
            AND i.servicio_id = $2
            AND i.fecha_inicio = $3
            AND i.fecha_vencimiento = $4
            AND i.estado = 1
            AND s.multisucursal = true
          )
          UPDATE inscripciones
          SET ingresos_disponibles = ingresos_disponibles - 1,
              estado_inscripcion = CASE
                WHEN id = $5 AND ingresos_disponibles - 1 <= 0 THEN 'inactivo'
                ELSE estado_inscripcion
              END
          WHERE id IN (SELECT id FROM ranked_inscriptions WHERE rn = 1)
          RETURNING id, sucursal_id, ingresos_disponibles
          `,
          [
            personId,
            inscription.servicio_real_id,
            inscription.fecha_inicio,
            inscription.fecha_vencimiento,
            serviceId,
          ]
        )
      : await query(
          `
          UPDATE inscripciones
          SET ingresos_disponibles = ingresos_disponibles - 1,
              estado_inscripcion = CASE
                WHEN ingresos_disponibles - 1 <= 0 THEN 'inactivo'
                ELSE estado_inscripcion
              END
          WHERE id = $1
          RETURNING id, sucursal_id, ingresos_disponibles
          `,
          [serviceId]
        );

    if (inscription.multisucursal) {
      latestMultisucursalInscriptions = descuento.rows;
    }

    const propia = descuento.rows.find((r) => Number(r.id) === Number(serviceId));
    if (propia) {
      remainingVisits = propia.ingresos_disponibles || 0;
    } else {
      // No debería pasar: la inscripción usada no estaba entre las últimas
      const r = await query(
        `UPDATE inscripciones
         SET estado_inscripcion = CASE
               WHEN COALESCE(ingresos_disponibles, 0) <= 0 THEN 'inactivo'
               ELSE estado_inscripcion
             END
         WHERE id = $1
         RETURNING ingresos_disponibles`,
        [serviceId]
      );
      remainingVisits = r.rows[0]?.ingresos_disponibles || 0;
    }
  }

  const detailMessage = isUnlimitedService
    ? `Acceso exitoso - ${inscription.servicio_nombre} (Ingresos ilimitados)`
    : `Acceso exitoso - ${inscription.servicio_nombre} (Visitas restantes: ${remainingVisits})`;

  const log = await insertLogAndReturn({
    inscripcionId,
    servicioId: inscription.servicio_real_id,
    detalle: detailMessage,
    estado: "exitoso",
  });
  log.memberName = memberName;
  log.ci = memberCi;

  const pagoPendiente = await pagoPendientePromesa;

  return {
    success: true,
    message: `Acceso registrado para ${inscription.servicio_nombre}`,
    remainingVisits: isUnlimitedService ? null : remainingVisits,
    isMultisucursal: inscription.multisucursal,
    updatedInscriptionsCount: inscription.multisucursal
      ? latestMultisucursalInscriptions.length
      : 1,
    tieneDeuda: pagoPendiente !== null,
    deudaInfo: pagoPendiente
      ? {
          montoPendiente: pagoPendiente.monto_pendiente,
          montoTotal: pagoPendiente.monto_total,
          servicioNombre: pagoPendiente.servicio_nombre,
        }
      : null,
    log,
  };
};

// ============================================
// HELPER: EMPLOYEE SCHEDULE (según rol y día)
// ============================================
const getEmployeeScheduleForToday = async (employeeId) => {
  const employeeResult = await query(
    `SELECT rol FROM empleados WHERE id = $1`,
    [employeeId]
  );

  if (employeeResult.rows.length === 0) {
    throw new Error("Empleado no encontrado");
  }

  const rol = employeeResult.rows[0].rol;

  if (!rolRequiereHorario(rol)) {
    return null;
  }

  const dayResult = await query(
    `SELECT EXTRACT(ISODOW FROM TIMEZONE('America/La_Paz', NOW()))::int as dia`
  );
  const diaSemanaActual = dayResult.rows[0].dia;

  const horarioResult = await query(
    `SELECT hora_ingreso, hora_salida
     FROM horarios_empleado
     WHERE empleado_id = $1 AND dia_semana = $2`,
    [employeeId, diaSemanaActual]
  );

  if (horarioResult.rows.length > 0) {
    return horarioResult.rows[0];
  }

  return {
    noTrabajaHoy: true,
    diaSemanaActual,
    rol,
  };
};

// ============================================
// HELPER: ESTADO ACTUAL DEL EMPLEADO (por persona) - HOY
// ============================================
const getEmployeeEstadoHoy = async (personaId) => {
  const result = await query(
    `
    SELECT 
      ra.detalle,
      ra.fecha
    FROM registros_acceso ra
    WHERE ra.persona_id = $1
      AND ra.tipo_persona = 'empleado'
      AND ra.estado = 'exitoso'
      AND ra.fecha::date = TIMEZONE('America/La_Paz', NOW())::date
      AND (ra.detalle LIKE 'Entrada%' OR ra.detalle LIKE 'Salida%')
    ORDER BY ra.fecha DESC
    LIMIT 1
    `,
    [personaId]
  );

  if (result.rows.length === 0) {
    return { estado: "out", ultimoDetalle: null };
  }

  const ultimo = result.rows[0];
  const esEntrada = ultimo.detalle.startsWith("Entrada");

  return {
    estado: esEntrada ? "in" : "out",
    ultimoDetalle: ultimo.detalle,
  };
};

// ============================================
// HELPER: BUSCAR ENTRADA HUÉRFANA DE DÍAS ANTERIORES
// ============================================
const getEntradaHuerfanaAnterior = async (personaId, employeeId) => {
  const result = await query(
    `
    SELECT 
      ra.id,
      ra.fecha::date::text as fecha_dia,
      ra.detalle,
      ra.sucursal_id,
      ra.usuario_registro_id
    FROM registros_acceso ra
    WHERE ra.persona_id = $1
      AND ra.tipo_persona = 'empleado'
      AND ra.estado = 'exitoso'
      AND ra.detalle LIKE 'Entrada%'
      AND ra.fecha::date < TIMEZONE('America/La_Paz', NOW())::date
      AND NOT EXISTS (
        SELECT 1 FROM registros_acceso ra2
        WHERE ra2.persona_id = ra.persona_id
          AND ra2.tipo_persona = 'empleado'
          AND ra2.estado = 'exitoso'
          AND ra2.detalle LIKE 'Salida%'
          AND ra2.fecha > ra.fecha
          AND ra2.fecha::date <= TIMEZONE('America/La_Paz', NOW())::date
      )
    ORDER BY ra.fecha DESC
    LIMIT 1
    `,
    [personaId]
  );

  if (result.rows.length === 0) return null;

  const entrada = result.rows[0];

  const diaSemana = await query(
    `SELECT EXTRACT(ISODOW FROM $1::date)::int as dia`,
    [entrada.fecha_dia]
  );
  const diaNum = diaSemana.rows[0].dia;

  const teniaHorario = await query(
    `SELECT 1 FROM horarios_empleado 
     WHERE empleado_id = $1 AND dia_semana = $2
     LIMIT 1`,
    [employeeId, diaNum]
  );

  return {
    ...entrada,
    diaSemana: diaNum,
    nombreDia: NOMBRES_DIAS[diaNum],
    eraDiaLaboral: teniaHorario.rows.length > 0,
  };
};

// ============================================
// HELPER: CERRAR ENTRADA HUÉRFANA COMO "SIN MARCAR"
// ============================================
const cerrarEntradaHuerfana = async ({
  personaId,
  branchId,
  userId,
  entrada,
}) => {
  const detalle = `Salida: Sin Marcar (${entrada.nombreDia} - olvidó registrar salida)`;

  await query(
    `
    INSERT INTO registros_acceso 
    (persona_id, detalle, estado, sucursal_id, usuario_registro_id, fecha, tipo_persona)
    VALUES (
      $1, 
      $2, 
      'exitoso', 
      $3, 
      $4, 
      (($5::date) + TIMEZONE('America/La_Paz', NOW())::time),
      'empleado'
    )
    `,
    [
      personaId,
      detalle,
      branchId || entrada.sucursal_id,
      userId || entrada.usuario_registro_id,
      entrada.fecha_dia,
    ]
  );

  return detalle;
};

// ============================================
// HELPER: registra log de acceso denegado de empleado
// ============================================
const registrarAccesoDenegadoEmpleado = async ({
  personaId,
  branchId,
  userId,
  motivo,
  rol,
}) => {
  const detalle = `Acceso denegado - ${motivo} (rol: ${rol})`;

  await query(
    `
    INSERT INTO registros_acceso
    (persona_id, detalle, estado, sucursal_id, usuario_registro_id, fecha, tipo_persona)
    VALUES ($1, $2, $3, $4, $5, TIMEZONE('America/La_Paz', NOW()), 'empleado')
    `,
    [personaId, detalle, "denegado", branchId, userId]
  );

  return detalle;
};

// ============================================
// REGISTER EMPLOYEE CHECK-IN
// ============================================
exports.registerEmployeeCheckIn = async (employeeId, branchId, userId) => {
  const employee = await query(
    `
    SELECT e.*, p.nombres, p.apellidos, p.ci, p.estado AS persona_estado
    FROM empleados e
    INNER JOIN personas p ON e.persona_id = p.id
    WHERE e.id = $1
    `,
    [employeeId]
  );

  if (employee.rows.length === 0) {
    throw new Error("Empleado no encontrado");
  }

  const emp = employee.rows[0];

  const { estado } = await getEmployeeEstadoHoy(emp.persona_id);

  if (estado === "in") {
    throw new Error(
      "El empleado ya tiene una entrada registrada hoy sin salida. Debe registrar su salida antes de volver a ingresar."
    );
  }

  const rol = emp.rol;
  const requiereHorario = rolRequiereHorario(rol);

  // Si hay entrada huérfana de días anteriores, cerrarla ANTES de registrar la entrada de hoy
  let entradaHuerfanaCerrada = null;

  if (requiereHorario) {
    const entradaHuerfana = await getEntradaHuerfanaAnterior(
      emp.persona_id,
      employeeId
    );

    if (entradaHuerfana && entradaHuerfana.eraDiaLaboral) {
      await cerrarEntradaHuerfana({
        personaId: emp.persona_id,
        branchId,
        userId,
        entrada: entradaHuerfana,
      });
      entradaHuerfanaCerrada = entradaHuerfana;
    }
  }

  if (!requiereHorario) {
    const currentTimeResult = await query(
      `SELECT TO_CHAR(TIMEZONE('America/La_Paz', NOW()), 'HH24:MI') as hora_actual`
    );
    const horaActual = currentTimeResult.rows[0].hora_actual;
    const detail = `Entrada: ${horaActual}`;

    await query(
      `
      INSERT INTO registros_acceso 
      (persona_id, detalle, estado, sucursal_id, usuario_registro_id, fecha, tipo_persona)
      VALUES ($1, $2, $3, $4, $5, TIMEZONE('America/La_Paz', NOW()), 'empleado')
      `,
      [emp.persona_id, detail, "exitoso", branchId, userId]
    );

    return {
      success: true,
      message: entradaHuerfanaCerrada
        ? `Se cerró la entrada del ${entradaHuerfanaCerrada.nombreDia} como "Sin Marcar". ${detail}`
        : detail,
      isLate: false,
      minutes: 0,
      rol,
    };
  }

  const horario = await getEmployeeScheduleForToday(employeeId);

  if (horario && horario.noTrabajaHoy) {
    const motivo = `Hoy no trabaja (${NOMBRES_DIAS[horario.diaSemanaActual]})`;

    const detalle = await registrarAccesoDenegadoEmpleado({
      personaId: emp.persona_id,
      branchId,
      userId,
      motivo,
      rol,
    });

    return {
      success: false,
      message: motivo,
      isLate: false,
      minutes: 0,
      rol,
      denied: true,
      log: {
        id: null,
        timestamp: new Date().toISOString(),
        memberName: `${emp.nombres} ${emp.apellidos}`.trim(),
        memberType: "employee",
        detail: detalle,
        status: "denied",
        ci: emp.ci,
      },
    };
  }

  // Hora de La Paz calculada aquí (antes era una consulta a la base)
  const horaActualBolivia = ahoraLaPaz();

  const [shiftHours, shiftMinutes, shiftSeconds] = horario.hora_ingreso
    .split(":")
    .map(Number);

  const horaIngresoHoy = new Date(horaActualBolivia);
  horaIngresoHoy.setHours(shiftHours, shiftMinutes, shiftSeconds || 0, 0);

  const diffMs = horaActualBolivia - horaIngresoHoy;
  const diffMinutes = Math.floor(diffMs / (1000 * 60));

  let detail;
  let isLate = false;
  let minutes = 0;

  if (diffMinutes > 0) {
    isLate = true;
    minutes = diffMinutes;
    detail = `Entrada: ${diffMinutes} minuto${diffMinutes !== 1 ? "s" : ""} tarde`;
  } else {
    detail = `Entrada: A tiempo`;
  }

  await query(
    `
    INSERT INTO registros_acceso 
    (persona_id, detalle, estado, sucursal_id, usuario_registro_id, fecha, tipo_persona)
    VALUES ($1, $2, $3, $4, $5, TIMEZONE('America/La_Paz', NOW()), 'empleado')
    `,
    [emp.persona_id, detail, "exitoso", branchId, userId]
  );

  return {
    success: true,
    message: entradaHuerfanaCerrada
      ? `Se cerró la entrada del ${entradaHuerfanaCerrada.nombreDia} como "Sin Marcar". ${detail}`
      : detail,
    isLate,
    minutes,
    rol,
  };
};

// ============================================
// REGISTER EMPLOYEE CHECK-OUT
// ============================================
exports.registerEmployeeCheckOut = async (employeeId, branchId, userId) => {
  const employee = await query(
    `
    SELECT e.*, p.nombres, p.apellidos, p.ci, p.estado AS persona_estado
    FROM empleados e
    INNER JOIN personas p ON e.persona_id = p.id
    WHERE e.id = $1
    `,
    [employeeId]
  );

  if (employee.rows.length === 0) {
    throw new Error("Empleado no encontrado");
  }

  const emp = employee.rows[0];

  const rol = emp.rol;
  const requiereHorario = rolRequiereHorario(rol);

  const { estado } = await getEmployeeEstadoHoy(emp.persona_id);

  if (estado !== "in") {
    throw new Error(
      "El empleado no tiene una entrada registrada hoy. Debe registrar su entrada primero."
    );
  }

  if (!requiereHorario) {
    const currentTimeResult = await query(
      `SELECT TO_CHAR(TIMEZONE('America/La_Paz', NOW()), 'HH24:MI') as hora_actual`
    );
    const horaActual = currentTimeResult.rows[0].hora_actual;
    const detail = `Salida: ${horaActual}`;

    await query(
      `
      INSERT INTO registros_acceso 
      (persona_id, detalle, estado, sucursal_id, usuario_registro_id, fecha, tipo_persona)
      VALUES ($1, $2, $3, $4, $5, TIMEZONE('America/La_Paz', NOW()), 'empleado')
      `,
      [emp.persona_id, detail, "exitoso", branchId, userId]
    );

    return {
      success: true,
      message: detail,
      isEarly: false,
      minutes: 0,
      rol,
    };
  }

  const horario = await getEmployeeScheduleForToday(employeeId);

  if (horario && horario.noTrabajaHoy) {
    const motivo = `Hoy no trabaja (${NOMBRES_DIAS[horario.diaSemanaActual]})`;

    const detalle = await registrarAccesoDenegadoEmpleado({
      personaId: emp.persona_id,
      branchId,
      userId,
      motivo,
      rol,
    });

    return {
      success: false,
      message: motivo,
      isEarly: false,
      minutes: 0,
      rol,
      denied: true,
      log: {
        id: null,
        timestamp: new Date().toISOString(),
        memberName: `${emp.nombres} ${emp.apellidos}`.trim(),
        memberType: "employee",
        detail: detalle,
        status: "denied",
        ci: emp.ci,
      },
    };
  }

  // Hora de La Paz calculada aquí (antes era una consulta a la base)
  const horaActualBolivia = ahoraLaPaz();

  const [shiftHours, shiftMinutes, shiftSeconds] = horario.hora_salida
    .split(":")
    .map(Number);

  const horaSalidaHoy = new Date(horaActualBolivia);
  horaSalidaHoy.setHours(shiftHours, shiftMinutes, shiftSeconds || 0, 0);

  const diffMs = horaSalidaHoy - horaActualBolivia;
  const diffMinutes = Math.floor(diffMs / (1000 * 60));

  let detail;
  let isEarly = false;
  let minutes = 0;

  if (diffMinutes > 0) {
    isEarly = true;
    minutes = diffMinutes;
    detail = `Salida: ${diffMinutes} minuto${diffMinutes !== 1 ? "s" : ""} antes`;
  } else {
    detail = `Salida: A tiempo`;
  }

  await query(
    `
    INSERT INTO registros_acceso 
    (persona_id, detalle, estado, sucursal_id, usuario_registro_id, fecha, tipo_persona)
    VALUES ($1, $2, $3, $4, $5, TIMEZONE('America/La_Paz', NOW()), 'empleado')
    `,
    [emp.persona_id, detail, "exitoso", branchId, userId]
  );

  return {
    success: true,
    message: detail,
    isEarly,
    minutes,
    rol,
  };
};

// ============================================
// REGISTER ACCESS DENIED (cliente sin inscripción)
// ============================================
exports.registerAccessDeniedNoActiveSubscription = async (
  personId,
  branchId,
  userId,
  memberName
) => {
  await query(
    `
    INSERT INTO registros_acceso 
    (persona_id, detalle, estado, sucursal_id, usuario_registro_id, fecha, tipo_persona)
    VALUES ($1, $2, $3, $4, $5, TIMEZONE('America/La_Paz', NOW()), 'cliente')
  `,
    [
      personId,
      `Acceso denegado - Sin inscripción activa`,
      "denegado",
      branchId,
      userId,
    ]
  );

  return {
    success: false,
    message: `${memberName} no tiene inscripciones activas`,
  };
};

// ============================================
// HELPER: normaliza CI quitando espacios, guiones y extensión
// ============================================
const normalizeCI = (ci) => {
  if (!ci) return "";
  const base = String(ci)
    .trim()
    .split("-")[0]
    .replace(/[\s.\-]/g, "")
    .replace(/^0+/, "");
  return base;
};

// ============================================
// REGISTER ACCESS BY FINGERPRINT (flujo automático)
// ============================================
exports.registerAccessByFingerprint = async (ci, branchId, userId) => {
  const rawCi = (ci || "").trim();
  const normalizedCi = normalizeCI(rawCi);

  if (!normalizedCi) {
    throw new Error("CI requerido");
  }

  console.log(
    `🔍 [FINGERPRINT] CI recibido: "${rawCi}" → normalizado: "${normalizedCi}"`
  );

  // 1. Buscar persona por CI con match tolerante y fallback por sufijo
  let personaResult = await query(
    `SELECT id, nombres, apellidos, ci
     FROM personas
     WHERE (
         TRIM(ci) = $1
         OR REGEXP_REPLACE(TRIM(ci), '[\\s.\\-]', '', 'g') = $2
       )
     LIMIT 1`,
    [rawCi, normalizedCi]
  );

  if (personaResult.rows.length === 0 && normalizedCi.length >= 6) {
    const suffix = normalizedCi.slice(-8);
    personaResult = await query(
      `SELECT id, nombres, apellidos, ci
       FROM personas
       WHERE REGEXP_REPLACE(TRIM(ci), '[\\s.\\-]', '', 'g') LIKE $1
       LIMIT 1`,
      [`%${suffix}`]
    );

    if (personaResult.rows.length > 0) {
      console.log(
        `⚠️ [FINGERPRINT] Match por sufijo: "${rawCi}" → persona CI "${personaResult.rows[0].ci}"`
      );
    }
  }

  if (personaResult.rows.length === 0) {
    console.warn(
      `❌ [FINGERPRINT] No se encontró persona para CI "${rawCi}" (normalizado: "${normalizedCi}")`
    );

    const isPlaceholder =
      /^(\d)\1{5,}$/.test(normalizedCi) || normalizedCi.length < 5;

    return {
      success: false,
      mode: "not_found",
      message: isPlaceholder
        ? "Lectura de huella no reconocida. Intente de nuevo."
        : `No se encontró persona con CI ${rawCi}`,
    };
  }

  const persona = personaResult.rows[0];
  const memberName = `${persona.nombres} ${persona.apellidos}`.trim();

  console.log(
    `✅ [FINGERPRINT] Persona encontrada: ${memberName} (CI BD: ${persona.ci})`
  );

  // Servicios del cliente: se piden a la vez que la consulta de empleado
  // (si resulta ser empleado, simplemente no se usan)
  const serviciosPromesa = query(
    `WITH inscripciones_calculadas AS (
        SELECT
          i.id as idinscripcion,
          i.servicio_id,
          i.ingresos_disponibles,
          i.fecha_inicio::text as fecha_inicio,
          i.fecha_vencimiento::text as fecha_vencimiento,
          i.estado_inscripcion,
          i.sucursal_id,
          s.nombre as nombre_servicio,
          s.multisucursal,
          s.numero_ingresos as servicio_ingresos_ilimitados,
          COALESCE(ts.nombre, 'general') as tipo_servicio,
          CASE WHEN i.estado_inscripcion = 'activo' THEN true ELSE false END as es_activa
        FROM inscripciones i
        INNER JOIN servicios s ON i.servicio_id = s.id
        LEFT JOIN tipos_servicio ts ON s.tipo_servicio_id = ts.id
        WHERE i.persona_id = $1
          AND i.estado = 1
          AND ($2::int IS NULL OR i.sucursal_id = $2 OR s.multisucursal = TRUE)
      ),
      candidatas AS (
        SELECT
          ic.*,
          ROW_NUMBER() OVER (
            PARTITION BY ic.tipo_servicio
            ORDER BY
              CASE WHEN ic.es_activa THEN 0 ELSE 1 END,
              ic.fecha_vencimiento DESC,
              ic.idinscripcion DESC
          ) as rn_por_tipo
        FROM inscripciones_calculadas ic
      )
      SELECT * FROM candidatas WHERE rn_por_tipo = 1`,
    [persona.id, branchId || null]
  ).catch((error) => ({ error }));

  // 2. ¿Es empleado?
  const employeeResult = await query(
    `SELECT 
       e.id as idempleado,
       e.rol,
       e.sucursal_id,
       e.estado,
       CASE
         WHEN e.rol = 'admin' THEN true
         ELSE EXISTS (
           SELECT 1 FROM horarios_empleado he
           WHERE he.empleado_id = e.id
             AND he.dia_semana = EXTRACT(ISODOW FROM TIMEZONE('America/La_Paz', NOW()))::int
         )
       END AS trabaja_hoy,
       (
         SELECT MAX(ra.fecha) 
         FROM registros_acceso ra 
         WHERE ra.persona_id = $1 
           AND ra.tipo_persona = 'empleado' 
           AND ra.detalle LIKE '%Entrada%'
       ) AS ultimo_registro_entrada,
       (
         SELECT MAX(ra.fecha) 
         FROM registros_acceso ra 
         WHERE ra.persona_id = $1 
           AND ra.tipo_persona = 'empleado' 
           AND ra.detalle LIKE '%Salida%'
       ) AS ultimo_registro_salida,
       CASE 
         WHEN EXISTS (
           SELECT 1 FROM registros_acceso ra 
           WHERE ra.persona_id = $1 
             AND ra.tipo_persona = 'empleado' 
             AND ra.estado = 'exitoso'
             AND ra.detalle LIKE 'Entrada%'
             AND ra.fecha::date = TIMEZONE('America/La_Paz', NOW())::date
             AND NOT EXISTS (
               SELECT 1 FROM registros_acceso ra2
               WHERE ra2.persona_id = $1
                 AND ra2.tipo_persona = 'empleado'
                 AND ra2.estado = 'exitoso'
                 AND ra2.detalle LIKE 'Salida%'
                 AND ra2.fecha > ra.fecha
                 AND ra2.fecha::date = TIMEZONE('America/La_Paz', NOW())::date
             )
         ) THEN 'in' 
         ELSE 'out' 
       END AS estado_actual
     FROM empleados e
     WHERE e.persona_id = $1
     LIMIT 1`,
    [persona.id]
  );

  if (employeeResult.rows.length > 0) {
    const emp = employeeResult.rows[0];

    if (emp.estado === 0) {
      return {
        success: false,
        mode: "denied",
        message: `El empleado ${memberName} está inactivo en el sistema`,
        memberName,
        ci: persona.ci,
      };
    }

    let result;
    if (emp.estado_actual === "in") {
      result = await exports.registerEmployeeCheckOut(
        emp.idempleado,
        branchId,
        userId
      );
    } else {
      result = await exports.registerEmployeeCheckIn(
        emp.idempleado,
        branchId,
        userId
      );
    }

    if (result.log) {
      return {
        success: result.success !== false && !result.denied,
        mode: "employee",
        message: result.message,
        denied: !!result.denied,
        isLate: result.isLate || false,
        isEarly: result.isEarly || false,
        minutos: result.minutes || 0,
        log: result.log,
        memberName,
        ci: persona.ci,
      };
    }

    const logResult = await query(
      `SELECT ra.id,
              TO_CHAR(ra.fecha, 'YYYY-MM-DD HH24:MI') as fecha,
              ra.detalle,
              ra.estado
       FROM registros_acceso ra
       WHERE ra.persona_id = $1
         AND ra.tipo_persona = 'empleado'
         AND ra.fecha::date = TIMEZONE('America/La_Paz', NOW())::date
       ORDER BY ra.fecha DESC
       LIMIT 1`,
      [persona.id]
    );

    const logRow = logResult.rows[0];

    return {
      success: result.success !== false,
      mode: "employee",
      message: result.message,
      isLate: result.isLate || false,
      isEarly: result.isEarly || false,
      minutos: result.minutes || 0,
      log: logRow
        ? {
            id: logRow.id.toString(),
            timestamp: logRow.fecha,
            memberName,
            memberType: "employee",
            detail: logRow.detalle,
            status: logRow.estado === "exitoso" ? "success" : "denied",
            ci: persona.ci,
          }
        : null,
      memberName,
      ci: persona.ci,
    };
  }

  // 3. Es cliente → servicios activos (consultados junto con el empleado)
  const servicesResult = await serviciosPromesa;
  if (servicesResult.error) throw servicesResult.error;

  const services = servicesResult.rows;

  if (services.length === 0) {
    await exports.registerAccessDeniedNoActiveSubscription(
      persona.id,
      branchId,
      userId,
      memberName
    );

    const logResult = await query(
      `SELECT ra.id,
              TO_CHAR(ra.fecha, 'YYYY-MM-DD HH24:MI') as fecha,
              ra.detalle,
              ra.estado
       FROM registros_acceso ra
       WHERE ra.persona_id = $1
       ORDER BY ra.fecha DESC
       LIMIT 1`,
      [persona.id]
    );
    const logRow = logResult.rows[0];

    return {
      success: false,
      mode: "denied",
      message: `${memberName} no tiene inscripciones activas`,
      log: logRow
        ? {
            id: logRow.id.toString(),
            timestamp: logRow.fecha,
            memberName,
            memberType: "client",
            detail: logRow.detalle,
            status: "denied",
            ci: persona.ci,
          }
        : null,
      memberName,
      ci: persona.ci,
    };
  }

  // 4. Un solo servicio → registrar directo
  if (services.length === 1) {
    const svc = services[0];
    const result = await exports.registerClientAccess(
      persona.id,
      svc.idinscripcion,
      branchId,
      userId
    );

    return {
      success: !!result.success,
      mode: "client_auto",
      message: result.message,
      tieneDeuda: !!result.tieneDeuda,
      deudaInfo: result.deudaInfo || null,
      remainingVisits: result.remainingVisits ?? null,
      log: result.log || null,
      memberName,
      ci: persona.ci,
    };
  }

  // 5. Múltiples servicios → requiere selección manual
  return {
    success: false,
    mode: "requires_selection",
    message: `${memberName} tiene varios servicios activos. Seleccione uno.`,
    memberName,
    ci: persona.ci,
    memberId: persona.id.toString(),
    services: services.map((s) => ({
      id: s.idinscripcion.toString(),
      name: s.nombre_servicio,
      visits:
        s.servicio_ingresos_ilimitados === null
          ? null
          : s.ingresos_disponibles,
      status: s.estado_inscripcion === "activo" ? "active" : "expired",
      expirationDate: s.fecha_vencimiento,
      tipoServicio: s.tipo_servicio,
      branchId: s.sucursal_id,
      multisucursal: s.multisucursal,
    })),
  };
};
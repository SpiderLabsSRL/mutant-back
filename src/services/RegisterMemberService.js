const { query, pool } = require("../../db");
const {
  registrarCobroEnCaja,
  splitMontoPorMetodo,
  round2,
} = require("../utils/cajaMovimientos");

// ============================================
// CONVENCIÓN DE ESTADOS POR TABLA (verificado en BD)
// ============================================
const ESTADO = {
  personas: 0,
  servicios: 1,
  inscripciones: 1,
  cupones: 1,
  empleados: 1,
};

const DIAS_VENTANA_FUTURO = 7;
const DIAS_VENTANA_PASADO = 7;

// ============================================
// HELPERS DE FECHA
// ============================================

function toYMD(fecha) {
  if (!fecha) return null;

  if (typeof fecha === "string") {
    const tieneZona = /Z$|[+-]\d{2}:?\d{2}$/.test(fecha);
    const tieneHora = fecha.includes("T");

    if (tieneZona && tieneHora) {
      const d = new Date(fecha);
      const laPaz = new Date(
        d.toLocaleString("en-US", { timeZone: "America/La_Paz" })
      );
      const y = laPaz.getFullYear();
      const m = String(laPaz.getMonth() + 1).padStart(2, "0");
      const day = String(laPaz.getDate()).padStart(2, "0");
      return `${y}-${m}-${day}`;
    }

    return fecha.substring(0, 10);
  }

  const d = new Date(fecha);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function hoyYMD() {
  const now = new Date();
  const laPaz = new Date(
    now.toLocaleString("en-US", { timeZone: "America/La_Paz" })
  );
  const y = laPaz.getFullYear();
  const m = String(laPaz.getMonth() + 1).padStart(2, "0");
  const d = String(laPaz.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function diffDiasYMD(aYMD, bYMD) {
  const a = new Date(`${aYMD}T00:00:00Z`);
  const b = new Date(`${bYMD}T00:00:00Z`);
  return Math.round((b - a) / (1000 * 60 * 60 * 24));
}

function addDiasYMD(ymd, dias) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

// ============================================
// SERVICIOS POR SUCURSAL
// ============================================
exports.getServicesByBranch = async (sucursalId) => {
  const result = await query(
    `
    SELECT s.id, s.nombre, s.precio, s.numero_ingresos, s.estado, s.multisucursal,
           s.tipo_duracion, s.cantidad_duracion, s.cantidad_personas,
           ts.nombre AS tipo_servicio
    FROM servicios s
    INNER JOIN servicio_sucursal ss ON s.id = ss.servicio_id
    LEFT JOIN tipos_servicio ts ON s.tipo_servicio_id = ts.id
    LEFT JOIN (
      SELECT i.servicio_id, COUNT(DISTINCT v.id) AS ventas
      FROM ventas_servicios v
      INNER JOIN detalle_venta_servicios d ON d.venta_servicio_id = v.id
      INNER JOIN inscripciones i ON i.id = d.inscripcion_id
      WHERE v.sucursal_id = $1
      GROUP BY i.servicio_id
    ) popularidad ON popularidad.servicio_id = s.id
    WHERE ss.sucursal_id = $1 AND s.estado = $2 AND ss.disponible = true
    ORDER BY COALESCE(popularidad.ventas, 0) DESC, s.nombre ASC, s.id ASC
  `,
    [sucursalId, ESTADO.servicios]
  );

  return result.rows;
};

// ============================================
// BUSCAR PERSONAS
// ============================================
exports.searchPeople = async (searchTerm) => {
  if (!searchTerm || searchTerm.trim() === "") {
    return [];
  }

  const normalizedSearch = searchTerm.trim().replace(/\s+/g, " ");

  const result = await query(
    `
    SELECT id, nombres, apellidos, ci, telefono, fecha_nacimiento
    FROM personas
    WHERE (
      unaccent(LOWER(REGEXP_REPLACE(TRIM(nombres), '\\s+', ' ', 'g')))
        ILIKE unaccent(LOWER($1))
      OR unaccent(LOWER(REGEXP_REPLACE(TRIM(apellidos), '\\s+', ' ', 'g')))
        ILIKE unaccent(LOWER($1))
      OR TRIM(ci) ILIKE $1
      OR unaccent(LOWER(
        REGEXP_REPLACE(
          TRIM(CONCAT(
            REGEXP_REPLACE(TRIM(nombres), '\\s+', ' ', 'g'),
            ' ',
            REGEXP_REPLACE(TRIM(apellidos), '\\s+', ' ', 'g')
          )),
          '\\s+', ' ', 'g'
        )
      )) ILIKE unaccent(LOWER($1))
      OR unaccent(LOWER(
        REGEXP_REPLACE(
          TRIM(CONCAT(
            REGEXP_REPLACE(TRIM(apellidos), '\\s+', ' ', 'g'),
            ' ',
            REGEXP_REPLACE(TRIM(nombres), '\\s+', ' ', 'g')
          )),
          '\\s+', ' ', 'g'
        )
      )) ILIKE unaccent(LOWER($1))
    )
    AND estado = $2
    ORDER BY apellidos, nombres
    LIMIT 10
  `,
    [`%${normalizedSearch}%`, ESTADO.personas]
  );

  return result.rows;
};

// ============================================
// SUSCRIPCIONES ACTIVAS Y FUTURAS
// ============================================
exports.getActiveSubscriptions = async (personaId, sucursalId) => {
  const result = await query(
    `
    SELECT i.id, i.servicio_id, i.sucursal_id, i.fecha_inicio, i.fecha_vencimiento,
           i.ingresos_disponibles, i.estado, i.estado_inscripcion,
           s.multisucursal, ts.nombre AS tipo_servicio
    FROM inscripciones i
    INNER JOIN servicios s ON i.servicio_id = s.id
    LEFT JOIN tipos_servicio ts ON s.tipo_servicio_id = ts.id
    WHERE i.persona_id = $1
      AND i.estado = $2
      AND i.fecha_vencimiento >= CURRENT_DATE
      AND (i.sucursal_id = $3 OR s.multisucursal = true)
    ORDER BY i.fecha_inicio ASC
  `,
    [personaId, ESTADO.inscripciones, sucursalId]
  );

  return result.rows;
};

// ============================================
// ESTADO DE CAJA
// ============================================
exports.getCashRegisterStatus = async (cajaId) => {
  const result = await query(
    `
    SELECT
      c.id as caja_id,
      c.nombre as nombre_caja,
      COALESCE(c.estado_caja, 'cerrada') as estado,
      COALESCE(c.total, 0) as monto_final,
      COALESCE(c.total_qr, 0) as monto_qr,
      (SELECT monto FROM movimientos_caja
       WHERE caja_id = c.id AND tipo = 'apertura' AND metodo = 'efectivo'
       ORDER BY fecha DESC, id DESC LIMIT 1) as monto_inicial,
      (SELECT usuario_id FROM movimientos_caja
       WHERE caja_id = c.id
       ORDER BY fecha DESC, id DESC LIMIT 1) as usuario_id
    FROM cajas c
    WHERE c.id = $1
  `,
    [cajaId]
  );

  if (result.rows.length === 0) {
    return { estado: "cerrada", monto_final: 0 };
  }

  return result.rows[0];
};

// ============================================
// VALIDAR CUPÓN
// ============================================
exports.validateCoupon = async (codigo, sucursalId) => {
  if (!codigo || !codigo.trim()) {
    throw new Error("Código de cupón requerido");
  }

  const cuponResult = await query(
    `
    SELECT
      c.id, c.codigo, c.tipo, c.valor_descuento, c.descripcion,
      c.fecha_inicio, c.fecha_fin, c.usos, c.usos_maximos,
      c.aplica_servicios, c.aplica_productos, c.estado
    FROM cupones c
    WHERE UPPER(c.codigo) = UPPER($1)
  `,
    [codigo.trim()]
  );

  if (cuponResult.rows.length === 0) {
    throw new Error("Cupón no encontrado");
  }

  const cupon = cuponResult.rows[0];

  if (Number(cupon.estado) !== ESTADO.cupones) {
    throw new Error("El cupón no está activo");
  }

  if (!cupon.aplica_servicios) {
    throw new Error("Este cupón solo aplica a productos, no a servicios");
  }

  const sucursalesResult = await query(
    `SELECT sucursal_id FROM cupon_sucursal WHERE cupon_id = $1`,
    [cupon.id]
  );
  const sucursalesIds = sucursalesResult.rows.map((r) => r.sucursal_id);

  if (sucursalesIds.length > 0 && !sucursalesIds.includes(sucursalId)) {
    throw new Error("El cupón no está disponible en esta sucursal");
  }

  const hoy = new Date();
  hoy.setHours(0, 0, 0, 0);
  const inicio = new Date(cupon.fecha_inicio);
  inicio.setHours(0, 0, 0, 0);
  const fin = new Date(cupon.fecha_fin);
  fin.setHours(23, 59, 59, 999);

  if (hoy < inicio) throw new Error("El cupón aún no está vigente");
  if (hoy > fin) throw new Error("El cupón ha expirado");
  if (cupon.usos_maximos > 0 && cupon.usos >= cupon.usos_maximos) {
    throw new Error("El cupón ha alcanzado su límite de usos");
  }

  return {
    id: cupon.id,
    codigo: cupon.codigo,
    tipo: cupon.tipo,
    valor: parseFloat(cupon.valor_descuento),
    descripcion: cupon.descripcion || "",
    fechaInicio: cupon.fecha_inicio,
    fechaExpiracion: cupon.fecha_fin,
    usosMaximos: cupon.usos_maximos,
    usosActuales: cupon.usos,
  };
};

// ============================================
// LISTAR CUPONES DISPONIBLES
// ============================================
exports.getAvailableCoupons = async (sucursalId) => {
  const result = await query(
    `
    SELECT
      c.id, c.codigo, c.tipo, c.valor_descuento, c.descripcion,
      c.fecha_inicio, c.fecha_fin, c.usos, c.usos_maximos
    FROM cupones c
    INNER JOIN cupon_sucursal cs ON c.id = cs.cupon_id
    WHERE cs.sucursal_id = $1
      AND c.estado = $2
      AND c.aplica_servicios = true
      AND CURRENT_DATE BETWEEN c.fecha_inicio AND c.fecha_fin
      AND (c.usos_maximos = 0 OR c.usos < c.usos_maximos)
    ORDER BY c.codigo
  `,
    [sucursalId, ESTADO.cupones]
  );

  return result.rows.map((c) => ({
    id: c.id,
    codigo: c.codigo,
    tipo: c.tipo,
    valor: parseFloat(c.valor_descuento),
    descripcion: c.descripcion || "",
    fechaInicio: c.fecha_inicio,
    fechaExpiracion: c.fecha_fin,
    usosMaximos: c.usos_maximos,
    usosActuales: c.usos,
  }));
};

// ============================================
// HELPER: Analizar conflicto de inscripción por persona + tipo
// ============================================
async function analizarConflictoInscripcion(
  client,
  personaId,
  tipoServicio,
  sucursalId
) {
  const result = await client.query(
    `
    SELECT i.id, i.fecha_inicio, i.fecha_vencimiento, i.estado_inscripcion,
           i.servicio_id, i.sucursal_id, s.tipo_servicio_id, s.multisucursal,
           ts.nombre AS tipo_servicio
    FROM inscripciones i
    INNER JOIN servicios s ON i.servicio_id = s.id
    LEFT JOIN tipos_servicio ts ON s.tipo_servicio_id = ts.id
    WHERE i.persona_id = $1
      AND i.estado = $2
      AND ts.nombre = $3
      AND i.fecha_vencimiento >= CURRENT_DATE
      AND (
        i.sucursal_id = $4
        OR s.multisucursal = TRUE
      )
    ORDER BY i.fecha_inicio ASC
  `,
    [personaId, ESTADO.inscripciones, tipoServicio, sucursalId]
  );

  const inscripciones = result.rows;

  if (inscripciones.length === 0) {
    return { status: "libre" };
  }

  const hoy = hoyYMD();

  const futura = inscripciones.find((i) => {
    const fi = toYMD(i.fecha_inicio);
    return i.estado_inscripcion === "inactivo" && fi > hoy;
  });

  if (futura) {
    return {
      status: "bloqueado_futuro",
      futura,
      tipo: tipoServicio,
    };
  }

  const activa = inscripciones.find((i) => {
    const fi = toYMD(i.fecha_inicio);
    const fv = toYMD(i.fecha_vencimiento);
    return i.estado_inscripcion === "activo" && fi <= hoy && fv >= hoy;
  });

  if (!activa) {
    return { status: "libre" };
  }

  const fv = toYMD(activa.fecha_vencimiento);
  const diffDias = diffDiasYMD(hoy, fv);

  if (diffDias <= DIAS_VENTANA_FUTURO) {
    return {
      status: "futuro_permitido",
      activa,
      tipo: tipoServicio,
      diffDias,
    };
  }

  return {
    status: "reemplazo",
    activa,
    tipo: tipoServicio,
    diffDias,
  };
}

exports.analizarConflictoInscripcion = analizarConflictoInscripcion;

// ============================================
// REGISTRAR MIEMBRO (MULTI-PERSONA)
// ============================================
exports.registerMember = async (registrationData) => {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    // ============================================
    // 1. Resolver personas
    // ============================================
    const personaIds = [];
    if (registrationData.personas.some((p) => !(p.personaId && Number(p.personaId) > 0))) {
      await client.query("LOCK TABLE personas IN SHARE ROW EXCLUSIVE MODE");
    }

    for (const p of registrationData.personas) {
      let personaId =
        p.personaId && Number(p.personaId) > 0 ? Number(p.personaId) : null;

      if (!personaId) {
        const existing = await client.query(
          `SELECT id FROM personas WHERE ci = $1 AND estado = $2`,
          [p.ci, ESTADO.personas]
        );

        if (existing.rows.length > 0) {
          personaId = existing.rows[0].id;
        } else {
          const duplicados = await buscarPosiblesDuplicados(client, p);
          if (duplicados.length > 0) throw errorPosibleDuplicado(duplicados);
          const fechaNac = p.fechaNacimiento
            ? toYMD(p.fechaNacimiento)
            : null;

          const ins = await client.query(
            `INSERT INTO personas (nombres, apellidos, ci, telefono, fecha_nacimiento, estado)
             VALUES ($1, $2, $3, $4, $5, $6)
             RETURNING id`,
            [
              p.nombres,
              p.apellidos,
              p.ci,
              p.telefono || null,
              fechaNac,
              ESTADO.personas,
            ]
          );
          personaId = ins.rows[0].id;
        }
      }

      personaIds.push(personaId);
    }

    // ============================================
    // 2. Validar servicios
    // ============================================
    const serviciosInfo = [];
    for (const servicio of registrationData.servicios) {
      const r = await client.query(
        `
        SELECT s.id, s.nombre, s.precio, s.numero_ingresos, s.multisucursal,
               s.tipo_duracion, s.cantidad_duracion, s.cantidad_personas,
               s.tipo_servicio_id, ts.nombre AS tipo_servicio,
               ss.sucursal_id, ss.disponible
        FROM servicios s
        INNER JOIN servicio_sucursal ss ON s.id = ss.servicio_id
        LEFT JOIN tipos_servicio ts ON s.tipo_servicio_id = ts.id
        WHERE s.id = $1 AND ss.sucursal_id = $2 AND ss.disponible = true
      `,
        [servicio.servicioId, registrationData.sucursalId]
      );

      if (r.rows.length === 0) {
        throw new Error(
          `Servicio no disponible en esta sucursal: ${servicio.servicioId}`
        );
      }

      serviciosInfo.push({
        ...servicio,
        ...r.rows[0],
      });
    }

    // ============================================
    // 3. Resolver personaIndexes → { idx, personaId }
    // ============================================
    const resolvePersonas = (servicio) => {
      const idxs =
        !servicio.personaIndexes || servicio.personaIndexes.length === 0
          ? personaIds.map((_, i) => i)
          : servicio.personaIndexes;

      return idxs
        .map((idx) => ({ idx, personaId: personaIds[idx] }))
        .filter((x) => x.personaId !== undefined && x.personaId !== null);
    };

    // 🆕 Asignación por persona enviada por el frontend:
    //    { personaIndex, fechaInicio, fechaVencimiento, accion }
    //    accion: "replace" | "future" | null
    const getAsignacion = (servicio, idx) => {
      if (!Array.isArray(servicio.asignaciones)) return null;
      return (
        servicio.asignaciones.find(
          (a) => Number(a.personaIndex) === Number(idx)
        ) || null
      );
    };

    // ============================================
    // 4. Validar reglas y resolver acciones
    // ============================================
    const acciones = [];

    for (const servicio of serviciosInfo) {
      const personasServicio = resolvePersonas(servicio);

      const sinPersona =
        servicio.sinPersona === true ||
        (Number(servicio.cantidad_personas) === 0 &&
          personasServicio.length === 0);

      if (personasServicio.length === 0) {
        if (sinPersona) {
          acciones.push({
            servicio,
            personaId: null,
            accion: "nueva",
            reemplazaId: null,
            fechaInicio: toYMD(servicio.fechaInicio),
            fechaVencimiento: toYMD(servicio.fechaVencimiento),
          });
          continue;
        }
        console.warn(
          `⚠️ Servicio ${servicio.servicioId} sin personas asignadas y no marcado como sinPersona. Se omite.`
        );
        continue;
      }

      const tipoServicio = servicio.tipo_servicio || "general";

      for (const { idx, personaId } of personasServicio) {
        const asignacion = getAsignacion(servicio, idx);

        // Fechas propias de la persona (si el frontend las envió);
        // si no, se usan las fechas generales del servicio.
        const fechaInicioPersona = toYMD(
          (asignacion && asignacion.fechaInicio) || servicio.fechaInicio
        );
        const fechaVencimientoPersona = toYMD(
          (asignacion && asignacion.fechaVencimiento) ||
            servicio.fechaVencimiento
        );
        const accionElegida = asignacion ? asignacion.accion : null;

        const conflicto = await analizarConflictoInscripcion(
          client,
          personaId,
          tipoServicio,
          registrationData.sucursalId
        );

        if (conflicto.status === "bloqueado_futuro") {
          throw new Error(
            `La persona con ID ${personaId} ya tiene una inscripción pendiente en el futuro para el tipo "${tipoServicio}"`
          );
        }

        // Vence en más de 7 días → solo se puede reemplazar
        if (conflicto.status === "reemplazo") {
          acciones.push({
            servicio,
            personaId,
            accion: "reemplazo",
            reemplazaId: conflicto.activa.id,
            fechaInicio: fechaInicioPersona,
            fechaVencimiento: fechaVencimientoPersona,
          });
          continue;
        }

        // Vence en 7 días o menos → el usuario elige:
        //   - "replace": reemplazar la mensualidad actual (opción principal)
        //   - "future":  programar para cuando termine la actual (opcional)
        //   Si no llega ninguna elección (p. ej. servicios sin diálogo),
        //   se mantiene el comportamiento anterior: programar a futuro,
        //   que es la opción no destructiva.
        if (conflicto.status === "futuro_permitido") {
          if (accionElegida === "replace") {
            acciones.push({
              servicio,
              personaId,
              accion: "reemplazo",
              reemplazaId: conflicto.activa.id,
              fechaInicio: fechaInicioPersona,
              fechaVencimiento: fechaVencimientoPersona,
            });
            continue;
          }

          const finActivaYMD = toYMD(conflicto.activa.fecha_vencimiento);
          const inicioYMD = addDiasYMD(finActivaYMD, 1);

          const duracionDias =
            servicio.tipo_duracion === "dias"
              ? Number(servicio.cantidad_duracion)
              : Number(servicio.cantidad_duracion) * 30;

          const finYMD = addDiasYMD(inicioYMD, duracionDias);

          acciones.push({
            servicio,
            personaId,
            accion: "futuro",
            reemplazaId: null,
            fechaInicio: inicioYMD,
            fechaVencimiento: finYMD,
          });
          continue;
        }

        acciones.push({
          servicio,
          personaId,
          accion: "nueva",
          reemplazaId: null,
          fechaInicio: fechaInicioPersona,
          fechaVencimiento: fechaVencimientoPersona,
        });
      }
    }

    // ============================================
    // 5. Validar cupón
    // ============================================
    let cuponId = null;
    if (registrationData.cupon_codigo) {
      const cuponResult = await client.query(
        `
        SELECT c.id, c.tipo, c.valor_descuento, c.usos, c.usos_maximos,
               c.fecha_inicio, c.fecha_fin, c.aplica_servicios, c.estado
        FROM cupones c
        WHERE UPPER(c.codigo) = UPPER($1)
      `,
        [registrationData.cupon_codigo.trim()]
      );

      if (cuponResult.rows.length === 0) {
        throw new Error("Cupón no encontrado");
      }

      const cupon = cuponResult.rows[0];

      if (Number(cupon.estado) !== ESTADO.cupones) {
        throw new Error("El cupón no está activo");
      }
      if (!cupon.aplica_servicios) {
        throw new Error("El cupón no aplica a servicios");
      }

      const sucursalesResult = await client.query(
        `SELECT sucursal_id FROM cupon_sucursal WHERE cupon_id = $1`,
        [cupon.id]
      );
      const sucursalesIds = sucursalesResult.rows.map((r) => r.sucursal_id);

      if (
        sucursalesIds.length > 0 &&
        !sucursalesIds.includes(registrationData.sucursalId)
      ) {
        throw new Error("El cupón no está disponible en esta sucursal");
      }

      const hoy = new Date();
      hoy.setHours(0, 0, 0, 0);
      const inicio = new Date(cupon.fecha_inicio);
      inicio.setHours(0, 0, 0, 0);
      const fin = new Date(cupon.fecha_fin);
      fin.setHours(23, 59, 59, 999);

      if (hoy < inicio) throw new Error("El cupón aún no está vigente");
      if (hoy > fin) throw new Error("El cupón ha expirado");
      if (cupon.usos_maximos > 0 && cupon.usos >= cupon.usos_maximos) {
        throw new Error("El cupón ha alcanzado su límite de usos");
      }

      await client.query(`SELECT id FROM cupones WHERE id = $1 FOR UPDATE`, [
        cupon.id,
      ]);

      cuponId = cupon.id;

      await client.query(
        `UPDATE cupones SET usos = usos + 1 WHERE id = $1`,
        [cuponId]
      );
    }

    // ============================================
    // 6. Fecha actual (La Paz)
    // ============================================
    const fechaActualResult = await client.query(
      `SELECT TIMEZONE('America/La_Paz', NOW()) as fecha_actual`
    );
    const fechaActual = fechaActualResult.rows[0].fecha_actual;

    // ============================================
    // 7. Crear inscripciones
    // ============================================
    const inscripcionesMap = {};
    const hoyYMDStr = hoyYMD();

    for (const accion of acciones) {
      const {
        servicio,
        personaId,
        accion: tipoAccion,
        reemplazaId,
        fechaInicio,
        fechaVencimiento,
      } = accion;

      if (tipoAccion === "reemplazo" && reemplazaId) {
        console.log(
          `🔄 Reemplazando inscripción anterior id=${reemplazaId} → estado_inscripcion='inactivo'`
        );
        const upd = await client.query(
          `UPDATE inscripciones SET estado_inscripcion = 'inactivo' WHERE id = $1 RETURNING id`,
          [reemplazaId]
        );
        console.log(`✅ Inscripción ${reemplazaId} inactivada:`, upd.rows);
      }

      const fechaInicioYMD = toYMD(fechaInicio);
      let estadoInscripcion = "activo";

      if (tipoAccion === "futuro") {
        estadoInscripcion = "inactivo";
      } else if (fechaInicioYMD > hoyYMDStr) {
        estadoInscripcion = "inactivo";
      }

      const ins = await client.query(
        `
        INSERT INTO inscripciones
          (persona_id, servicio_id, sucursal_id, fecha_inicio, fecha_vencimiento,
           ingresos_disponibles, estado, estado_inscripcion)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING id
      `,
        [
          personaId,
          servicio.servicioId,
          registrationData.sucursalId,
          fechaInicio,
          fechaVencimiento,
          servicio.numero_ingresos,
          ESTADO.inscripciones,
          estadoInscripcion,
        ]
      );

      console.log(
        `📝 Inscripción creada: id=${ins.rows[0].id}, persona=${personaId}, servicio=${servicio.servicioId}, estado_inscripcion=${estadoInscripcion}, inicio=${fechaInicio}, fin=${fechaVencimiento}`
      );

      if (personaId !== null) {
        inscripcionesMap[`${servicio.servicioId}:${personaId}`] =
          ins.rows[0].id;
      } else {
        inscripcionesMap[`${servicio.servicioId}:NULL`] = ins.rows[0].id;
      }

      if (
        servicio.multisucursal &&
        estadoInscripcion === "activo" &&
        personaId !== null
      ) {
        const otras = await client.query(
          `
          SELECT sucursal_id
          FROM servicio_sucursal
          WHERE servicio_id = $1 AND sucursal_id != $2 AND disponible = true
        `,
          [servicio.servicioId, registrationData.sucursalId]
        );

        for (const otra of otras.rows) {
          await client.query(
            `
            INSERT INTO inscripciones
              (persona_id, servicio_id, sucursal_id, fecha_inicio, fecha_vencimiento,
               ingresos_disponibles, estado, estado_inscripcion)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
          `,
            [
              personaId,
              servicio.servicioId,
              otra.sucursal_id,
              fechaInicio,
              fechaVencimiento,
              servicio.numero_ingresos,
              ESTADO.inscripciones,
              estadoInscripcion,
            ]
          );
        }
      }
    }

    // ============================================
    // 8. Detalle de pago
    // ============================================
    let detallePago = null;
    if (registrationData.formaPago === "efectivo") {
      detallePago = "Pago completo en efectivo";
    } else if (registrationData.formaPago === "qr") {
      detallePago = "Pago completo con QR";
    } else if (registrationData.formaPago === "mixto") {
      // En pago en plazos se anota lo realmente entregado en cada método
      // (los reportes de ventas leen estos montos del detalle).
      const partes = registrationData.pagoPlazos
        ? splitMontoPorMetodo(
            "mixto",
            registrationData.montoEntregado,
            registrationData.montoEfectivo,
            registrationData.montoQr
          )
        : {
            efectivo: registrationData.montoEfectivo,
            qr: registrationData.montoQr,
          };
      detallePago = `Efectivo: ${partes.efectivo}, QR: ${partes.qr}`;
    }

    if (registrationData.pagoPlazos) {
      detallePago += ` | Pago en plazos - Total: ${registrationData.total}, Entregado: ${registrationData.montoEntregado}, Pendiente: ${registrationData.montoPendiente}`;
    }

    // ============================================
    // 9. Subtotal
    // ============================================
    const subtotal = serviciosInfo.reduce((sum, s) => {
      return sum + Number(s.precio);
    }, 0);

    // El total sale del precio real de los servicios menos el descuento
    const totalInscripcion = round2(registrationData.total);
    const descuentoInscripcion = round2(registrationData.descuento || 0);
    if (
      descuentoInscripcion < 0 ||
      totalInscripcion < 0 ||
      Math.abs(
        Math.max(0, subtotal - descuentoInscripcion) - totalInscripcion
      ) > 0.01
    ) {
      throw new Error(
        "El total no coincide con los precios actuales. Recarga la página."
      );
    }
    if (!["efectivo", "qr", "mixto"].includes(registrationData.formaPago)) {
      throw new Error("Forma de pago inválida");
    }
    if (registrationData.pagoPlazos) {
      const entregado = round2(registrationData.montoEntregado || 0);
      if (entregado < 0 || entregado > totalInscripcion) {
        throw new Error("El monto entregado no es válido");
      }
      // El saldo se calcula aquí: si lo manda el navegador, se podía
      // registrar una deuda menor a la real
      registrationData.montoPendiente = round2(totalInscripcion - entregado);
    }

    // ============================================
    // 10. Crear venta
    // ============================================
    const ventaPersonaId = personaIds.length > 0 ? personaIds[0] : null;

    // ✅ FIX: Cuando es pago en plazos, el "total" de la venta
    //    refleja SOLO lo cobrado (montoEntregado).
    const totalVenta = registrationData.pagoPlazos
      ? Number(registrationData.montoEntregado || 0)
      : Number(registrationData.total);

    const ventaResult = await client.query(
      `
      INSERT INTO ventas_servicios (
        persona_id, empleado_id, subtotal, descuento, descripcion_descuento,
        total, forma_pago, detalle_pago, sucursal_id, caja_id, cupon_id, fecha
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, TIMEZONE('America/La_Paz', NOW()))
      RETURNING id
    `,
      [
        ventaPersonaId,
        registrationData.empleadoId,
        subtotal,
        registrationData.descuento,
        registrationData.descripcionDescuento,
        totalVenta,
        registrationData.formaPago,
        detallePago,
        registrationData.sucursalId,
        registrationData.cajaId,
        cuponId,
      ]
    );

    const ventaId = ventaResult.rows[0].id;

    // ============================================
    // 11. Detalles
    // ============================================
    const countByServicio = {};
    for (const accion of acciones) {
      const sid = accion.servicio.servicioId;
      countByServicio[sid] = (countByServicio[sid] || 0) + 1;
    }

    for (const accion of acciones) {
      const { servicio, personaId } = accion;
      const key =
        personaId !== null
          ? `${servicio.servicioId}:${personaId}`
          : `${servicio.servicioId}:NULL`;
      const inscripcionId = inscripcionesMap[key];
      if (!inscripcionId) continue;

      const totalAccionesServicio = countByServicio[servicio.servicioId] || 1;
      const precioPorDetalle = Number(servicio.precio) / totalAccionesServicio;

      await client.query(
        `
        INSERT INTO detalle_venta_servicios (venta_servicio_id, inscripcion_id, precio)
        VALUES ($1, $2, $3)
      `,
        [ventaId, inscripcionId, precioPorDetalle]
      );
    }

    // ============================================
    // 12. Pagos pendientes
    // ============================================
    // ✅ FIX: El pago pendiente registra el PLAN COMPLETO:
    //    monto_total = 150 (precio del servicio)
    //    monto_pagado = 100 (lo ya entregado)
    //    monto_pendiente = 50 (lo que falta)
    const pagosPendientesIds = [];
    if (
      registrationData.pagoPlazos &&
      registrationData.montoPendiente > 0 &&
      personaIds.length > 0
    ) {
      const montoTotalReal = Number(registrationData.total);              // 150
      const montoPagadoReal = Number(registrationData.montoEntregado || 0); // 100
      const montoPendienteReal = Number(registrationData.montoPendiente); // 50

      const pp = await client.query(
        `
        INSERT INTO pagos_pendientes (
          persona_id, venta_servicio_id, monto_total, monto_pagado, monto_pendiente,
          fecha_inscripcion, fecha_ultima_actualizacion, estado
        )
        VALUES ($1, $2, $3, $4, $5, $6, $6, 'pendiente')
        RETURNING id
      `,
        [
          personaIds[0],
          ventaId,
          montoTotalReal,      // ✅ 150
          montoPagadoReal,     // ✅ 100
          montoPendienteReal,  // ✅ 50
          fechaActual,
        ]
      );
      pagosPendientesIds.push(pp.rows[0].id);
    }

    // ============================================
    // 13. Movimientos de caja (efectivo → caja efectivo, QR → caja QR)
    //     En pago en plazos solo se registra lo entregado ahora.
    // ============================================
    const montoCobradoCaja = registrationData.pagoPlazos
      ? Number(registrationData.montoEntregado || 0)
      : Number(registrationData.total || 0);

    if (montoCobradoCaja > 0) {
      const usuarioResult = await client.query(
        `SELECT id as usuario_id FROM usuarios WHERE empleado_id = $1`,
        [registrationData.empleadoId]
      );

      if (usuarioResult.rows.length === 0) {
        throw new Error(
          `No se encontró un usuario asociado al empleado ${registrationData.empleadoId}`
        );
      }

      const usuarioId = usuarioResult.rows[0].usuario_id;

      const descripcionMovimiento = registrationData.pagoPlazos
        ? `Ingreso por inscripción (Pago en plazos - Entregado: Bs. ${registrationData.montoEntregado}, Pendiente: Bs. ${registrationData.montoPendiente})`
        : "Ingreso por inscripción de servicios";

      await registrarCobroEnCaja(client, {
        cajaId: registrationData.cajaId,
        usuarioId,
        formaPago: registrationData.formaPago,
        monto: montoCobradoCaja,
        montoEfectivo: registrationData.montoEfectivo,
        montoQr: registrationData.montoQr,
        descripcion: descripcionMovimiento,
        ventaServicioId: ventaId,
        mensajeCajaCerrada:
          "La caja no está abierta para realizar inscripciones",
      });
    }

    await client.query("COMMIT");

    return {
      success: true,
      ventaId: ventaId,
      pagoPendienteIds: pagosPendientesIds,
      message: registrationData.pagoPlazos
        ? `Inscripción registrada correctamente. Cobrado: Bs. ${registrationData.montoEntregado}, Pendiente: Bs. ${registrationData.montoPendiente}`
        : "Inscripción registrada correctamente",
    };
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("❌ Error in registerMember service:", error);
    console.error("❌ Detalles:", {
      message: error.message,
      code: error.code,
      detail: error.detail,
      where: error.where,
    });
    throw error;
  } finally {
    client.release();
  }
};

// ============================================
// PAGOS PENDIENTES
// ============================================
exports.getPagosPendientes = async (personaId) => {
  const result = await query(
    `
    SELECT
      pp.id,
      pp.persona_id as "personaId",
      pp.venta_servicio_id as "ventaServicioId",
      pp.monto_total as "montoTotal",
      pp.monto_pagado as "montoPagado",
      pp.monto_pendiente as "montoPendiente",
      pp.fecha_inscripcion as "fechaInscripcion",
      pp.fecha_ultima_actualizacion as "fechaUltimaActualizacion",
      pp.estado
    FROM pagos_pendientes pp
    WHERE pp.persona_id = $1 AND pp.estado = 'pendiente'
    ORDER BY pp.fecha_inscripcion DESC
  `,
    [personaId]
  );

  return result.rows;
};

exports.updatePagoPendiente = async (pagoId, montoPagado) => {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const pagoActual = await client.query(
      `
      SELECT monto_pagado, monto_pendiente, monto_total
      FROM pagos_pendientes
      WHERE id = $1 AND estado = 'pendiente'
    `,
      [pagoId]
    );

    if (pagoActual.rows.length === 0) {
      throw new Error("Pago pendiente no encontrado");
    }

    const { monto_pagado, monto_pendiente } = pagoActual.rows[0];

    const nuevoMontoPagado = parseFloat(monto_pagado) + parseFloat(montoPagado);
    const nuevoMontoPendiente =
      parseFloat(monto_pendiente) - parseFloat(montoPagado);

    if (nuevoMontoPendiente < 0) {
      throw new Error("El monto pagado no puede ser mayor al monto pendiente");
    }

    const fechaActualResult = await client.query(
      `SELECT TIMEZONE('America/La_Paz', NOW()) as fecha_actual`
    );
    const fechaActual = fechaActualResult.rows[0].fecha_actual;

    await client.query(
      `
      UPDATE pagos_pendientes
      SET
        monto_pagado = $1,
        monto_pendiente = $2,
        fecha_ultima_actualizacion = $3,
        estado = CASE WHEN $2 = 0 THEN 'completado' ELSE 'pendiente' END
      WHERE id = $4
    `,
      [nuevoMontoPagado, nuevoMontoPendiente, fechaActual, pagoId]
    );

    await client.query("COMMIT");

    return {
      success: true,
      message:
        nuevoMontoPendiente === 0
          ? "Pago completado exitosamente"
          : "Pago actualizado exitosamente",
    };
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Error updating pending payment:", error);
    throw error;
  } finally {
    client.release();
  }
};

// ============================================
// VERIFICAR SI UNA PERSONA TIENE HUELLA
// ============================================
exports.hasFingerprint = async (personaId) => {
  const result = await query(
    `SELECT huella_digital IS NOT NULL AS has_fingerprint
     FROM personas
     WHERE id = $1 AND estado = $2`,
    [personaId, ESTADO.personas]
  );

  if (result.rows.length === 0) {
    return { hasFingerprint: false, exists: false };
  }

  return {
    hasFingerprint: result.rows[0].has_fingerprint === true,
    exists: true,
  };
};

// ============================================
// CREAR PERSONA RÁPIDAMENTE (sin inscripción)
// ============================================
// Normalizar datos para comparar, sin alterar los valores guardados.
function normalizarTexto(valor) {
  return String(valor ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}
function normalizarCI(valor) {
  return String(valor ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}
function normalizarTelefono(valor) {
  const digits = String(valor ?? "").replace(/\D/g, "");
  return digits.length === 11 && digits.startsWith("591") ? digits.slice(3) : digits;
}
// Distancia de edición con transposición adyacente (ej. 12345 / 13245).
function distanciaEdicion(a, b) {
  if (a === b) return 0;
  if (!a.length || !b.length) return Math.max(a.length, b.length);
  let anteriorAnterior = null;
  let anterior = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const actual = [i];
    for (let j = 1; j <= b.length; j++) {
      actual[j] = Math.min(anterior[j] + 1, actual[j - 1] + 1,
        anterior[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        actual[j] = Math.min(actual[j], anteriorAnterior[j - 2] + 1);
      }
    }
    anteriorAnterior = anterior;
    anterior = actual;
  }
  return anterior[b.length];
}
function similitud(a, b) {
  if (!a || !b) return 0;
  return 1 - distanciaEdicion(a, b) / Math.max(a.length, b.length);
}
function identificadorSimilar(a, b, minimo) {
  return a.length >= minimo && b.length >= minimo && Math.abs(a.length - b.length) <= 1 && distanciaEdicion(a, b) === 1;
}
function coincidenciasPersona(datos, persona) {
  const ci = normalizarCI(datos.ci), otroCI = normalizarCI(persona.ci);
  const tel = normalizarTelefono(datos.telefono), otroTel = normalizarTelefono(persona.telefono);
  const nombres = normalizarTexto(datos.nombres), otrosNombres = normalizarTexto(persona.nombres);
  const apellidos = normalizarTexto(datos.apellidos), otrosApellidos = normalizarTexto(persona.apellidos);
  const motivos = [];
  let puntuacion = 0;
  const ciExacto = !!ci && ci === otroCI;
  if (ciExacto) { motivos.push("CI idéntico"); puntuacion += 100; }
  else if (identificadorSimilar(ci, otroCI, 6)) { motivos.push("CI muy similar"); puntuacion += 45; }
  if (tel.length >= 7 && tel === otroTel) { motivos.push("Teléfono idéntico"); puntuacion += 65; }
  else if (identificadorSimilar(tel, otroTel, 7)) { motivos.push("Teléfono muy similar"); puntuacion += 35; }
  const nombreCompleto = `${nombres} ${apellidos}`.trim();
  const otroCompleto = `${otrosNombres} ${otrosApellidos}`.trim();
  const tokens = (v) => v.split(" ").sort().join(" ");
  const sn = similitud(nombres, otrosNombres), sa = similitud(apellidos, otrosApellidos);
  const sc = Math.max(similitud(nombreCompleto, otroCompleto), similitud(tokens(nombreCompleto), tokens(otroCompleto)));
  // Evitar que un nombre o apellido común, aislado, dispare cientos de alertas.
  if (nombres && apellidos && otrosNombres && otrosApellidos && (sc >= 0.82 || (sn >= 0.72 && sa >= 0.72))) {
    motivos.push(sc === 1 ? "Nombre completo coincidente" : "Nombres y apellidos similares"); puntuacion += Math.round(sc * 50);
  } else if ((nombres.length >= 10 && otrosNombres.length >= 10 && sn >= 0.90) || (apellidos.length >= 10 && otrosApellidos.length >= 10 && sa >= 0.90)) {
    motivos.push("Nombre o apellido distintivo similar"); puntuacion += 25;
  }
  return motivos.length ? { ...persona, motivos, ciExacto, puntuacion } : null;
}
async function buscarPosiblesDuplicados(client, datos) {
  // Se revisan los clientes activos de todas las sucursales, como en la búsqueda actual.
  const result = await client.query(
    `SELECT id, nombres, apellidos, ci, telefono, fecha_nacimiento
     FROM personas WHERE estado = $1`, [ESTADO.personas]
  );
  return result.rows.map((p) => coincidenciasPersona(datos, p)).filter(Boolean)
    .sort((a, b) => Number(b.ciExacto) - Number(a.ciExacto) || b.puntuacion - a.puntuacion || Number(a.id) - Number(b.id))
    .map(({ puntuacion, ...p }) => p);
}
function errorPosibleDuplicado(duplicados) {
  const error = new Error("Posible duplicado: revisa los clientes existentes antes de crear uno nuevo.");
  error.code = "POSIBLE_DUPLICADO";
  error.duplicados = duplicados;
  return error;
}

exports.createPersonQuick = async (personData) => {
  const { nombres, apellidos, ci, telefono, fechaNacimiento, confirmarDuplicadosIds } = personData;
  if (![nombres, apellidos, ci].every((v) => typeof v === "string" && v.trim()) || !normalizarCI(ci)) {
    throw new Error("Nombres, apellidos y CI son obligatorios");
  }
  if (telefono != null && typeof telefono !== "string") throw new Error("Teléfono inválido");
  if ([nombres, apellidos, ci, telefono || ""].some((v) => v.length > 255)) throw new Error("Datos del cliente demasiado largos");

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Serializa altas de personas mientras se comprueban duplicados y se inserta.
    await client.query("LOCK TABLE personas IN SHARE ROW EXCLUSIVE MODE");
    const duplicados = await buscarPosiblesDuplicados(client, personData);
    const idsConfirmados = new Set(Array.isArray(confirmarDuplicadosIds) ? confirmarDuplicadosIds.map(String) : []);
    const confirmacionValida = duplicados.length > 0 && duplicados.every((p) => idsConfirmados.has(String(p.id))) && idsConfirmados.size === duplicados.length;
    if (duplicados.some((p) => p.ciExacto) || (duplicados.length > 0 && !confirmacionValida)) {
      throw errorPosibleDuplicado(duplicados);
    }
    const fechaNac = fechaNacimiento ? toYMD(fechaNacimiento) : null;
    const result = await client.query(
      `INSERT INTO personas (nombres, apellidos, ci, telefono, fecha_nacimiento, estado)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, nombres, apellidos, ci, telefono, fecha_nacimiento`,
      [nombres, apellidos, ci, telefono || null, fechaNac, ESTADO.personas]
    );
    await client.query("COMMIT");
    return { alreadyExists: false, persona: result.rows[0] };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};
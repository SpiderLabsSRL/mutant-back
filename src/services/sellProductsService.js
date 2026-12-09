// src/services/sellProductsService.js
const { query, pool } = require("../../db");
const { rutaImagen } = require("../utils/imagenes");
const { registrarCobroEnCaja, round2 } = require("../utils/cajaMovimientos");

// ============================================
// HELPER: Obtiene sucursal y caja del usuario
// - Si el user es admin y llega sucursalId, usa esa sucursal
//   y la caja abierta por él (o la primera caja de esa sucursal).
// - Si es empleado normal, usa empleados.sucursal_id + empleado_caja.
// ============================================
const resolveUserContext = async (userId, sucursalId = null, usuario = null) => {
  // El usuario de la sesión ya trae empleado, rol, sucursal y caja
  // (loginmiddleware): no hace falta volver a consultarlo.
  const deSesion =
    usuario && usuario.idempleado && Number(usuario.idusuario) === Number(userId);
  let empleado_id, rol, sucursal_empleado, caja_empleado;
  if (deSesion) {
    empleado_id = usuario.idempleado;
    rol = usuario.rol;
    sucursal_empleado = usuario.idsucursal;
    caja_empleado = usuario.idcaja;
  } else {
    const userQuery = `
      SELECT 
        e.id as empleado_id,
        e.rol,
        e.sucursal_id as sucursal_empleado,
        ec.caja_id as caja_empleado
      FROM empleados e
      JOIN usuarios u ON e.id = u.empleado_id
      LEFT JOIN empleado_caja ec ON e.id = ec.empleado_id AND ec.estado = 1
      WHERE u.id = $1
      LIMIT 1
    `;

    const userResult = await query(userQuery, [userId]);

    if (userResult.rows.length === 0) {
      throw new Error("Usuario no encontrado o no es un empleado");
    }

    ({ empleado_id, rol, sucursal_empleado, caja_empleado } =
      userResult.rows[0]);
  }

  // 🔥 ADMIN: resolver sucursal y caja a partir de la sucursal elegida
  if (rol === "admin") {
    const sucursalFinal = Number(sucursalId);
    if (!sucursalFinal) {
      throw new Error("Selecciona la sucursal en la que vas a trabajar");
    }

    // Caja abierta por el admin en esa sucursal o, si no tiene, la primera
    // de la sucursal (la validación de "abierta" se hace luego). Una consulta.
    const cajaResult = await query(
      `
      SELECT c.id
      FROM cajas c
      WHERE c.sucursal_id = $1
      ORDER BY
        COALESCE(c.estado_caja = 'abierta' AND (
            SELECT mc.usuario_id
            FROM movimientos_caja mc
            WHERE mc.caja_id = c.id
              AND mc.tipo IN ('apertura', 'cierre')
            ORDER BY mc.fecha DESC, mc.id DESC
            LIMIT 1
          ) = $2, false) DESC,
        c.id ASC
      LIMIT 1
      `,
      [sucursalFinal, userId]
    );

    const cajaId = cajaResult.rows[0]?.id ?? null;


    return {
      empleado_id,
      rol,
      sucursal_id: sucursalFinal,
      caja_id: cajaId,
    };
  }

  // 🔥 NO ADMIN: flujo original
  return {
    empleado_id,
    rol,
    sucursal_id: sucursal_empleado,
    caja_id: caja_empleado,
  };
};

// ============================================
// GET PRODUCTS
// ============================================
const getProducts = async (userId, sucursalId = null, usuario = null) => {
  try {
    const ctx = await resolveUserContext(userId, sucursalId, usuario);
    const { sucursal_id } = ctx;

    if (!sucursal_id) {
      throw new Error("Usuario sin sucursal asignada");
    }

    const productsQuery = `
      SELECT 
        p.id as idproducto,
        p.nombre,
        p.precio_venta,
        p.codigo,
        CASE WHEN octet_length(p.imagen) > 16 THEN md5(p.imagen) END AS imagen_version,
        ps.stock,
        ps.stock_minimo,
        CASE WHEN ps.stock IS NULL THEN true ELSE false END as sin_stock
      FROM producto_sucursal ps
      JOIN productos p ON ps.producto_id = p.id
      WHERE ps.sucursal_id = $1 AND p.estado = 1
      ORDER BY p.nombre
    `;

    const productsResult = await query(productsQuery, [sucursal_id]);

    const products = productsResult.rows.map((product) => {
      const stockValue = product.sin_stock ? 9999 : product.stock || 0;

      return {
        idproducto: product.idproducto,
        nombre: product.nombre,
        precio_venta: product.precio_venta,
        stock: stockValue,
        sin_stock: product.sin_stock,
        codigo_barras: product.codigo || null,
        imagen: rutaImagen(product.idproducto, product.imagen_version),
      };
    });

    return products;
  } catch (error) {
    console.error("Error en getProducts service:", error);
    throw new Error(error.message || "Error al obtener los productos");
  }
};

// ============================================
// GET CASH REGISTER STATUS
// ============================================
const getCashRegisterStatus = async (userId, sucursalId = null, usuario = null) => {
  try {
    const ctx = await resolveUserContext(userId, sucursalId, usuario);
    const { caja_id } = ctx;

    if (!caja_id) {
      throw new Error("No hay caja activa para esta sucursal");
    }

    const cajaQuery = `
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
    `;

    const cajaResult = await query(cajaQuery, [caja_id]);

    if (cajaResult.rows.length === 0) {
      return {
        estado: "cerrada",
        caja_id: caja_id,
        mensaje: "No se encontró la caja",
      };
    }

    const caja = cajaResult.rows[0];

    return {
      estado_caja_id: null,
      caja_id: caja.caja_id,
      estado: caja.estado,
      monto_inicial: parseFloat(caja.monto_inicial) || 0,
      monto_final: parseFloat(caja.monto_final) || 0,
      monto_qr: parseFloat(caja.monto_qr) || 0,
      usuario_id: caja.usuario_id,
      nombre_caja: caja.nombre_caja,
    };
  } catch (error) {
    console.error("Error en getCashRegisterStatus service:", error);
    throw new Error(error.message || "Error al obtener el estado de la caja");
  }
};

// ============================================
// VALIDATE COUPON
// ============================================
const validateCoupon = async (userId, codigo, sucursalId = null, usuario = null) => {
  try {
    if (!codigo || !codigo.trim()) {
      throw new Error("Código de cupón requerido");
    }

    const ctx = await resolveUserContext(userId, sucursalId, usuario);
    const { sucursal_id } = ctx;

    if (!sucursal_id) {
      throw new Error("Usuario sin sucursal asignada");
    }

    const cuponQuery = `
      SELECT 
        c.id,
        c.codigo,
        c.tipo,
        c.valor_descuento,
        c.descripcion,
        c.fecha_inicio,
        c.fecha_fin,
        c.usos,
        c.usos_maximos,
        c.aplica_servicios,
        c.aplica_productos,
        c.estado
      FROM cupones c
      WHERE UPPER(c.codigo) = UPPER($1)
    `;

    const cuponResult = await query(cuponQuery, [codigo.trim()]);

    if (cuponResult.rows.length === 0) {
      throw new Error("Cupón no encontrado");
    }

    const cupon = cuponResult.rows[0];

    if (cupon.estado !== 1) {
      throw new Error("El cupón no está activo");
    }

    if (!cupon.aplica_productos) {
      throw new Error("Este cupón solo aplica a servicios, no a productos");
    }

    const sucursalesQuery = `
      SELECT sucursal_id
      FROM cupon_sucursal
      WHERE cupon_id = $1
    `;

    const sucursalesResult = await query(sucursalesQuery, [cupon.id]);
    const sucursalesIds = sucursalesResult.rows.map((r) => r.sucursal_id);

    if (sucursalesIds.length > 0 && !sucursalesIds.includes(sucursal_id)) {
      throw new Error("El cupón no está disponible en esta sucursal");
    }

    const hoy = new Date();
    hoy.setHours(0, 0, 0, 0);
    const inicio = new Date(cupon.fecha_inicio);
    inicio.setHours(0, 0, 0, 0);
    const fin = new Date(cupon.fecha_fin);
    fin.setHours(23, 59, 59, 999);

    if (hoy < inicio) {
      throw new Error("El cupón aún no está vigente");
    }

    if (hoy > fin) {
      throw new Error("El cupón ha expirado");
    }

    if (cupon.usos_maximos > 0 && cupon.usos >= cupon.usos_maximos) {
      throw new Error("El cupón ha alcanzado su límite de usos");
    }

    return {
      id: cupon.id.toString(),
      codigo: cupon.codigo,
      tipo: cupon.tipo,
      valor: parseFloat(cupon.valor_descuento),
      descripcion: cupon.descripcion || "",
      fechaInicio: cupon.fecha_inicio,
      fechaExpiracion: cupon.fecha_fin,
      usosMaximos: cupon.usos_maximos,
      usosActuales: cupon.usos,
      aplicableA: [
        ...(cupon.aplica_servicios ? ["servicios"] : []),
        ...(cupon.aplica_productos ? ["productos"] : []),
      ],
    };
  } catch (error) {
    console.error("Error en validateCoupon:", error);
    throw error;
  }
};

// ============================================
// PROCESS SALE — con soporte admin/sucursal
// ============================================
const processSale = async (userId, saleData, sucursalId = null) => {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    // 1. Resolver sucursal, empleado y caja
    const userQuery = `
      SELECT 
        e.id as empleado_id,
        e.rol,
        e.sucursal_id as sucursal_empleado,
        ec.caja_id as caja_empleado
      FROM empleados e
      JOIN usuarios u ON e.id = u.empleado_id
      LEFT JOIN empleado_caja ec ON e.id = ec.empleado_id AND ec.estado = 1
      WHERE u.id = $1
      LIMIT 1
    `;

    const userResult = await client.query(userQuery, [userId]);

    if (userResult.rows.length === 0) {
      throw new Error("Usuario no encontrado o no es un empleado");
    }

    const { empleado_id, rol, sucursal_empleado, caja_empleado } =
      userResult.rows[0];

    let sucursal_id;
    let caja_id;

    if (rol === "admin") {
      sucursal_id = Number(sucursalId);
      if (!sucursal_id) {
        throw new Error("Selecciona la sucursal en la que vas a trabajar");
      }

      // Caja abierta por el admin o, si no, la primera de la sucursal
      const cajaResult = await client.query(
        `
        SELECT c.id
        FROM cajas c
        WHERE c.sucursal_id = $1
        ORDER BY
          COALESCE(c.estado_caja = 'abierta' AND (
              SELECT mc.usuario_id
              FROM movimientos_caja mc
              WHERE mc.caja_id = c.id
                AND mc.tipo IN ('apertura', 'cierre')
              ORDER BY mc.fecha DESC, mc.id DESC
              LIMIT 1
            ) = $2, false) DESC,
          c.id ASC
        LIMIT 1
        `,
        [sucursal_id, userId]
      );
      if (cajaResult.rows.length > 0) {
        caja_id = cajaResult.rows[0].id;
      }
    } else {
      sucursal_id = sucursal_empleado;
      caja_id = caja_empleado;
    }

    if (!sucursal_id) {
      throw new Error("Usuario sin sucursal asignada");
    }

    if (!caja_id) {
      throw new Error("No hay caja activa para esta sucursal");
    }

    // 2. Verificar caja abierta
    const cajaQuery = `
      SELECT estado_caja, COALESCE(total, 0) as total_actual
      FROM cajas 
      WHERE id = $1 
      FOR UPDATE
    `;

    const cajaResult = await client.query(cajaQuery, [caja_id]);

    if (cajaResult.rows.length === 0) {
      throw new Error("Caja no encontrada");
    }

    const cajaActual = cajaResult.rows[0];

    if (cajaActual.estado_caja !== "abierta") {
      throw new Error("La caja no está abierta para realizar ventas");
    }

    // 3. Validar stock
    //    - cantidad debe ser un entero > 0 (una cantidad negativa sumaba stock)
    //    - se suman las líneas repetidas del mismo producto antes de validar
    //      (antes cada línea se validaba contra el stock completo)
    //    - FOR UPDATE bloquea la fila para que dos ventas simultáneas no
    //      vendan el mismo stock
    const preciosReales = new Map();
    const cantidadesPorProducto = new Map();
    for (const producto of saleData.productos) {
      const cantidad = Number(producto.cantidad);
      if (!Number.isInteger(cantidad) || cantidad <= 0) {
        throw new Error("La cantidad de cada producto debe ser un entero mayor a 0");
      }
      const productoId = Number(producto.producto_id);
      cantidadesPorProducto.set(
        productoId,
        (cantidadesPorProducto.get(productoId) || 0) + cantidad
      );
    }

    // Todos los productos del carrito en UNA consulta (antes una por producto)
    const productosResult = await client.query(
      `SELECT
         ps.producto_id,
         p.nombre,
         p.precio_venta,
         ps.stock,
         ps.stock IS NULL as sin_stock
       FROM producto_sucursal ps
       JOIN productos p ON ps.producto_id = p.id
       WHERE ps.producto_id = ANY($1::int[]) AND ps.sucursal_id = $2
       ORDER BY ps.producto_id
       FOR UPDATE OF ps`,
      [[...cantidadesPorProducto.keys()], sucursal_id]
    );
    const infoProductos = new Map(
      productosResult.rows.map((r) => [Number(r.producto_id), r])
    );
    const productosConStock = new Set();

    for (const [productoId, cantidadTotal] of cantidadesPorProducto.entries()) {
      const productInfo = infoProductos.get(productoId);

      if (!productInfo) {
        throw new Error("Producto no encontrado en la sucursal");
      }

      if (!productInfo.sin_stock) productosConStock.add(productoId);
      preciosReales.set(productoId, Number(productInfo.precio_venta));

      if (!productInfo.sin_stock) {
        const currentStock = productInfo.stock || 0;
        if (currentStock < cantidadTotal) {
          throw new Error(
            `Stock insuficiente para ${productInfo.nombre}. Disponible: ${currentStock}, Solicitado: ${cantidadTotal}`
          );
        }
      }
    }

    // 3b. El precio y los totales se calculan aquí: no se confía en los del
    //     navegador (se podía vender a cualquier precio editando la petición)
    let subtotalReal = 0;
    for (const producto of saleData.productos) {
      const precio = preciosReales.get(Number(producto.producto_id));
      producto.precio_unitario = precio;
      producto.subtotal = round2(precio * Number(producto.cantidad));
      subtotalReal = round2(subtotalReal + producto.subtotal);
    }
    const descuentoVenta = round2(saleData.descuento || 0);
    const totalReal = round2(subtotalReal - descuentoVenta);
    if (descuentoVenta < 0 || totalReal < 0) {
      throw new Error("El descuento no es válido");
    }
    if (Math.abs(totalReal - Number(saleData.total)) > 0.01) {
      throw new Error(
        "El total no coincide con los precios actuales. Recarga la página."
      );
    }
    if (!["efectivo", "qr", "mixto"].includes(saleData.forma_pago)) {
      throw new Error("Forma de pago inválida");
    }
    if (
      saleData.forma_pago === "mixto" &&
      (Number(saleData.monto_efectivo) < 0 ||
        Number(saleData.monto_qr) < 0 ||
        Math.abs(
          Number(saleData.monto_efectivo) + Number(saleData.monto_qr) - totalReal
        ) > 0.01)
    ) {
      throw new Error("Efectivo y QR deben sumar el total");
    }
    saleData.subtotal = subtotalReal;
    saleData.descuento = descuentoVenta;
    saleData.total = totalReal;

    // 4. Validar cupón
    let cuponId = null;
    if (saleData.cupon_codigo) {
      const cuponQuery = `
        SELECT 
          c.id,
          c.codigo,
          c.tipo,
          c.valor_descuento,
          c.usos,
          c.usos_maximos,
          c.fecha_inicio,
          c.fecha_fin,
          c.aplica_servicios,
          c.aplica_productos,
          c.estado
        FROM cupones c
        WHERE UPPER(c.codigo) = UPPER($1)
      `;

      const cuponResult = await client.query(cuponQuery, [
        saleData.cupon_codigo.trim(),
      ]);

      if (cuponResult.rows.length === 0) {
        throw new Error("Cupón no encontrado");
      }

      const cupon = cuponResult.rows[0];

      if (cupon.estado !== 1) {
        throw new Error("El cupón no está activo");
      }

      if (!cupon.aplica_productos) {
        throw new Error("Este cupón solo aplica a servicios, no a productos");
      }

      const sucursalesQuery = `
        SELECT sucursal_id 
        FROM cupon_sucursal 
        WHERE cupon_id = $1
      `;

      const sucursalesResult = await client.query(sucursalesQuery, [cupon.id]);
      const sucursalesIds = sucursalesResult.rows.map((r) => r.sucursal_id);

      if (sucursalesIds.length > 0 && !sucursalesIds.includes(sucursal_id)) {
        throw new Error("El cupón no está disponible en esta sucursal");
      }

      const hoy = new Date();
      hoy.setHours(0, 0, 0, 0);
      const inicio = new Date(cupon.fecha_inicio);
      inicio.setHours(0, 0, 0, 0);
      const fin = new Date(cupon.fecha_fin);
      fin.setHours(23, 59, 59, 999);

      if (hoy < inicio) {
        throw new Error("El cupón aún no está vigente");
      }

      if (hoy > fin) {
        throw new Error("El cupón ha expirado");
      }

      if (cupon.usos_maximos > 0 && cupon.usos >= cupon.usos_maximos) {
        throw new Error("El cupón ha alcanzado su límite de usos");
      }

      await client.query(
        `SELECT id FROM cupones WHERE id = $1 FOR UPDATE`,
        [cupon.id]
      );

      cuponId = cupon.id;

      await client.query(
        `UPDATE cupones SET usos = usos + 1 WHERE id = $1`,
        [cuponId]
      );
    }

    // 5. Insertar venta
    const insertSaleQuery = `
      INSERT INTO ventas_productos (
        subtotal, descuento, descripcion_descuento, total, 
        forma_pago, detalle_pago, sucursal_id, empleado_id, caja_id, 
        cupon_id, fecha
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, TIMEZONE('America/La_Paz', NOW()))
      RETURNING id
    `;

    const saleValues = [
      saleData.subtotal,
      saleData.descuento,
      saleData.descripcion_descuento || "",
      saleData.total,
      saleData.forma_pago,
      saleData.detalle_pago || "",
      sucursal_id,
      empleado_id,
      caja_id,
      cuponId,
    ];

    const saleResult = await client.query(insertSaleQuery, saleValues);
    const ventaId = saleResult.rows[0].id;

    // 6. Detalles y stock: todas las líneas en una inserción y todo el
    //    stock en una actualización (antes eran 3 consultas por producto)
    await client.query(
      `INSERT INTO detalle_venta_productos (
         venta_producto_id, producto_id, cantidad, precio_unitario, subtotal
       )
       SELECT $1, d.producto_id, d.cantidad, d.precio_unitario, d.subtotal
       FROM unnest($2::int[], $3::int[], $4::numeric[], $5::numeric[])
         WITH ORDINALITY AS d(producto_id, cantidad, precio_unitario, subtotal, orden)
       ORDER BY d.orden`,
      [
        ventaId,
        saleData.productos.map((p) => Number(p.producto_id)),
        saleData.productos.map((p) => Number(p.cantidad)),
        saleData.productos.map((p) => p.precio_unitario),
        saleData.productos.map((p) => p.subtotal),
      ]
    );

    const descontar = [...cantidadesPorProducto.entries()].filter(([id]) =>
      productosConStock.has(id)
    );
    if (descontar.length > 0) {
      const updateStock = await client.query(
        `UPDATE producto_sucursal ps
         SET stock = ps.stock - d.cantidad
         FROM unnest($1::int[], $2::int[]) AS d(producto_id, cantidad)
         WHERE ps.producto_id = d.producto_id
           AND ps.sucursal_id = $3
           AND ps.stock >= d.cantidad`,
        [descontar.map(([id]) => id), descontar.map(([, c]) => c), sucursal_id]
      );
      if (updateStock.rowCount !== descontar.length) {
        throw new Error("Stock insuficiente al descontar el producto");
      }
    }

    // 7. Movimientos de caja: parte efectivo → caja efectivo, parte QR → caja QR
    await registrarCobroEnCaja(client, {
      cajaId: caja_id,
      usuarioId: userId,
      formaPago: saleData.forma_pago,
      monto: saleData.total,
      montoEfectivo: saleData.monto_efectivo,
      montoQr: saleData.monto_qr,
      descripcion: `Venta #${ventaId} - Productos`,
      ventaProductoId: ventaId,
      mensajeCajaCerrada: "La caja no está abierta para realizar ventas",
    });

    await client.query("COMMIT");

    return {
      idventa: ventaId,
      mensaje: "Venta procesada correctamente",
    };
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Error en processSale service:", error);

    if (
      error.message.includes("stock insuficiente") ||
      error.message.includes("Stock insuficiente")
    ) {
      throw new Error(error.message);
    } else if (error.message.includes("caja no está abierta")) {
      throw new Error("La caja no está abierta. No se pueden realizar ventas.");
    } else if (error.message.includes("no hay caja activa")) {
      throw new Error("No hay caja activa para esta sucursal.");
    } else if (error.message.includes("usuario no encontrado")) {
      throw new Error(
        "Error de autenticación. Por favor, inicie sesión nuevamente."
      );
    } else if (error.message.includes("Cupón")) {
      throw new Error(error.message);
    } else {
      throw new Error("Error al procesar la venta: " + error.message);
    }
  } finally {
    client.release();
  }
};

module.exports = {
  getProducts,
  getCashRegisterStatus,
  processSale,
  validateCoupon,
};
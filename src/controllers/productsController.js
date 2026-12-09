const productsService = require("../services/productsService");
const { imagenesConDominio, tipoImagen } = require("../utils/imagenes");
const { query } = require("../../db");

// ============================================
// HELPER: Resolver el usuario de la BD a partir de req.user
// ============================================
async function resolveUsuarioId(req) {
  // 1) Si el token ya trae idusuario o id directo
  if (req.user?.idusuario) return req.user.idusuario;
  if (req.user?.id && !req.user?.idempleado && !req.user?.empleado_id) {
    return req.user.id;
  }

  // 2) Si trae idempleado / empleado_id, buscar el usuario asociado
  const empleadoId = req.user?.idempleado || req.user?.empleado_id;
  if (empleadoId) {
    try {
      const r = await query(
        `SELECT id FROM usuarios WHERE empleado_id = $1 AND estado = 1 LIMIT 1`,
        [empleadoId]
      );
      if (r.rows.length > 0) return r.rows[0].id;
    } catch (err) {
      console.error("Error resolviendo usuario desde empleado:", err);
    }
  }

  // 3) Fallback: si req.user tiene username, buscar por username
  if (req.user?.username) {
    try {
      const r = await query(
        `SELECT id FROM usuarios WHERE username = $1 AND estado = 1 LIMIT 1`,
        [req.user.username]
      );
      if (r.rows.length > 0) return r.rows[0].id;
    } catch (err) {
      console.error("Error resolviendo usuario desde username:", err);
    }
  }

  return null;
}

const getProducts = async (req, res) => {
  try {
    const { sucursal } = req.query;
    const products = await productsService.getAllProducts(sucursal);
    res.json(imagenesConDominio(req, products));
  } catch (error) {
    console.error("Error en getProducts:", error);
    res.status(500).json({ error: error.message });
  }
};

// Imagen de un producto. Pública (se usa en <img>, que no manda token) y
// guardada en caché por el navegador: la URL cambia (?v=) si cambia la imagen.
const getProductImage = async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(404).end();
    const imagen = await productsService.getProductImage(id);
    if (!imagen) return res.status(404).end();
    res.set({
      "Content-Type": tipoImagen(imagen),
      "Cache-Control": req.query.v
        ? "public, max-age=31536000, immutable"
        : "public, max-age=300",
      "Cross-Origin-Resource-Policy": "cross-origin",
    });
    res.send(imagen);
  } catch (error) {
    console.error("Error al obtener la imagen:", error.message);
    res.status(500).end();
  }
};

const getProductById = async (req, res) => {
  try {
    const { id } = req.params;
    const product = await productsService.getProductById(id);
    if (!product) {
      return res.status(404).json({ error: "Producto no encontrado" });
    }
    res.json(imagenesConDominio(req, product));
  } catch (error) {
    console.error("Error en getProductById:", error);
    res.status(500).json({ error: error.message });
  }
};

const createProduct = async (req, res) => {
  try {
    const {
      nombre,
      precio_venta,
      sucursales,
      stock_por_sucursal,
      sin_stock,
      precio_compra,
      codigo,
      stock_minimo_por_sucursal,
      imagen,
      landing,
    } = req.body;

    if (!nombre || !precio_venta) {
      return res.status(400).json({ error: "Nombre y precio_venta son obligatorios" });
    }

    if (!sucursales || !Array.isArray(sucursales) || sucursales.length === 0) {
      return res.status(400).json({ error: "Debe seleccionar al menos una sucursal" });
    }

    if (parseFloat(precio_venta) <= 0) {
      return res.status(400).json({ error: "El precio de venta debe ser mayor a 0" });
    }

    if (precio_compra !== undefined && precio_compra !== null && parseFloat(precio_compra) <= 0) {
      return res.status(400).json({ error: "El precio de compra debe ser mayor a 0" });
    }

    const newProduct = await productsService.createProduct({
      nombre,
      precio_venta,
      sucursales,
      stock_por_sucursal,
      sin_stock: sin_stock || false,
      precio_compra,
      codigo,
      stock_minimo_por_sucursal,
      imagen,
      landing: landing || false,
    });

    res.status(201).json(imagenesConDominio(req, newProduct));
  } catch (error) {
    console.error("Error en createProduct:", error);
    res.status(500).json({ error: error.message });
  }
};

const updateProduct = async (req, res) => {
  try {
    const { id } = req.params;
    const {
      nombre,
      precio_venta,
      sucursales,
      stock_por_sucursal,
      sin_stock,
      precio_compra,
      codigo,
      stock_minimo_por_sucursal,
      imagen,
      landing,
    } = req.body;

    if (!nombre || !precio_venta) {
      return res.status(400).json({ error: "Nombre y precio_venta son obligatorios" });
    }

    if (!sucursales || !Array.isArray(sucursales) || sucursales.length === 0) {
      return res.status(400).json({ error: "Debe seleccionar al menos una sucursal" });
    }

    if (parseFloat(precio_venta) <= 0) {
      return res.status(400).json({ error: "El precio de venta debe ser mayor a 0" });
    }

    if (precio_compra !== undefined && precio_compra !== null && parseFloat(precio_compra) <= 0) {
      return res.status(400).json({ error: "El precio de compra debe ser mayor a 0" });
    }

    const updatedProduct = await productsService.updateProduct(id, {
      nombre,
      precio_venta,
      sucursales,
      stock_por_sucursal,
      sin_stock: sin_stock || false,
      precio_compra,
      codigo,
      stock_minimo_por_sucursal,
      imagen,
      landing,
    });

    res.json(imagenesConDominio(req, updatedProduct));
  } catch (error) {
    console.error("Error en updateProduct:", error);
    res.status(500).json({ error: error.message });
  }
};

const deleteProduct = async (req, res) => {
  try {
    const { id } = req.params;
    await productsService.deleteProduct(id);
    res.status(204).send();
  } catch (error) {
    console.error("Error en deleteProduct:", error);
    res.status(500).json({ error: error.message });
  }
};

const toggleProductStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const updatedProduct = await productsService.toggleProductStatus(id);

    if (!updatedProduct) {
      return res.status(404).json({ error: "Producto no encontrado" });
    }

    res.json(imagenesConDominio(req, updatedProduct));
  } catch (error) {
    console.error("Error en toggleProductStatus:", error);
    res.status(500).json({ error: error.message });
  }
};

const toggleProductLanding = async (req, res) => {
  try {
    const { id } = req.params;
    const updatedProduct = await productsService.toggleProductLanding(id);

    if (!updatedProduct) {
      return res.status(404).json({ error: "Producto no encontrado" });
    }

    res.json(imagenesConDominio(req, updatedProduct));
  } catch (error) {
    console.error("Error en toggleProductLanding:", error);
    res.status(500).json({ error: error.message });
  }
};

const getProductStock = async (req, res) => {
  try {
    const { id } = req.params;
    const { sucursal } = req.query;
    const stock = await productsService.getProductStock(id, sucursal);
    res.json(stock);
  } catch (error) {
    console.error("Error en getProductStock:", error);
    res.status(500).json({ error: error.message });
  }
};

// ✅ addStock ahora resuelve el usuario y lo pasa al servicio
const addStock = async (req, res) => {
  try {
    const { id } = req.params;
    const { sucursal_id, cantidad } = req.body;

    if (!sucursal_id) {
      return res.status(400).json({ error: "sucursal_id es obligatorio" });
    }

    if (!cantidad || cantidad <= 0) {
      return res.status(400).json({ error: "cantidad debe ser mayor a 0" });
    }

    // ✅ Resolver usuario autenticado desde req.user
    const usuarioId = await resolveUsuarioId(req);

    if (!usuarioId) {
      return res.status(401).json({
        error:
          "No se pudo identificar al usuario autenticado. Vuelve a iniciar sesión.",
      });
    }

    const result = await productsService.addStock(
      id,
      sucursal_id,
      cantidad,
      usuarioId
    );

    res.status(200).json({
      message: "Stock agregado correctamente",
      ...result,
    });
  } catch (error) {
    console.error("Error en addStock:", error);
    res.status(500).json({ error: error.message });
  }
};

const getSucursales = async (req, res) => {
  try {
    const sucursales = await productsService.getSucursales();
    res.json(sucursales);
  } catch (error) {
    console.error("Error en getSucursales:", error);
    res.status(500).json({ error: error.message });
  }
};

module.exports = {
  getProductImage,
  getProducts,
  getProductById,
  createProduct,
  updateProduct,
  deleteProduct,
  toggleProductStatus,
  toggleProductLanding,
  getProductStock,
  addStock,
  getSucursales,
};
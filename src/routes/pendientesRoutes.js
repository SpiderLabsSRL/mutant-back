// routes/pendientesRoutes.js
const express = require("express");
const router = express.Router();
const { paramSucursal, cajaPermitida } = require("../middleware/seguridad");
const PendientesController = require("../controllers/PendientesController");

router.param("sucursalId", paramSucursal);

// Obtener todos los pagos pendientes
router.get("/:sucursalId", PendientesController.getPagosPendientes);

// Registrar un pago
router.post("/:pagoId/pago", cajaPermitida,  PendientesController.registrarPago);

// Cancelar pago pendiente
router.put("/:pagoId/cancelar", PendientesController.cancelarPagoPendiente);

module.exports = router;
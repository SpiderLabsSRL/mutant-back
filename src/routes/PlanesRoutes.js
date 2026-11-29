// src/routes/PlanesRoutes.js
const express = require("express");
const router = express.Router();
const { soloAdmin } = require("../middleware/seguridad");
const planesController = require("../controllers/PlanesController");

// ============================================
// RUTAS DE PLANES
// ============================================
// Pública: la usa UptimeRobot para mantener despierto el servidor
router.get("/", planesController.getPlanes);
router.get("/activos", planesController.getPlanesActivos);
router.post("/", soloAdmin,  planesController.createPlan);
router.put("/:id", soloAdmin,  planesController.updatePlan);
router.delete("/:id", soloAdmin,  planesController.deletePlan);
router.patch("/:id/toggle-status", soloAdmin,  planesController.togglePlanStatus);
router.get("/tipos-duracion", planesController.getTiposDuracion);
router.get("/:id/sucursales", planesController.getSucursalesByPlan);
router.put("/:id/sucursales", soloAdmin,  planesController.updatePlanSucursales);

// ============================================
// RUTAS DE TIENDA (productos con landing=true)
// ============================================
router.get("/tienda/productos", planesController.getProductosLanding);
router.get("/tienda/productos/:id", planesController.getProductoById);

module.exports = router;
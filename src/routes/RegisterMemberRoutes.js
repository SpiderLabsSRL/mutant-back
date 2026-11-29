const express = require("express");
const router = express.Router();
const { paramSucursal, paramCaja, cajaPermitida } = require("../middleware/seguridad");
const RegisterMemberController = require("../controllers/RegisterMemberController");

router.param("sucursalId", paramSucursal);
router.param("cajaId", paramCaja);

// Obtener servicios por sucursal
router.get("/services/sucursal/:sucursalId", RegisterMemberController.getServicesByBranch);

// Buscar personas
router.get("/people/search", RegisterMemberController.searchPeople);

// Obtener suscripciones activas de una persona
router.get("/subscriptions/active/:personaId", RegisterMemberController.getActiveSubscriptions);

// Verificar estado de caja
router.get("/cash-register/status/:cajaId", RegisterMemberController.getCashRegisterStatus);

// Validar cupón para servicios
router.get("/coupons/validate", RegisterMemberController.validateCoupon);

// Listar cupones disponibles para la sucursal
router.get("/coupons/available/:sucursalId", RegisterMemberController.getAvailableCoupons);

// Registrar nueva inscripción
router.post("/subscriptions/register", cajaPermitida,  RegisterMemberController.registerMember);

// Obtener pagos pendientes de una persona
router.get("/pagos-pendientes/:personaId", RegisterMemberController.getPagosPendientes);

// PUT /pagos-pendientes/:pagoId se quitó: marcaba deudas como pagadas sin
// registrar el dinero en caja. Los pagos van por /pendientes/:pagoId/pago.
// Verificar si una persona tiene huella registrada
router.get("/people/:personaId/has-fingerprint", RegisterMemberController.hasFingerprint);
// Crear persona rápidamente (sin inscripción)
router.post("/people", RegisterMemberController.createPersonQuick);


module.exports = router; 
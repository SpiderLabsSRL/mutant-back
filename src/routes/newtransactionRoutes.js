const express = require("express");
const router = express.Router();
const { paramCaja, cajaPermitida, soloAdmin } = require("../middleware/seguridad");
const newtransactionController = require("../controllers/newtransactionController");

router.param("idCaja", paramCaja);

// Rutas para transacciones (movimientos)
router.get("/transactions/transactions", soloAdmin,  newtransactionController.getTransactions);
router.get("/transactions/transactions/caja/:idCaja", newtransactionController.getTransactionsByCashRegisterAndUser);
router.post("/transactions/transactions", cajaPermitida,  newtransactionController.createTransaction);

// Rutas para estado de caja
router.get("/transactions/estado-caja/:idCaja", newtransactionController.getCashRegisterStatus);

// Ruta para obtener caja asignada al usuario
router.get("/transactions/caja-asignada", newtransactionController.getAssignedCashRegister);

// Rutas para apertura y cierre de caja
router.post("/transactions/apertura-caja", cajaPermitida,  newtransactionController.openCashRegister);
router.post("/transactions/cierre-caja", cajaPermitida,  newtransactionController.closeCashRegister);

module.exports = router;
const express = require("express");
const router = express.Router();
const authController = require("../controllers/logincontroller");
const { authenticate } = require("../middleware/loginmiddleware");
const { limitar } = require("../middleware/seguridad");

const mensaje =
  "Demasiados intentos. Espera unos minutos antes de volver a probar.";
const QUINCE_MIN = 15 * 60 * 1000;

router.post(
  "/login",
  // Por IP: alto, porque toda la recepción comparte la misma IP
  limitar({ max: 60, ventanaMs: QUINCE_MIN, mensaje }),
  // Por usuario desde esa IP: se reinicia al entrar correctamente
  limitar({
    max: 8,
    ventanaMs: QUINCE_MIN,
    soloFallos: true,
    mensaje,
    clave: (req) =>
      `${req.ip}|${String(req.body?.username || "").toLowerCase()}`,
  }),
  authController.login
);
router.get("/verify", authenticate, authController.verifyToken);

module.exports = router;
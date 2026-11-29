// src/routes/sidebarPasswordRoutes.js
const express = require("express");
const router = express.Router();
const { limitar } = require("../middleware/seguridad");
const passwordController = require("../controllers/sidebarPasswordController");

// El login se exige en index.js (soloStaff)
router.post(
  "/change",
  limitar({
    max: 10,
    ventanaMs: 15 * 60 * 1000,
    clave: (req) => String(req.user.idusuario),
    mensaje: "Demasiados intentos. Espera unos minutos.",
  }),
  passwordController.changePassword
);

module.exports = router;

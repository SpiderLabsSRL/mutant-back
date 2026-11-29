const authService = require("../services/loginservice");
const { generateToken } = require("../utils/jwtUtils");

const login = async (req, res) => {
  try {
    const { username, password } = req.body;

    if (
      typeof username !== "string" ||
      typeof password !== "string" ||
      !username ||
      !password
    ) {
      return res.status(400).json({
        success: false,
        message: "Usuario y contraseña son requeridos",
      });
    }

    const user = await authService.authenticateUser(username, password);

    let userResponse = {};

    if (user.userType === "empleado") {
      let horarioPrincipal = null;
      if (user.horarios && user.horarios.length > 0) {
        const horarioLV = user.horarios.find((h) => h.dia_semana === 1);
        if (horarioLV) {
          horarioPrincipal = horarioLV;
        } else {
          horarioPrincipal = user.horarios[0];
        }
      }

      const isAdmin = user.rol === "admin";

      userResponse = {
        idpersona: user.idpersona,
        idempleado: user.idempleado,
        idusuario: user.idusuario,
        idcaja: user.idcaja,
        // 🔥 Admin NO tiene sucursal fija: la elegirá tras el login
        idsucursal: isAdmin ? null : user.idsucursal,
        // 🔥 Bandera para que el frontend sepa que debe pedir sucursal
        needsSucursalSelection: isAdmin,
        isAdmin: isAdmin,
        rol: user.rol,
        hora_ingreso: horarioPrincipal ? horarioPrincipal.hora_ingreso : null,
        hora_salida: horarioPrincipal ? horarioPrincipal.hora_salida : null,
        nombres: user.nombres,
        apellidos: user.apellidos,
        username: user.username,
        userType: user.userType,
        sucursalNombre: isAdmin ? null : user.sucursalNombre,
        horarios: user.horarios,
      };
    } else {
      userResponse = {
        idusuario: user.idusuario,
        idpersona: user.idpersona,
        nombres: user.nombres,
        apellidos: user.apellidos,
        username: user.username,
        rol: user.rol,
        userType: user.userType,
        needsSucursalSelection: false,
        isAdmin: false,
      };
    }

    const token = generateToken({
      id: user.idusuario,
      username: user.username,
      role: user.rol,
      userType: user.userType,
    });

    res.json({
      success: true,
      message: "Autenticación exitosa",
      token,
      user: userResponse,
      expiresIn: "8h",
    });
  } catch (error) {
    console.error("Error en login:", error);
    // Un error de base de datos no debe mostrarse tal cual al navegador
    const esperado = [
      "Usuario o contraseña incorrectos",
      "Usuario inactivo",
      "Sucursal Inactiva",
    ].includes(error.message);
    res.status(esperado ? 401 : 500).json({
      success: false,
      message: esperado ? error.message : "No se pudo iniciar sesión",
      error: process.env.NODE_ENV === "development" ? error.message : undefined,
    });
  }
};

const verifyToken = (req, res) => {
  res.json({
    success: true,
    user: req.user,
  });
};

module.exports = {
  login,
  verifyToken,
};
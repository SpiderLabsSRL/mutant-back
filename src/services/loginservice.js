// src/services/loginservice.js
const { query } = require("../../db");
const bcrypt = require("bcrypt");

const HASH_FALSO = bcrypt.hashSync("usuario-inexistente", 10);

const verificarPassword = async (password, hash) => {
  if (!(await bcrypt.compare(password, hash))) {
    throw new Error("Usuario o contraseña incorrectos");
  }
};

const authenticateUser = async (username, password) => {
  try {
    // Primero buscar en usuarios (empleados)
    let result = await query(
      `SELECT 
        u.id as idusuario,
        u.username,
        u.password_hash as password,
        e.id as idempleado,
        e.rol,
        LEAST(CASE WHEN e.estado = 1 THEN 1 ELSE 0 END,
              CASE WHEN COALESCE(u.estado, 1) = 1 THEN 1 ELSE 0 END) as estado_empleado,
        e.sucursal_id as idsucursal,
        p.id as idpersona,
        p.nombres,
        p.apellidos,
        ec.caja_id as idcaja,
        s.nombre as "sucursalNombre",
        s.estado as estado_sucursal
      FROM usuarios u
      INNER JOIN empleados e ON u.empleado_id = e.id
      INNER JOIN personas p ON e.persona_id = p.id
      LEFT JOIN empleado_caja ec ON e.id = ec.empleado_id AND ec.estado = 1
      LEFT JOIN sucursales s ON e.sucursal_id = s.id 
      WHERE u.username = $1`,
      [username]
    );

    let user = null;
    let userType = 'empleado';

    if (result.rows.length === 0) {
      // Si no es empleado, buscar en usuarios_clientes
      userType = 'cliente';
      result = await query(
        `SELECT 
          id as idusuario,
          username,
          password_hash as password,
          'cliente' as rol,
          1 as estado_empleado
        FROM usuarios_clientes
        WHERE username = $1`, // usuarios_clientes no tiene columna estado
        [username]
      );

      if (result.rows.length === 0) {
        // Mismo mensaje y mismo tiempo que con contraseña incorrecta, para
        // que no se pueda averiguar qué usuarios existen
        await bcrypt.compare(password, HASH_FALSO);
        throw new Error("Usuario o contraseña incorrectos");
      }

      user = result.rows[0];
      user.userType = 'cliente';
      await verificarPassword(password, user.password);
    } else {
      user = result.rows[0];
      user.userType = 'empleado';

      await verificarPassword(password, user.password);

      // 🔥 VALIDACIÓN: Sucursal inactiva (solo para empleados que NO son admin)
      // Los admins pueden iniciar sesión sin importar el estado de su sucursal
      // porque ellos eligen la sucursal después del login.
      if (user.rol !== 'admin' && user.idsucursal) {
        if (user.estado_sucursal !== 1) {
          throw new Error("Sucursal Inactiva");
        }
      }

      // Asegurarnos de que tenemos el nombre de la sucursal
      if (!user.sucursalNombre && user.idsucursal) {
        const sucursalResult = await query(
          "SELECT nombre FROM sucursales WHERE id = $1",
          [user.idsucursal]
        );
        if (sucursalResult.rows.length > 0) {
          user.sucursalNombre = sucursalResult.rows[0].nombre;
        }
      }

      // Obtener horarios para enviar al frontend (solo para información, no para bloquear login)
      if (user.rol !== 'admin') {
        const horariosResult = await query(
          `SELECT dia_semana, hora_ingreso, hora_salida 
           FROM horarios_empleado 
           WHERE empleado_id = $1 
           ORDER BY dia_semana`,
          [user.idempleado]
        );

        user.horarios = horariosResult.rows;
      } else {
        // Para admin, no necesita horarios
        user.horarios = [];
      }
    }

    // Verificar si el usuario está inactivo (solo para empleados)
    if (user.userType === 'empleado' && user.estado_empleado !== 1) {
      throw new Error("Usuario inactivo");
    }

    // Eliminar la contraseña y campos internos del objeto de retorno
    delete user.password;
    delete user.estado_empleado;
    delete user.estado_sucursal;

    return user;
  } catch (error) {
    console.error("Error en authService:", error);
    throw error;
  }
};

module.exports = {
  authenticateUser,
};
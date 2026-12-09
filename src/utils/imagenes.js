// src/utils/imagenes.js
// Las imágenes de productos ya no viajan dentro de las listas (en base64
// pesaban ~250 KB por carga). Cada producto trae una URL propia con la
// versión de la imagen (?v=md5); el navegador la descarga una vez y la
// guarda en caché hasta que la imagen cambie.

// Ruta relativa; el controlador la completa con el dominio del back
const rutaImagen = (id, version) =>
  version ? `/api/products/${id}/imagen?v=${version}` : null;

// Completa las rutas "/api/..." con el dominio desde el que se llamó al back
// (Render en la web, 127.0.0.1 en el escritorio)
const conDominio = (req, imagen) =>
  typeof imagen === "string" && imagen.startsWith("/api/")
    ? `${req.protocol}://${req.get("host")}${imagen}`
    : imagen;

const imagenesConDominio = (req, datos) => {
  const completar = (item) =>
    item && typeof item === "object" && "imagen" in item
      ? { ...item, imagen: conDominio(req, item.imagen) }
      : item;
  return Array.isArray(datos) ? datos.map(completar) : completar(datos);
};

// Una URL de imagen (la que se envió al front) no es una imagen nueva
const esUrlDeImagen = (valor) =>
  typeof valor === "string" &&
  (/^https?:\/\//i.test(valor) || valor.startsWith("/api/"));

// Tipo real según los primeros bytes (se guardaban como "png" siempre)
const tipoImagen = (buf) => {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8) return "image/jpeg";
  if (buf.length >= 8 && buf.toString("hex", 0, 4) === "89504e47") return "image/png";
  if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (buf.length >= 4 && buf.toString("ascii", 0, 3) === "GIF") return "image/gif";
  return "application/octet-stream";
};

module.exports = {
  rutaImagen,
  conDominio,
  imagenesConDominio,
  esUrlDeImagen,
  tipoImagen,
};

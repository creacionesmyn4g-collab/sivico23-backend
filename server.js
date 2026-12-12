/**
 * ============================================================================
 * 🏥 SIVICO23 - Sistema de Vigilancia y Control de Salud Comunitaria
 * Eje Territorial Comunal - UPTAEB
 * 
 * © 2026 - Todos los derechos reservados.
 * 
 * Autores:
 * - Jesús Capo – Arquitectura de Software y Desarrollo Lead
 * - Fernández Ana / Mariño Onelia – Investigación y Concepto Sociocomunitario
 * 
 * Proyecto: SIVICO23
 * Comunidad: Consejo Comunal "Reivindicación del 66" - Bloque 27, 23 de Enero
 * Misión Sucre - Aldea Universitaria "El Panal"
 * Programa Nacional De Formación En Informática (PNFI)
 * Año: 2026
 * 
 * Licencia: Creative Commons Atribución-NoComercial 4.0 Internacional (CC BY-NC 4.0)
 * 
 * Esta licencia permite:
 * - Compartir: Copiar y redistribuir el material en cualquier medio o formato.
 * - Adaptar: Remezclar, transformar y construir a partir del material.
 * 
 * Bajo los siguientes términos:
 * - Atribución: Debe dar crédito de manera adecuada y brindar enlace a la licencia.
 * - No Comercial: No puede hacer uso del material con fines comerciales.
 * ============================================================================
 */

// ============================================================
// SIVICO23 FASE 2 — server.js — Backend Node.js + Express + PostgreSQL
// API REST para sincronización de datos
// ============================================================

// ⚠️ BUG FIX: dotenv DEBE ir PRIMERO antes de cualquier otra cosa
require('dotenv').config();

const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const crypto = require('crypto');
const Joi = require('joi');

// ——— SECTORES VÁLIDOS (Estructura de apoyo) ———
const SECTORES_VALIDOS = [
  'Observatorio', 'La Piedrita', 'Sierra Maestra', 'La Cañada',
  'Zona Central', 'Monte Piedad', 'Zona E', 'Zona F',
  'El Mirador', 'Cristo Rey', 'Santa Rosa', 'La Planicie', 'La Silsa',
  'El Samán'
];

// ——— GEORREFERENCIACIÓN: Coordenadas por Sector (Fase 22) ———
const SECTORES_COORDS = {
  'Observatorio':   { lat: 10.5015, lng: -66.9390 },
  'La Piedrita':    { lat: 10.5041, lng: -66.9314 },
  'Sierra Maestra': { lat: 10.5045, lng: -66.9361 },
  'La Cañada':      { lat: 10.5078, lng: -66.9320 },
  'Zona Central':   { lat: 10.5040, lng: -66.9285 },
  'Monte Piedad':   { lat: 10.5073, lng: -66.9257 },
  'Zona E':         { lat: 10.5052, lng: -66.9310 },
  'Zona F':         { lat: 10.5085, lng: -66.9355 },
  'El Mirador':     { lat: 10.5060, lng: -66.9400 },
  'Cristo Rey':     { lat: 10.5030, lng: -66.9380 },
  'Santa Rosa':     { lat: 10.5090, lng: -66.9300 },
  'La Planicie':    { lat: 10.5000, lng: -66.9350 },
  'La Silsa':       { lat: 10.5120, lng: -66.9380 },
  'El Samán':       { lat: 10.5050, lng: -66.9270 }
};

// ——— HELPER: Calcular edad a partir de fecha_nacimiento ———
const edadDesdeFechaNacimiento = (fechaNac) => {
  if (!fechaNac) return null;
  const hoy = new Date();
  const nacimiento = new Date(fechaNac);
  let edad = hoy.getFullYear() - nacimiento.getFullYear();
  const m = hoy.getMonth() - nacimiento.getMonth();
  if (m < 0 || (m === 0 && hoy.getDate() < nacimiento.getDate())) {
    edad--;
  }
  return edad;
};

// ——— HELPER: Convertir edad (entero) a fecha_nacimiento aproximada ———
const fechaNacimientoDesdeEdad = (edad) => {
  if (edad === null || edad === undefined || isNaN(parseInt(edad))) return null;
  const hoy = new Date();
  return new Date(hoy.getFullYear() - parseInt(edad), 0, 1).toISOString().split('T')[0];
};

// ——— HELPER: Normalizar cédula (quitar letras, puntos, guiones, espacios) ———
const normalizarCedula = (ced) => {
  if (!ced) return null;
  // Convertir a string, quitar todo lo que no sea número y quitar espacios laterales
  return String(ced).replace(/[^0-9]/g, '').trim();
};

const normalizarEmail = (email) => {
  if (!email) return null;
  return String(email).trim().toLowerCase();
};

const normalizarNombre = (str) => {
  if (!str) return null;
  // Quitar signos raros, dejar solo letras y espacios, y capitalizar cada palabra
  return String(str)
    .trim()
    .replace(/[^a-zA-ZáéíóúÁÉÍÓÚñÑ\s]/g, '')
    .split(/\s+/)
    .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ');
};

// ——— HELPER SQL UNIFICADO: Condición Crónica / Prioridad Media ———
const SQL_TIENE_CRONICA_EXISTS = (patientAlias = 'p') => `EXISTS (
  SELECT 1 FROM tratamientos tc
  JOIN registros rc ON tc.registro_id = rc.id
  JOIN patologias_cie10 pcc ON tc.patologia_id = pcc.id
  LEFT JOIN categorias_cie10 cc ON pcc.categoria_id = cc.id
  WHERE rc.paciente_id = ${patientAlias}.id
    AND (
      pcc.codigo IN ('I10', 'E11')
      OR cc.nombre IN ('Cardiovasculares', 'Metabólicas')
    )
)`;

// ——— HELPER: Adaptar fila de paciente para JSON (Patrón Adaptador) ———
const adaptarPaciente = (row) => {
  if (!row) return null;
  const { activo, ...rest } = row;
  
  // Normalizar fecha_nacimiento de forma segura (Date o string)
  let feNacISO = null;
  if (row.fecha_nacimiento) {
    try {
      const d = new Date(row.fecha_nacimiento);
      if (!isNaN(d.getTime())) {
        feNacISO = d.toISOString().split('T')[0];
      } else {
        // Si es un string YYYY-MM-DD ya, lo usamos
        feNacISO = String(row.fecha_nacimiento).split(' ')[0].split('T')[0];
      }
    } catch (e) { feNacISO = null; }
  }

  return {
    ...rest,
    edad: rest.edad || edadDesdeFechaNacimiento(row.fecha_nacimiento),
    fecha_nacimiento: feNacISO,
    sector_nombre: row.sector_nombre || row.sector || null
  };
};

// ——— HELPER: Sincronizar Perfil de Discapacidades (Centralizado) ———
const sincronizarDiscapacidades = async (client, paciente_id, discapacidades) => {
  if (!Array.isArray(discapacidades)) return;

  // 1. Purgar perfiles anteriores (Estrategia Re-sync)
  await client.query('DELETE FROM paciente_discapacidades WHERE paciente_id = $1', [paciente_id]);

  for (const d of discapacidades) {
    // 2. Validación de Integridad (Business Logic)
    if (d.posee_certificado_conapdis && (!d.numero_certificado || d.numero_certificado.trim() === '')) {
      throw new Error(`El diagnóstico ${d.discapacidad_id} requiere número de certificado CONAPDIS.`);
    }

    // 3. Inserción Atómica
    await client.query(
      `INSERT INTO paciente_discapacidades (paciente_id, discapacidad_id, posee_certificado_conapdis, numero_certificado, observaciones)
       VALUES ($1, $2, $3, $4, $5)`,
      [paciente_id, d.discapacidad_id, d.posee_certificado_conapdis || false, d.numero_certificado || null, d.observaciones || null]
    );
  }
};

const app = express();

// Configuración dinámica de Proxies (Requerido para Railway, pero causa error en local)
if (process.env.NODE_ENV === 'production') {
  app.set('trust proxy', 1); // Confía en el primer proxy (Railway/Load Balancer)
} else {
  app.set('trust proxy', false); // En local no hay proxy, evita ERR_ERL_PERMISSIVE_TRUST_PROXY
}
const PORT = process.env.PORT || 3000;

// ——— CONFIGURACIÓN ———
app.use(helmet({ crossOriginResourcePolicy: false }));
app.use(cors({ origin: '*', credentials: true }));
app.use(express.json({ limit: '10mb' }));

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutos
  max: 10, // máximo 10 intentos por IP
  message: { error: 'Demasiados intentos de login. Intente de nuevo en 15 minutos.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const apiLimiter = rateLimit({
  windowMs: 10 * 60 * 1000, // 10 minutos
  max: 100, // máximo 100 peticiones por IP en 10 min
  message: { error: 'Límite de peticiones alcanzado. Por favor, espere 10 minutos.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// ——— CONEXIÓN POSTGRESQL ———
const connectionString = process.env.DATABASE_URL;
const pool = new Pool(
  connectionString
    ? { connectionString, ssl: { rejectUnauthorized: false } }
    : {
      user: process.env.DB_USER || 'sivico23_user',
      host: process.env.DB_HOST || 'localhost',
      database: process.env.DB_NAME || 'sivico23_db',
      password: process.env.DB_PASSWORD || 'sivico23_password',
      port: process.env.DB_PORT || 5432,
    }
);

// Test conexión a PostgreSQL al arrancar y Sincronizar Catálogos
const inicializarBaseDeDatos = async () => {
  try {
    const res = await pool.query('SELECT NOW()');
    console.log('✅ PostgreSQL conectado:', res.rows[0].now);

    // Sincronización Automática de Catálogo de Vacunas (MPPS)
    console.log('[CATÁLOGO] Sincronizando vacunas MPPS...');
    const queryVacunas = `
      INSERT INTO cat_vacunas_mpps (nombre, edad_minima_meses, dosis_totales, descripcion) VALUES
      ('BCG', 0, 1, 'Contra Tuberculosis. Dosis única (Recién Nacido)'),
      ('Hepatitis B RN', 0, 1, 'Dosis RN (primeras 12 horas de vida)'),
      ('Hepatitis B Adulto', 216, 3, 'Esquema de 3 dosis para adultos no vacunados'),
      ('Pentavalente', 2, 5, 'Difteria, Tétanos, Tosferina, Hepatitis B, H. Influenzae b (2, 4, 6 meses + refuerzos)'),
      ('Polio (IPV)', 2, 2, 'Vacuna inactivada contra Poliomielitis. Inyectada (2, 4 meses)'),
      ('Polio (OPV)', 6, 3, 'Vacuna oral contra Poliomielitis. (6 meses + 2 refuerzos)'),
      ('Rotavirus', 2, 2, 'Primera dosis a los 2 meses. Máximo hasta los 6 meses de edad.'),
      ('Neumococo Conjugada', 2, 3, 'Esquema de 2 y 4 meses + refuerzo entre 12 y 15 meses.'),
      ('Neumococo Polisacárida', 24, 1, 'Refuerzo para poblaciones de riesgo a partir de los 2 años.'),
      ('Influenza Estacional', 6, 2, 'Dosis inicial a los 6 meses, refuerzo al mes. Luego anual.'),
      ('Fiebre Amarilla', 12, 1, 'Protección aplicable a partir de los 12 meses de vida.'),
      ('SRP (Trivalente Viral)', 12, 2, 'Sarampión, Rubéola y Parotiditis. (12 meses + refuerzo 5 años)'),
      ('SR (Doble Viral)', 120, 1, 'Sarampión y Rubéola. Refuerzo en edad escolar o campañas.'),
      ('Toxoide Tetánico Diftérico', 120, 5, 'Esquema de 5 dosis para adolescentes y adultos.'),
      ('Meningocócica BC', 3, 2, 'Protección contra Meningitis. Esquema de 2 dosis.'),
      ('Rabia Humana', 0, 5, 'Esquema post-exposición de 5 dosis.'),
      ('Varicela', 12, 2, 'Protección contra Varicela. Esquema de 2 dosis.'),
      ('Hepatitis A', 12, 2, 'Protección contra Hepatitis A. Esquema de 2 dosis.'),
      ('COVID-19', 36, 3, 'Esquema inicial de 2 dosis + refuerzo.')
      ON CONFLICT (nombre) DO NOTHING;
    `;
    await pool.query(queryVacunas);
    console.log('✅ Catálogo de vacunas sincronizado.');

  } catch (err) {
    console.error('❌ Error inicializando base de datos:', err.message);
  }
};
inicializarBaseDeDatos();

// ——— HELPER: Manejo de Errores Estandarizado (Fase 15) ———
const handleError = (res, error, customMsg = 'Error interno del servidor') => {
  console.error(`[ERROR]: ${error.message}`, error.stack);
  // En producción no enviamos el stack ni detalles técnicos sensibles
  const isDev = process.env.NODE_ENV === 'development';
  res.status(500).json({ 
    error: isDev ? error.message : customMsg,
    ...(isDev && { stack: error.stack })
  });
};

// ——— ESQUEMAS DE VALIDACIÓN (JOI - Fase 15) ———
const schemas = {
  jornada: Joi.object({
    titulo: Joi.string().min(5).max(100).required(),
    descripcion: Joi.string().max(150).allow(''),
    fecha: Joi.string().pattern(/^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/).required(),
    lugar: Joi.string().min(3).required(),
    sector: Joi.string().allow('', null)
  }),
  paciente: Joi.object({
    cedula: Joi.string().allow('', null),
    nombre: Joi.string().min(2).required(),
    apellido: Joi.string().allow('', null).default(''),
    edad: Joi.number().min(0).max(120).allow(null),
    fecha_nacimiento: Joi.string().isoDate().allow(null, ''),
    sexo: Joi.string().valid('Masculino', 'Femenino', 'Otro').default('Masculino'),
    telefono: Joi.string().allow('', null),
    sector: Joi.string().allow('', null),
    direccionOrCoord: Joi.string().allow('', null),
    direccion: Joi.string().allow('', null),
    cedula_representante: Joi.string().allow('', null),
    discapacidades: Joi.array().items(Joi.object()).allow(null)
  }).unknown(true)
};

const validateBody = (schemaName) => (req, res, next) => {
  const { error } = schemas[schemaName].validate(req.body, { abortEarly: false });
  if (error) {
    return res.status(400).json({ 
      error: 'Validación fallida', 
      detalles: error.details.map(d => d.message) 
    });
  }
  next();
};

// ——— MIDDLEWARES DE VALIDACIÓN Y ROBUSTEZ (FASE 14) ———

const sanitizarCredenciales = (req, res, next) => {
  if (req.body.cedula) req.body.cedula = normalizarCedula(req.body.cedula);
  if (req.body.email) req.body.email = normalizarEmail(req.body.email);
  if (req.body.paciente_cedula) req.body.paciente_cedula = normalizarCedula(req.body.paciente_cedula);
  if (req.body.nombre) req.body.nombre = normalizarNombre(req.body.nombre);
  if (req.body.apellido) req.body.apellido = normalizarNombre(req.body.apellido);
  next();
};

const validarCuerpoJornada = (req, res, next) => {
  const { titulo, fecha_jornada, lugar } = req.body;
  if (!titulo || !fecha_jornada || !lugar) {
    return res.status(400).json({ error: 'Título, fecha y lugar son obligatorios para programar una jornada.' });
  }
  if (req.body.descripcion && req.body.descripcion.length > 150) {
     return res.status(400).json({ error: 'La descripción no debe exceder los 150 caracteres.' });
  }
  next();
};

// ——— HELPER: Procesar Inserción de Registro Completo (Centralizado Fase 14) ———
const insertarPacienteRegistroCompleto = async (client, usuario_id, data) => {
  const { paciente, tratamientos, observaciones, fecha, codigo } = data;
  
  // 1. Procesar Paciente (Normalización y Upsert)
  let cedula = normalizarCedula(data.paciente_cedula || paciente?.cedula);
  if (cedula === '') cedula = null;

  let fechaNac = paciente?.fecha_nacimiento || paciente?.fechaNacimiento;
  if (fechaNac && String(fechaNac).includes('/')) {
    fechaNac = fechaNac.split('/').reverse().join('-');
  }
  if (!fechaNac) {
    // Si no hay fecha, intentamos deducirla de la edad, si no, usamos la fecha actual (infante recién nacido)
    // para evitar el salto a '2000-01-01' que causa confusiones (edad 26).
    fechaNac = paciente?.edad ? fechaNacimientoDesdeEdad(paciente.edad) : new Date().toISOString().split('T')[0];
  }

  // Obtener sector_id
  let sector_id = null;
  if (paciente?.sector) {
    const resS = await client.query('SELECT id FROM sectores WHERE nombre = $1', [paciente.sector]);
    sector_id = resS.rows[0]?.id || null;
  }

  let cedulaRep = normalizarCedula(paciente?.cedula_representante || data.cedula_representante);
  if (cedulaRep === '') cedulaRep = null;

  let paciente_id;
  if (cedula) {
    const pUpsert = await client.query(
      `INSERT INTO pacientes(cedula, nombre, apellido, fecha_nacimiento, sexo, telefono, sector_id, direccion, cedula_representante, requiere_vigilancia_constante)
       VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT(cedula) WHERE cedula IS NOT NULL DO UPDATE SET
         nombre = EXCLUDED.nombre, apellido = EXCLUDED.apellido, 
         sector_id = COALESCE(EXCLUDED.sector_id, pacientes.sector_id),
         cedula_representante = COALESCE(EXCLUDED.cedula_representante, pacientes.cedula_representante),
         requiere_vigilancia_constante = EXCLUDED.requiere_vigilancia_constante,
         updated_at = CURRENT_TIMESTAMP
       RETURNING id`,
      [
        cedula, 
        paciente?.nombre || 'S/N', 
        paciente?.apellido || 'S/A', 
        fechaNac, 
        paciente?.sexo || 'Masculino', 
        paciente?.telefono || null, 
        sector_id, 
        paciente?.direccion || null, 
        cedulaRep,
        paciente?.requiere_vigilancia_constante || false
      ]
    );
    paciente_id = pUpsert.rows[0].id;
  } else {
    const pFind = await client.query(
      `SELECT id, cedula_representante FROM pacientes 
       WHERE TRIM(nombre) ILIKE TRIM($1) 
         AND TRIM(apellido) ILIKE TRIM($2) 
         AND (fecha_nacimiento = $3 OR (EXTRACT(YEAR FROM fecha_nacimiento) = EXTRACT(YEAR FROM $3::date) AND EXTRACT(MONTH FROM fecha_nacimiento) = EXTRACT(MONTH FROM $3::date)))
         AND (cedula IS NULL OR cedula = '-')
       ORDER BY created_at ASC LIMIT 1`,
      [paciente?.nombre, paciente?.apellido, fechaNac]
    );
    if (pFind.rows.length > 0) {
      const infante = pFind.rows[0];
      if (infante.cedula_representante && cedulaRep && infante.cedula_representante !== cedulaRep) {
         throw new Error(`El menor ya se encuentra registrado en el sistema bajo el representante ${infante.cedula_representante}.`);
      }
      paciente_id = infante.id;
      // Actualizar vigilancia constante incluso si el paciente ya existe sin cédula
      await client.query('UPDATE pacientes SET requiere_vigilancia_constante = $1 WHERE id = $2', [paciente?.requiere_vigilancia_constante || false, paciente_id]);
    } else {
      const pIns = await client.query(
        `INSERT INTO pacientes(nombre, apellido, fecha_nacimiento, sexo, telefono, sector_id, direccion, cedula_representante, requiere_vigilancia_constante)
         VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [
          paciente?.nombre || 'S/N', 
          paciente?.apellido || 'S/A', 
          fechaNac, 
          paciente?.sexo || 'Masculino', 
          paciente?.telefono || null, 
          sector_id, 
          paciente?.direccion || null, 
          cedulaRep,
          paciente?.requiere_vigilancia_constante || false
        ]
      );
      paciente_id = pIns.rows[0].id;
    }
  }

  // 1.5 Sincronizar Discapacidades (Fase 21)
  // Solo borrar/reemplazar si trae discapacidades o si el cliente indica explícitamente actualización
  if (Array.isArray(paciente?.discapacidades) && (paciente.discapacidades.length > 0 || paciente.actualizar_discapacidades === true)) {
    await sincronizarDiscapacidades(client, paciente_id, paciente.discapacidades);
  }

  // 2. Registro Principal
  const codigoFinal = codigo || `SIV-${new Date().getFullYear()}-${crypto.randomUUID().split('-')[0].toUpperCase()}`;
  const regRes = await client.query(
    `INSERT INTO registros(codigo, paciente_id, usuario_id, observaciones, fecha) VALUES($1, $2, $3, $4, $5) RETURNING id`,
    [codigoFinal, paciente_id, usuario_id, observaciones || null, fecha || new Date()]
  );
  const registro_id = regRes.rows[0].id;

  // 3. Tratamientos y Medicamentos
  for (const t of (tratamientos || [])) {
    let cie10 = t.patologia?.cie10 || t.cie10 || (typeof t.patologia === 'string' ? t.patologia : 'Z00.0');
    if (cie10.length > 10) cie10 = 'Z00.0';

    let resP = await client.query('SELECT id FROM patologias_cie10 WHERE codigo = $1', [cie10]);
    if (resP.rows.length === 0) {
      console.warn(`[IA-UPSERT] Código CIE-10 no encontrado en BD: ${cie10}. Insertado automáticamente.`);
      const nombrePatologia = t.patologia?.nombre || t.patologia?.descripcion || `Patología ${cie10}`;
      const catRes = await client.query("SELECT id FROM categorias_cie10 WHERE nombre = 'Generales' LIMIT 1");
      const categoria_id = catRes.rows[0]?.id || null;
      resP = await client.query(
        `INSERT INTO patologias_cie10 (codigo, nombre, categoria_id)
         VALUES ($1, $2, $3)
         ON CONFLICT (codigo) DO UPDATE SET nombre = EXCLUDED.nombre
         RETURNING id`,
        [cie10, nombrePatologia, categoria_id]
      );
    }
    const patologia_id = resP.rows[0]?.id || 4;

    const tIns = await client.query(
      `INSERT INTO tratamientos(registro_id, patologia_id, descripcion) VALUES($1, $2, $3) RETURNING id`,
      [registro_id, patologia_id, t.patologia?.nombre || (typeof t.patologia === 'string' ? t.patologia : 'Consulta')]
    );
    const t_id = tIns.rows[0].id;

    for (const m of (t.medicamentos || [])) {
      const pres = m.presentacion_seleccionada ? `${m.presentacion_seleccionada.forma || ''} ${m.presentacion_seleccionada.mg || ''}`.trim() : (m.presentacion || null);
      const medNombreFinal = m.nombre && m.nombre !== 'Medicamento' ? m.nombre : (t.patologia?.nombre ? `Med. para ${t.patologia.nombre}` : 'Medicamento no especificado');
      
      // Asegurar booleanos para evitar "invalid input syntax" en PostgreSQL
      const esDisponible = m.disponibilidad === true || m.disponibilidad === 'true' || m.disponibilidad === 1;
      const esOficial = m.es_oficial === true || m.es_oficial === 'true' || m.es_oficial === 1;

      await client.query(
        `INSERT INTO medicamentos(tratamiento_id, nombre, presentacion, dosis, via, disponibilidad, es_oficial) 
         VALUES($1, $2, $3, $4, $5, $6, $7)`,
        [t_id, medNombreFinal, pres, m.dosis_seleccionada?.valor || m.dosis || null, m.via || null, esDisponible, esOficial]
      );
    }
  }
  
  return { id: registro_id, codigo: codigoFinal };
};

// ——— MIDDLEWARE DE AUTENTICACIÓN ———
const getJwtSecret = () => {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('JWT_SECRET es obligatorio en entorno production');
  }
  return 'sivico23_dev_only_secret';
};

const authenticateToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: 'Token requerido' });
  }

  jwt.verify(token, getJwtSecret(), (err, user) => {
    if (err) {
      return res.status(403).json({ error: 'Token inválido' });
    }
    req.user = user;
    next();
  });
};

// ——— MIDDLEWARE DE AUTORIZACIÓN POR ROLES ———
const authorizeRoles = (...allowedRoles) => {
  return (req, res, next) => {
    const role = req.user && req.user.rol ? String(req.user.rol).toLowerCase() : '';
    const allowed = allowedRoles.map(r => String(r).toLowerCase());
    if (!allowed.includes(role)) {
      console.warn(`Acceso denegado para usuario ${req.user?.cedula} rol = ${role} ruta = ${req.path}`);
      return res.status(403).json({ error: 'Acceso denegado' });
    }
    next();
  };
};

// Health check
app.get('/api/health', (req, res) => {
  console.log(`[HEALTH] Check desde: ${req.ip} - ${new Date().toISOString()}`);
  res.json({ status: 'ok', time: new Date().toISOString() });
});

// GET /api/diagnostico — Diagnóstico de conexión a BD (Solo Admin autenticado)
app.get('/api/diagnostico', authenticateToken, authorizeRoles('admin'), async (req, res) => {
  const info = {
    node_env: process.env.NODE_ENV,
    has_database_url: !!process.env.DATABASE_URL,
    database_url_preview: process.env.DATABASE_URL ? process.env.DATABASE_URL.substring(0, 30) + '...' : 'NO DEFINIDA',
    has_jwt_secret: !!process.env.JWT_SECRET,
    has_groq_key: !!process.env.GROQ_API_KEY,
  };
  try {
    const dbTest = await pool.query('SELECT NOW() as time, current_database() as db');
    info.db_connected = true;
    info.db_time = dbTest.rows[0].time;
    info.db_name = dbTest.rows[0].db;
    const userCount = await pool.query('SELECT count(*) as total FROM usuarios');
    info.total_usuarios = userCount.rows[0].total;
  } catch (dbErr) {
    info.db_connected = false;
    info.db_error = dbErr.message;
  }
  res.json(info);
});

// ============================================================
// RUTAS DE AUTENTICACIÓN
// ============================================================

// POST /api/auth/register — Registrar nuevo usuario
app.post('/api/auth/register', apiLimiter, authenticateToken, authorizeRoles('admin'), sanitizarCredenciales, async (req, res) => {
  try {
    let { cedula, nombre, apellido, email, password, rol } = req.body;
    cedula = normalizarCedula(cedula);

    // Validaciones
    if (!cedula || !nombre || !apellido || !password) {
      return res.status(400).json({ error: 'Datos incompletos' });
    }

    email = email ? normalizarEmail(email) : `${cedula}@sivico23.ve`;

    // Verificar si ya existe (comparando cédula normalizada o email)
    const existente = await pool.query(
      `SELECT id FROM usuarios 
       WHERE cedula = $1 
          OR regexp_replace(cedula, '[^0-9]', '', 'g') = $1 
          OR LOWER(email) = LOWER($2)`,
      [cedula, email]
    );

    if (existente.rows.length > 0) {
      return res.status(409).json({ error: 'Usuario ya existe' });
    }

    // Hash password
    const hashedPassword = await bcrypt.hash(password, 10);

    // Insertar usuario (con búsqueda de rol_id)
    const resRol = await pool.query('SELECT id FROM roles WHERE nombre = $1', [rol || 'vocero']);
    const rol_id = resRol.rows[0]?.id || 3; // Default vocero

    const resSector = req.body.sector ? await pool.query('SELECT id FROM sectores WHERE nombre = $1', [req.body.sector]) : { rows: [] };
    const sector_id = resSector.rows[0]?.id || null;

    const result = await pool.query(
      `INSERT INTO usuarios(cedula, nombre, apellido, email, password_hash, rol_id, sector_id, activo)
       VALUES($1, $2, $3, $4, $5, $6, $7, true)
       RETURNING id, cedula, nombre, apellido, email, created_at`,
      [cedula, nombre, apellido, email, hashedPassword, rol_id, sector_id]
    );

    res.status(201).json({
      message: 'Usuario registrado exitosamente',
      usuario: { ...result.rows[0], rol: rol || 'vocero' }
    });
  } catch (error) {
    handleError(res, error, 'Error en el registro de usuario');
  }
});

// GET /api/usuarios — Listar todo el personal activo (Solo Administrador)
app.get('/api/usuarios', authenticateToken, authorizeRoles('admin'), async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT u.id, u.cedula, u.nombre, u.apellido, u.email, u.activo,
             r.id AS rol_id, r.nombre AS rol,
             s.id AS sector_id, s.nombre AS sector_nombre,
             u.created_at
      FROM usuarios u
      JOIN roles r ON u.rol_id = r.id
      LEFT JOIN sectores s ON u.sector_id = s.id
      WHERE u.activo = true
      ORDER BY u.id ASC
    `);
    res.json({ usuarios: result.rows });
  } catch (error) {
    handleError(res, error, 'Error al listar personal');
  }
});

// PUT /api/usuarios/:id/rol — Modificar el rol / nivel de un usuario (Solo Administrador)
app.put('/api/usuarios/:id/rol', authenticateToken, authorizeRoles('admin'), async (req, res) => {
  try {
    const targetId = parseInt(req.params.id, 10);
    const { rol, rol_id } = req.body;

    if (!targetId || isNaN(targetId)) {
      return res.status(400).json({ error: 'ID de usuario inválido' });
    }

    // Resolver nuevo rol_id
    let nuevoRolId = rol_id;
    let nombreRol = rol;
    if (!nuevoRolId && rol) {
      const rolQuery = await pool.query('SELECT id, nombre FROM roles WHERE nombre = $1', [rol.toLowerCase()]);
      if (rolQuery.rows.length === 0) {
        return res.status(400).json({ error: `El rol '${rol}' no existe en el sistema` });
      }
      nuevoRolId = rolQuery.rows[0].id;
      nombreRol = rolQuery.rows[0].nombre;
    } else if (nuevoRolId) {
      const rolQuery = await pool.query('SELECT id, nombre FROM roles WHERE id = $1', [nuevoRolId]);
      if (rolQuery.rows.length === 0) {
        return res.status(400).json({ error: 'ID de rol inválido' });
      }
      nombreRol = rolQuery.rows[0].nombre;
    } else {
      return res.status(400).json({ error: 'Debe especificar el nuevo rol' });
    }

    // Buscar usuario objetivo
    const usuarioTarget = await pool.query(
      `SELECT u.id, u.cedula, u.nombre, u.apellido, r.nombre AS rol_actual 
       FROM usuarios u 
       JOIN roles r ON u.rol_id = r.id 
       WHERE u.id = $1`,
      [targetId]
    );

    if (usuarioTarget.rows.length === 0) {
      return res.status(404).json({ error: 'Usuario no encontrado' });
    }

    const targetUser = usuarioTarget.rows[0];

    // Regla de seguridad: Si el usuario objetivo es 'admin' y se quiere cambiar a otro rol,
    // verificar que no sea el único admin activo
    if (targetUser.rol_actual === 'admin' && nombreRol !== 'admin') {
      const totalAdmins = await pool.query(
        `SELECT COUNT(*) FROM usuarios u 
         JOIN roles r ON u.rol_id = r.id 
         WHERE r.nombre = 'admin' AND u.activo = true`
      );
      if (parseInt(totalAdmins.rows[0].count, 10) <= 1) {
        return res.status(400).json({
          error: 'Operación denegada: No se puede degradar al único administrador activo del sistema.'
        });
      }
    }

    // Actualizar rol
    const updated = await pool.query(
      `UPDATE usuarios 
       SET rol_id = $1 
       WHERE id = $2 
       RETURNING id, cedula, nombre, apellido, email, rol_id, sector_id`,
      [nuevoRolId, targetId]
    );

    console.log(`[ADMIN-PERSONAL] Usuario ID ${targetId} (${targetUser.cedula}) actualizado a rol '${nombreRol}' por Admin ID ${req.user.id}`);

    res.json({
      message: `Rol de ${targetUser.nombre} ${targetUser.apellido} actualizado a '${nombreRol}' exitosamente`,
      usuario: { ...updated.rows[0], rol: nombreRol }
    });
  } catch (error) {
    handleError(res, error, 'Error al actualizar rol de usuario');
  }
});

// DELETE /api/usuarios/:id — Desactivar o eliminar usuario (Solo Administrador)
app.delete('/api/usuarios/:id', authenticateToken, authorizeRoles('admin'), async (req, res) => {
  try {
    const targetId = parseInt(req.params.id, 10);
    if (!targetId || isNaN(targetId)) {
      return res.status(400).json({ error: 'ID de usuario inválido' });
    }

    // Regla de seguridad: No puede eliminarse a sí mismo
    if (req.user && req.user.id === targetId) {
      return res.status(400).json({ error: 'No puede eliminar su propia cuenta activa de administrador' });
    }

    // Verificar existencia y rol
    const target = await pool.query(
      `SELECT u.id, u.nombre, u.apellido, r.nombre AS rol 
       FROM usuarios u 
       JOIN roles r ON u.rol_id = r.id 
       WHERE u.id = $1`,
      [targetId]
    );

    if (target.rows.length === 0) {
      return res.status(404).json({ error: 'Usuario no encontrado' });
    }

    try {
      await pool.query('DELETE FROM usuarios WHERE id = $1', [targetId]);
      res.json({ message: `Usuario ${target.rows[0].nombre} ${target.rows[0].apellido} eliminado correctamente` });
    } catch (fkErr) {
      await pool.query('UPDATE usuarios SET activo = false WHERE id = $1', [targetId]);
      res.json({ message: 'Usuario desactivado correctamente (conservado para integridad histórica)' });
    }
  } catch (error) {
    handleError(res, error, 'Error al eliminar usuario');
  }
});

// POST /api/auth/login — Iniciar sesión (con rate limiting anti brute-force)
app.post('/api/auth/login', loginLimiter, sanitizarCredenciales, async (req, res) => {
  try {
    let { cedula, password } = req.body;
    if (!cedula || !password) {
      return res.status(400).json({ error: 'Cédula y contraseña requeridos' });
    }
    cedula = normalizarCedula(cedula);

    // Buscar usuario con JOIN a roles y sectores (ESQUEMA 3FN)
    const result = await pool.query(
      `SELECT u.*, r.nombre AS rol, s.nombre AS sector_nombre 
       FROM usuarios u
       JOIN roles r ON u.rol_id = r.id
       LEFT JOIN sectores s ON u.sector_id = s.id
       WHERE (u.cedula = $1 OR regexp_replace(u.cedula, '[^0-9]', '', 'g') = $1) AND u.activo = true`,
      [cedula]
    );

    if (result.rows.length === 0) {
      console.warn(`[LOGIN] Usuario no encontrado: ${cedula}`);
      return res.status(401).json({ error: 'Credenciales inválidas' });
    }

    const usuario = result.rows[0];

    // Verificar password
    const match = await bcrypt.compare(password, usuario.password_hash);

    if (!match) {
      console.warn(`[LOGIN] Contraseña incorrecta para: ${cedula}`);
      return res.status(401).json({ error: 'Credenciales inválidas' });
    }

    // Generar token JWT
    const token = jwt.sign(
      { id: usuario.id, cedula: usuario.cedula, rol: usuario.rol },
      getJwtSecret(),
      { expiresIn: '7d' }
    );

    // Actualizar último login
    await pool.query(
      'UPDATE usuarios SET ultimo_login = NOW() WHERE id = $1',
      [usuario.id]
    );

    res.json({
      message: 'Login exitoso',
      token,
      usuario: {
        id: usuario.id,
        cedula: usuario.cedula,
        nombre: usuario.nombre,
        apellido: usuario.apellido,
        email: usuario.email,
        rol: usuario.rol
      }
    });
  } catch (error) {
    handleError(res, error, 'Error en el inicio de sesión');
  }
});

// GET /api/auth/me — Verificar token y obtener usuario actual
app.get('/api/auth/me', authenticateToken, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT u.id, u.cedula, u.nombre, u.apellido, u.email, r.nombre AS rol, s.nombre AS sector_nombre 
       FROM usuarios u
       JOIN roles r ON u.rol_id = r.id
       LEFT JOIN sectores s ON u.sector_id = s.id
       WHERE u.id = $1 AND u.activo = true`,
      [req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(401).json({ error: 'Usuario no encontrado o inactivo' });
    }
    res.json({ usuario: result.rows[0] });
  } catch (error) {
    console.error('Error en /auth/me:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

// ============================================================
// RUTAS DE CATÁLOGOS (3FN)
// ============================================================

app.get('/api/catalogos/roles', authenticateToken, async (req, res) => {
  try {
    const result = await pool.query('SELECT id, nombre, descripcion FROM roles ORDER BY id ASC');
    res.json(result.rows);
  } catch (error) {
    console.error('Error obteniendo roles:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

app.get('/api/catalogos/categorias', async (req, res) => {
  try {
    const result = await pool.query('SELECT id, nombre FROM categorias_cie10 ORDER BY nombre ASC');
    res.json(result.rows);
  } catch (error) {
    console.error('Error obteniendo categorías:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

app.get('/api/catalogos/sectores', async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM sectores ORDER BY nombre ASC');
    res.json(result.rows);
  } catch (error) {
    console.error('Error obteniendo sectores:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});


// ============================================================
// RUTAS DE PACIENTES
// ============================================================

// GET /api/pacientes — Listar todos los pacientes (solo activos)
app.get('/api/pacientes', authenticateToken, authorizeRoles('admin', 'medico', 'vocero'), async (req, res) => {
  try {
    // Soporte para parámetros 'q' (standard SearchScreen) o 'busqueda'
    const { limit = 50, offset = 0, busqueda, q } = req.query;
    const currentSearch = busqueda || q;

    let query = `
      SELECT p.*, s.nombre AS sector_nombre,
      ${SQL_TIENE_CRONICA_EXISTS('p')} AS tiene_cronica
      FROM pacientes p
      LEFT JOIN sectores s ON p.sector_id = s.id
      WHERE p.activo = true`;
    const params = [];

    if (currentSearch) {
      const idx = params.length;
      query += ` AND (p.cedula ILIKE $${idx + 1} 
                   OR p.nombre ILIKE $${idx + 2} 
                   OR p.apellido ILIKE $${idx + 3} 
                   OR CONCAT(p.nombre, ' ', COALESCE(p.apellido, '')) ILIKE $${idx + 4}
                   OR p.cedula_representante ILIKE $${idx + 5})`;
      params.push(`%${currentSearch}%`, `%${currentSearch}%`, `%${currentSearch}%`, `%${currentSearch}%`, `%${currentSearch}%`);
    }

    query += ` ORDER BY p.created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
    params.push(parseInt(limit), parseInt(offset));

    const result = await pool.query(query, params);

    res.json({
      pacientes: result.rows.map(adaptarPaciente),
      total: result.rowCount
    });
  } catch (error) {
    handleError(res, error, 'Error al obtener la lista de pacientes');
  }
});

// GET /api/pacientes/:cedula/historial — Obtener expediente consolidado (MUST be before /:cedula)
app.get('/api/pacientes/:cedula/historial', authenticateToken, authorizeRoles('admin', 'medico', 'vocero'), async (req, res) => {
  try {
    const cedula = normalizarCedula(req.params.cedula);

    // Control ciudadano: solo puede ver su propio historial
    const role = (req.user && req.user.rol) ? String(req.user.rol).toLowerCase() : '';
    if (role === 'ciudadano' && String(req.user.cedula) !== String(cedula)) {
      return res.status(403).json({ error: 'Acceso denegado. Solo puede ver su propio historial.' });
    }

    // Obtener info básica del paciente
    const resPaciente = await pool.query(
      `SELECT p.id, p.cedula, p.nombre, p.apellido,
              EXTRACT(YEAR FROM AGE(CURRENT_DATE, p.fecha_nacimiento))::INTEGER AS edad,
              p.sexo, p.telefono, p.direccion, p.requiere_vigilancia_constante,
              s.nombre AS sector_nombre,
              ${SQL_TIENE_CRONICA_EXISTS('p')} AS tiene_cronica
       FROM pacientes p
       LEFT JOIN sectores s ON p.sector_id = s.id
       WHERE (p.cedula = $1 OR p.id::text = $1) AND p.activo = true`,
      [cedula]
    );

    if (resPaciente.rows.length === 0) {
      return res.status(404).json({ error: 'Paciente no encontrado' });
    }
    const paciente = resPaciente.rows[0];

    // Obtener perfil de discapacidades (CONAPDIS)
    const resc = await pool.query(
      `SELECT pd.discapacidad_id, cd.nombre as discapacidad_nombre, pd.posee_certificado_conapdis, pd.numero_certificado, pd.observaciones
       FROM paciente_discapacidades pd
       JOIN cat_discapacidades cd ON pd.discapacidad_id = cd.id
       WHERE pd.paciente_id = $1`,
      [paciente.id]
    );
    paciente.discapacidades = resc.rows;

    // Obtener historia médica completa optimizada (Single Query - No N+1)
    const resHistoria = await pool.query(
      `SELECT 
          r.id, r.codigo, r.fecha, r.observaciones, u.nombre as vocero_nombre,
          COALESCE((
              SELECT json_agg(json_build_object(
                  'id', t.id,
                  'categoria', c.nombre,
                  'patologia', pc.nombre,
                  'cie10', pc.codigo,
                  'medicamentos', COALESCE((
                      SELECT json_agg(json_build_object(
                          'nombre', m.nombre,
                          'presentacion', m.presentacion,
                          'dosis', m.dosis,
                          'via', m.via,
                          'disponibilidad', m.disponibilidad
                      ))
                      FROM medicamentos m
                      WHERE m.tratamiento_id = t.id
                  ), '[]'::json)
              ))
              FROM tratamientos t
              JOIN patologias_cie10 pc ON t.patologia_id = pc.id
              JOIN categorias_cie10 c ON pc.categoria_id = c.id
              WHERE t.registro_id = r.id
          ), '[]'::json) as tratamientos
       FROM registros r 
       JOIN usuarios u ON r.usuario_id = u.id 
       WHERE r.paciente_id = $1 
       ORDER BY r.fecha DESC`,
      [resPaciente.rows[0].id]
    );

    res.json({ 
      paciente: resPaciente.rows[0], 
      consultas: resHistoria.rows.map(h => ({
        id: h.id,
        codigo: h.codigo,
        fecha: h.fecha,
        observaciones: h.observaciones,
        vocero: h.vocero_nombre,
        tratamientos: h.tratamientos
      }))
    });
  } catch (error) {
    handleError(res, error, 'Error al obtener el historial médico del paciente');
  }
});

// GET /api/pacientes/:cedula — Buscar paciente por cédula (solo activos)
app.get('/api/pacientes/:cedula', authenticateToken, authorizeRoles('admin', 'medico', 'vocero'), async (req, res) => {
  try {
    const cedula = normalizarCedula(req.params.cedula);

    const result = await pool.query(
      `SELECT p.*, s.nombre AS sector_nombre,
       ${SQL_TIENE_CRONICA_EXISTS('p')} AS tiene_cronica
       FROM pacientes p 
       LEFT JOIN sectores s ON p.sector_id = s.id
       WHERE (p.cedula = $1 OR p.id::text = $1) AND p.activo = true`,
      [cedula]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Paciente no encontrado' });
    }

    const paciente = result.rows[0];

    // Obtener perfil de discapacidades (Fase 2)
    const resc = await pool.query(
      `SELECT pd.discapacidad_id, cd.nombre as discapacidad_nombre, pd.posee_certificado_conapdis, pd.numero_certificado, pd.observaciones
       FROM paciente_discapacidades pd
       JOIN cat_discapacidades cd ON pd.discapacidad_id = cd.id
       WHERE pd.paciente_id = $1`,
      [paciente.id]
    );
    paciente.discapacidades = resc.rows;

    res.json(adaptarPaciente(paciente));
  } catch (error) {
    console.error('Error buscando paciente:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

// POST /api/pacientes — Crear o actualizar paciente manualmente
app.post('/api/pacientes', apiLimiter, authenticateToken, authorizeRoles('admin', 'medico', 'vocero'), validateBody('paciente'), sanitizarCredenciales, async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let { cedula, nombre, apellido, edad, fecha_nacimiento, sexo, telefono, sector, direccionOrCoord, discapacidades, cedula_representante } = req.body;
    const direccion = direccionOrCoord;

    cedula = normalizarCedula(cedula);
    const cedulaRep = normalizarCedula(cedula_representante);
    apellido = (apellido && String(apellido).trim()) ? String(apellido).trim() : '';

    if (!nombre || (!edad && edad !== 0 && !fecha_nacimiento)) {
      throw new Error('Datos requeridos incompletos');
    }

    const fechaNac = fecha_nacimiento || fechaNacimientoDesdeEdad(edad);

    let sector_id = null;
    if (sector) {
      const resS = await client.query('SELECT id FROM sectores WHERE nombre = $1', [sector]);
      sector_id = resS.rows[0]?.id || null;
    }

    let result;
    if (cedula) {
      result = await client.query(
        `INSERT INTO pacientes(cedula, nombre, apellido, fecha_nacimiento, sexo, telefono, sector_id, direccion, cedula_representante)
         VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT(cedula) WHERE cedula IS NOT NULL DO UPDATE SET
           nombre = EXCLUDED.nombre,
           apellido = EXCLUDED.apellido,
           fecha_nacimiento = EXCLUDED.fecha_nacimiento,
           sexo = EXCLUDED.sexo,
           telefono = COALESCE(EXCLUDED.telefono, pacientes.telefono),
           sector_id = COALESCE(EXCLUDED.sector_id, pacientes.sector_id),
           direccion = COALESCE(EXCLUDED.direccion, pacientes.direccion),
           cedula_representante = COALESCE(EXCLUDED.cedula_representante, pacientes.cedula_representante),
           activo = true,
           updated_at = CURRENT_TIMESTAMP
         RETURNING *, (xmax = 0) AS es_nuevo`,
        [cedula, nombre, apellido, fechaNac, sexo || null, telefono || null, sector_id, direccion || null, cedulaRep || null]
      );
    } else {
      const existente = await client.query(
        `SELECT * FROM pacientes WHERE nombre = $1 AND apellido = $2 AND fecha_nacimiento = $3 AND activo = true`,
        [nombre, apellido, fechaNac]
      );

      if (existente.rows.length > 0) {
        const infante = existente.rows[0];
        // Validar si el infante ya tiene un representante distinto y se está intentando registrar con otro
        if (infante.cedula_representante && cedulaRep && infante.cedula_representante !== cedulaRep) {
           return res.status(409).json({ error: `El menor ya se encuentra registrado en el sistema bajo el representante ${infante.cedula_representante}.` });
        }

        result = await client.query(
          `UPDATE pacientes SET
            sexo = COALESCE($1, sexo),
            telefono = COALESCE($2, telefono),
            sector_id = COALESCE($3, sector_id),
            direccion = COALESCE($4, direccion),
            cedula_representante = COALESCE($5, cedula_representante),
            updated_at = CURRENT_TIMESTAMP
           WHERE id = $6
           RETURNING *, false AS es_nuevo`,
          [sexo || null, telefono || null, sector_id, direccion || null, cedulaRep || null, infante.id]
        );
      } else {
        result = await client.query(
          `INSERT INTO pacientes(cedula, nombre, apellido, fecha_nacimiento, sexo, telefono, sector_id, direccion, cedula_representante)
           VALUES(NULL, $1, $2, $3, $4, $5, $6, $7, $8)
           RETURNING *, true AS es_nuevo`,
          [nombre, apellido, fechaNac, sexo || null, telefono || null, sector_id, direccion || null, cedulaRep || null]
        );
      }
    }

    const paciente = result.rows[0];
    const esNuevo = paciente.es_nuevo;

    // Sincronización de Discapacidades (Factorizado)
    if (discapacidades) {
      await sincronizarDiscapacidades(client, paciente.id, discapacidades);
    }

    await client.query('COMMIT');
    setImmediate(() => { notificarQuorumPaiSiCorresponde().catch(() => {}); });
    res.status(esNuevo ? 201 : 200).json({
      message: esNuevo ? 'Paciente creado exitosamente' : 'Paciente actualizado',
      paciente: adaptarPaciente(paciente),
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error creando paciente:', error);
    res.status(500).json({ error: error.message || 'Error interno del servidor' });
  } finally {
    client.release();
  }
});

// DELETE /api/pacientes/:id — Soft Delete (marcar como inactivo)
app.delete('/api/pacientes/:id', authenticateToken, authorizeRoles('admin', 'medico'), async (req, res) => {
  try {
    const { id } = req.params;

    const result = await pool.query(
      `UPDATE pacientes SET activo = false, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND activo = true
       RETURNING id, nombre, apellido`,
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Paciente no encontrado o ya inactivo' });
    }

    res.json({
      message: 'Paciente desactivado exitosamente',
      paciente: result.rows[0]
    });
  } catch (error) {
    console.error('Error desactivando paciente:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

// GET /api/admin/limpiar-duplicados — Eliminar ptes duplicados (solo admin)
app.get('/api/admin/limpiar-duplicados', authenticateToken, authorizeRoles('admin'), async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Ver cuántos duplicados hay
    const dup = await client.query(
      `SELECT cedula, COUNT(*) as cnt, array_agg(id ORDER BY id) as ids
       FROM pacientes GROUP BY cedula HAVING COUNT(*) > 1`
    );
    const totalDup = dup.rows.length;

    if (totalDup === 0) {
      await client.query('ROLLBACK');
      return res.json({ message: 'No hay cédulas duplicadas en la base de datos', duplicados: 0 });
    }

    // Reasignar registros médicos del duplicado al paciente original (id más bajo)
    await client.query(`
      UPDATE registros r
      SET paciente_id = (
  SELECT MIN(p2.id) FROM pacientes p2
        WHERE p2.cedula = (SELECT cedula FROM pacientes WHERE id = r.paciente_id)
      )
      WHERE r.paciente_id IN(
    SELECT id FROM pacientes
        WHERE cedula IN(SELECT cedula FROM pacientes GROUP BY cedula HAVING COUNT(*) > 1)
        AND id NOT IN(SELECT MIN(id) FROM pacientes GROUP BY cedula)
  )
  `);

    // Reasignar alertas si existen
    await client.query(`
      UPDATE alertas_emergencia ae
      SET paciente_id = (
  SELECT MIN(p2.id) FROM pacientes p2
        WHERE p2.cedula = (SELECT cedula FROM pacientes WHERE id = ae.paciente_id)
      )
      WHERE ae.paciente_id IS NOT NULL
        AND ae.paciente_id IN(
    SELECT id FROM pacientes
          WHERE cedula IN(SELECT cedula FROM pacientes GROUP BY cedula HAVING COUNT(*) > 1)
          AND id NOT IN(SELECT MIN(id) FROM pacientes GROUP BY cedula)
  )
  `).catch(() => { }); // Silenciar si no hay alertas

    // Eliminar los pacientes duplicados (conservar el de id más bajo)
    const delResult = await client.query(`
      DELETE FROM pacientes
      WHERE id NOT IN(SELECT MIN(id) FROM pacientes GROUP BY cedula)
        AND cedula IN(SELECT cedula FROM pacientes GROUP BY cedula HAVING COUNT(*) > 1)
      RETURNING id, cedula
  `);

    await client.query('COMMIT');
    res.json({
      message: `Limpieza completada: ${delResult.rowCount} registros duplicados eliminados`,
      eliminados: delResult.rows,
      cedulas_afectadas: totalDup,
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error limpiando duplicados:', error);
    res.status(500).json({ error: 'Error al limpiar duplicados: ' + error.message });
  } finally {
    client.release();
  }
});

// ============================================================
// RUTAS DE REGISTROS MÉDICOS
// ============================================================

// POST /api/registros — Crear nuevo registro médico (Refinamiento FASE 15)
app.post('/api/registros', apiLimiter, authenticateToken, authorizeRoles('admin', 'medico', 'vocero'), sanitizarCredenciales, async (req, res) => {
  const client = await pool.connect();
  try {
    const usuario_id = req.user.id;
    await client.query('BEGIN');
    
    // PROCESAR USANDO HELPER CENTRALIZADO
    const result = await insertarPacienteRegistroCompleto(client, usuario_id, req.body);

    await client.query('COMMIT');
    console.log(`[REGISTRO] ✅ Guardado exitoso: ${result.codigo} (ID: ${result.id})`);
    setImmediate(() => { notificarQuorumPaiSiCorresponde().catch(() => {}); });
    res.status(201).json({ success: true, codigo: result.codigo, id: result.id });

  } catch (error) {
    if (client) await client.query('ROLLBACK');
    handleError(res, error, 'Fallo al guardar registro médico');
  } finally {
    if (client) client.release();
  }
});

// POST /api/sync — Sincronización masiva de registros offline (Refinamiento FASE 15)
app.post('/api/sync', apiLimiter, authenticateToken, authorizeRoles('admin', 'medico', 'vocero'), async (req, res) => {
  const { registros_offline } = req.body;
  
  if (!Array.isArray(registros_offline) || registros_offline.length === 0) {
    return res.status(400).json({ error: 'No se recibieron registros para sincronizar.' });
  }

  const results = {
    total: registros_offline.length,
    exitosos: 0,
    fallidos: 0,
    detalles: []
  };

  const client = await pool.connect();
  
  try {
    for (const reg of registros_offline) {
      try {
        await client.query('BEGIN');
        const usuario_id = req.user.id;

        // PROCESAR USANDO HELPER CENTRALIZADO
        await insertarPacienteRegistroCompleto(client, usuario_id, reg);

        await client.query('COMMIT');
        results.exitosos++;
      } catch (err) {
        await client.query('ROLLBACK');
        results.fallidos++;
        results.detalles.push({ codigo: reg.codigo, error: err.message });
        console.error(`[SYNC ERROR] Registro ${reg.codigo}:`, err.message);
      }
    }

    res.json({
      success: true,
      mensaje: `Sincronización finalizada: ${results.exitosos} exitosos, ${results.fallidos} fallidos.`,
      stats: results
    });

  } catch (error) {
    handleError(res, error, 'Error crítico en el proceso de sincronización');
  } finally {
    if (client) client.release();
  }
});

// GET /api/registros — Listar registros
app.get('/api/registros', authenticateToken, authorizeRoles('admin', 'medico', 'vocero'), async (req, res) => {
  try {
    const { paciente_cedula, limit = 50, offset = 0 } = req.query;

    let query = `
      SELECT r.id, r.codigo, r.fecha, 
             p.cedula, p.nombre, p.apellido, p.fecha_nacimiento,
             p.sexo, p.requiere_vigilancia_constante,
             ${SQL_TIENE_CRONICA_EXISTS('p')} AS tiene_cronica,
             s.nombre AS sector,
             COALESCE((
               SELECT json_agg(json_build_object(
                 'nombre', pc2.nombre,
                 'cie10', pc2.codigo
               ))
               FROM tratamientos t2
               JOIN patologias_cie10 pc2 ON t2.patologia_id = pc2.id
               WHERE t2.registro_id = r.id
             ), '[]'::json) as patologias,
             COALESCE((
               SELECT json_agg(json_build_object(
                 'nombre', m.nombre,
                 'presentacion', m.presentacion,
                 'dosis', m.dosis,
                 'via', m.via,
                 'disponibilidad', m.disponibilidad
               ))
               FROM tratamientos t2
               JOIN medicamentos m ON m.tratamiento_id = t2.id
               WHERE t2.registro_id = r.id
             ), '[]'::json) as medicamentos,
             (SELECT pc2.nombre FROM tratamientos t2 
              JOIN patologias_cie10 pc2 ON t2.patologia_id = pc2.id 
              WHERE t2.registro_id = r.id LIMIT 1) as patologia_nombre,
             (SELECT c2.nombre FROM tratamientos t2 
              JOIN patologias_cie10 pc2 ON t2.patologia_id = pc2.id 
              JOIN categorias_cie10 c2 ON pc2.categoria_id = c2.id
              WHERE t2.registro_id = r.id LIMIT 1) as patologia_categoria,
             u.nombre as vocero_nombre,
             u.cedula as vocero_cedula,
             EXTRACT(YEAR FROM AGE(CURRENT_DATE, p.fecha_nacimiento))::INTEGER AS edad
      FROM registros r
      JOIN pacientes p ON r.paciente_id = p.id
      LEFT JOIN sectores s ON p.sector_id = s.id
      JOIN usuarios u ON r.usuario_id = u.id
      WHERE p.activo = true
    `;
    const params = [];

    if (paciente_cedula) {
      query += ` AND p.cedula = $${params.length + 1} `;
      params.push(paciente_cedula);
    }

    // Control de acceso por rol
    const role = (req.user && req.user.rol) ? String(req.user.rol).toLowerCase() : '';
    if (role === 'vocero') {
      query += ` AND r.usuario_id = $${params.length + 1} `;
      params.push(req.user.id);
    }

    query += ` ORDER BY r.fecha DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2} `;
    params.push(parseInt(limit), parseInt(offset));

    const result = await pool.query(query, params);

    // Mapear a formato anidado esperado por el frontend
    const registrosMapeados = result.rows.map(row => ({
      id: row.id,
      codigo: row.codigo,
      fecha: row.fecha,
      paciente: {
        cedula: row.cedula,
        nombre: row.nombre,
        apellido: row.apellido,
        fecha_nacimiento: row.fecha_nacimiento,
        sexo: row.sexo,
        sector: row.sector,
        edad: row.edad,
        requiere_vigilancia_constante: !!row.requiere_vigilancia_constante,
        tiene_cronica: !!row.tiene_cronica
      },
      patologia: {
        nombre: row.patologia_nombre || 'Consulta General',
        categoria: row.patologia_categoria
      },
      categoria: {
        nombre: row.patologia_categoria
      },
      patologias: row.patologias || [],
      medicamentos: row.medicamentos || [],
      vocero_nombre: row.vocero_nombre,
      vocero_cedula: row.vocero_cedula
    }));

    res.json({
      registros: registrosMapeados,
      total: result.rowCount
    });
  } catch (error) {
    handleError(res, error, 'Error al obtener la lista de registros');
  }
});

// GET /api/registros/:id — Obtener detalle completo de un registro
app.get('/api/registros/:id', authenticateToken, authorizeRoles('admin', 'medico', 'vocero'), async (req, res) => {
  try {
    const { id } = req.params;

    // Registro principal (incluye usuario_id para control de acceso)
    const registro = await pool.query(
      `SELECT r.*, r.usuario_id, p.cedula, p.nombre, p.apellido,
  EXTRACT(YEAR FROM AGE(CURRENT_DATE, p.fecha_nacimiento))::INTEGER AS edad,
    p.sexo, p.telefono, s.nombre AS sector
       FROM registros r
       JOIN pacientes p ON r.paciente_id = p.id
       LEFT JOIN sectores s ON p.sector_id = s.id
       WHERE r.id = $1`,
      [id]
    );

    if (registro.rows.length === 0) {
      return res.status(404).json({ error: 'Registro no encontrado' });
    }

    // Control de acceso por rol al detalle:
    const roleDetail = (req.user && req.user.rol) ? String(req.user.rol).toLowerCase() : '';
    const regRow = registro.rows[0];
    if (roleDetail === 'vocero' && regRow.usuario_id !== req.user.id) {
      return res.status(403).json({ error: 'Acceso denegado' });
    }

    // Tratamientos (Actualizado 3FN)
    const tratamientos = await pool.query(
      `SELECT t.id, c.nombre as categoria, pc.codigo AS cie10, t.descripcion AS patologia
       FROM tratamientos t
       LEFT JOIN patologias_cie10 pc ON t.patologia_id = pc.id
       LEFT JOIN categorias_cie10 c ON pc.categoria_id = c.id
       WHERE t.registro_id = $1`,
      [id]
    );

    // Medicamentos por tratamiento
    for (const trat of tratamientos.rows) {
      const meds = await pool.query(
        `SELECT nombre, presentacion, dosis, via, disponibilidad
         FROM medicamentos
         WHERE tratamiento_id = $1`,
        [trat.id]
      );
      trat.medicamentos = meds.rows;
    }

    res.json({
      registro: registro.rows[0],
      tratamientos: tratamientos.rows
    });
  } catch (error) {
    console.error('Error obteniendo detalle:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

// END of previous routes

// DELETE /api/registros/:registroId/tratamientos/:tratamientoId — Quitar patología de registro
app.delete('/api/registros/:registroId/tratamientos/:tratamientoId',
  authenticateToken, authorizeRoles('admin', 'medico', 'vocero'), async (req, res) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { registroId, tratamientoId } = req.params;

      // Verificar que el tratamiento pertenece al registro
      const trat = await client.query(
        'SELECT t.id FROM tratamientos t WHERE t.id = $1 AND t.registro_id = $2',
        [tratamientoId, registroId]
      );
      if (trat.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Tratamiento no encontrado en ese registro' });
      }

      // Eliminar medicamentos del tratamiento primero
      await client.query('DELETE FROM medicamentos WHERE tratamiento_id = $1', [tratamientoId]);
      // Eliminar tratamiento
      await client.query('DELETE FROM tratamientos WHERE id = $1', [tratamientoId]);

      await client.query('COMMIT');
      res.json({ message: 'Patología eliminada del registro exitosamente' });
    } catch (error) {
      await client.query('ROLLBACK');
      console.error('Error eliminando tratamiento:', error);
      res.status(500).json({ error: 'Error interno del servidor' });
    } finally {
      client.release();
    }
  }
);

// POST /api/registros/:id/tratamientos — Agregar nueva patología a registro existente
app.post('/api/registros/:id/tratamientos',
  authenticateToken, authorizeRoles('admin', 'medico', 'vocero'), async (req, res) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { id } = req.params;
      const { patologia, categoria, medicamentos = [] } = req.body;

      if (!patologia) {
        return res.status(400).json({ error: 'Patología requerida' });
      }

      const patNombre = typeof patologia === 'object' ? patologia.nombre : String(patologia);
      let patCie10 = typeof patologia === 'object' ? (patologia.cie10 || patNombre) : String(patologia);

      if (!patCie10 || patCie10 === 'Desconocida') {
        patCie10 = 'Z00.0';
      }

      // Buscar patologia_id por codigo (Actualizado 3FN) con UPSERT de IA
      let resP = await client.query('SELECT id FROM patologias_cie10 WHERE codigo = $1', [patCie10]);
      if (resP.rows.length === 0) {
        console.warn(`[IA-UPSERT] Código CIE-10 no encontrado en BD: ${patCie10}. Insertado automáticamente.`);
        const catRes = await client.query("SELECT id FROM categorias_cie10 WHERE nombre = 'Generales' LIMIT 1");
        const categoria_id = catRes.rows[0]?.id || null;
        resP = await client.query(
          `INSERT INTO patologias_cie10 (codigo, nombre, categoria_id)
           VALUES ($1, $2, $3)
           ON CONFLICT (codigo) DO UPDATE SET nombre = EXCLUDED.nombre
           RETURNING id`,
          [patCie10, patNombre, categoria_id]
        );
      }
      const patologia_id = resP.rows[0]?.id || 4; // Default Z00.0

      const trat = await client.query(
        `INSERT INTO tratamientos(registro_id, patologia_id, descripcion)
         VALUES($1, $2, $3) RETURNING id`,
        [id, patologia_id, patNombre]
      );
      const tratamientoId = trat.rows[0].id;

      for (const med of medicamentos) {
        await client.query(
          `INSERT INTO medicamentos(tratamiento_id, nombre, presentacion, dosis, via, disponibilidad)
VALUES($1, $2, $3, $4, $5, $6)`,
          [tratamientoId, med.nombre, med.presentacion || null, med.dosis || null, med.via || null, med.disponibilidad || null]
        );
      }

      await client.query('COMMIT');
      res.status(201).json({ message: 'Patología agregada exitosamente', tratamiento_id: tratamientoId });
    } catch (error) {
      await client.query('ROLLBACK');
      console.error('Error agregando tratamiento:', error);
      res.status(500).json({ error: 'Error interno del servidor' });
    } finally {
      client.release();
    }
  }
);


// ============================================================
// RUTAS DE EMERGENCIAS (SOS)
// ============================================================

// POST /api/alertas — Crear una nueva alerta de emergencia
app.post('/api/alertas', authenticateToken, async (req, res) => {
  try {
    const { tipo, latitud, longitud, direccion, paciente_id } = req.body;
    const usuario_id = req.user.id; // Usuario que emite la alerta (médico/vocero)

    if (!tipo || !latitud || !longitud) {
      return res.status(400).json({ error: 'Faltan datos críticos (tipo, lat, lng)' });
    }

    const result = await pool.query(
      `INSERT INTO alertas_emergencia (paciente_id, usuario_id, tipo, latitud, longitud, direccion, estado)
       VALUES ($1, $2, $3, $4, $5, $6, 'activa')
       RETURNING *`,
      [paciente_id || null, usuario_id, tipo, latitud, longitud, direccion || null]
    );

    console.log(`[SOS] 🚨 Alerta registrada: ID ${result.rows[0].id} - Usuario: ${usuario_id}`);

    // Enviar notificación push en segundo plano al personal comunitario
    setImmediate(() => {
      enviarPushExpo({
        title: `🚨 Emergencia SOS: ${tipo}`,
        body: direccion ? `Sector/Ubicación: ${direccion}` : 'Se activó una alerta de emergencia comunitaria.',
        data: { tipo: 'sos', alerta_id: result.rows[0].id },
        excludeUserId: usuario_id,
      }).catch(() => {});
    });

    res.status(201).json({
      message: 'Alerta registrada exitosamente',
      alerta: result.rows[0]
    });
  } catch (error) {
    console.error('Error al registrar alerta:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

// GET /api/alertas — Obtener historial de alertas (Admin/Medicos/Voceros - Monitor Comunitario)
app.get('/api/alertas', authenticateToken, authorizeRoles('admin', 'medico', 'vocero'), async (req, res) => {
  try {
    const { estado, limite = 50 } = req.query;
    let query = `
      SELECT a.*, 
             u.nombre as usuario_nombre, u.apellido as usuario_apellido,
             p.nombre as paciente_nombre, p.apellido as paciente_apellido,
             ua.nombre as atendida_por_nombre
      FROM alertas_emergencia a
      LEFT JOIN usuarios u ON a.usuario_id = u.id
      LEFT JOIN pacientes p ON a.paciente_id = p.id
      LEFT JOIN usuarios ua ON a.atendida_por = ua.id
    `;
    const params = [];

    if (estado) {
      query += ` WHERE a.estado = $1`;
      params.push(estado);
    }

    query += ` ORDER BY a.fecha DESC LIMIT $${params.length + 1}`;
    params.push(limite);

    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (error) {
    console.error('Error al obtener alertas:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

// PUT /api/alertas/:id — Actualizar estado de una alerta (Atender/Cancelar)
app.put('/api/alertas/:id', authenticateToken, authorizeRoles('admin', 'medico', 'vocero'), async (req, res) => {
  try {
    const { id } = req.params;
    const { estado, observaciones } = req.body;
    const atendida_por = req.user.id;

    if (!['atendida', 'cancelada'].includes(estado)) {
      return res.status(400).json({ error: 'Estado inválido' });
    }

    const result = await pool.query(
      `UPDATE alertas_emergencia 
       SET estado = $1, observaciones = $2, atendida_por = $3, fecha_atencion = NOW()
       WHERE id = $4
       RETURNING *`,
      [estado, observaciones || null, atendida_por, id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Alerta no encontrada' });
    }

    res.json({
      message: 'Alerta actualizada correctamente',
      alerta: result.rows[0]
    });
  } catch (error) {
    console.error('Error al actualizar alerta:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

// ============================================================
// RUTAS DE ESTADÍSTICAS
// ============================================================

// GET /api/estadisticas — Dashboard estadísticas con soporte de filtrado temporal
app.get('/api/estadisticas', authenticateToken, authorizeRoles('admin', 'medico', 'vocero'), async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    
    // Construcción de cláusula WHERE temporal
    let timeFilter = 'WHERE 1=1'; 
    let params = [];
    if (startDate && endDate) {
      timeFilter = "WHERE r.fecha >= $1::date AND r.fecha < ($2::date + INTERVAL '1 day')";
      params = [startDate, endDate];
    }

    // 1. Total registros en el periodo
    const totalRegistros = await pool.query(
      `SELECT COUNT(*) FROM registros r ${timeFilter}`, 
      params
    );

    // 2. Total pacientes únicos (Histórico: población activa total; con filtro de fechas: pacientes atendidos en el periodo)
    const totalPacientes = (startDate && endDate)
      ? await pool.query(
          `SELECT COUNT(DISTINCT r.paciente_id) FROM registros r
           JOIN pacientes p ON r.paciente_id = p.id
           ${timeFilter} AND p.activo = true`,
          params
        )
      : await pool.query('SELECT COUNT(*) FROM pacientes WHERE activo = true');

    // 3. Registros de hoy (siempre fijo o relativo al periodo)
    const registrosHoy = await pool.query(
      "SELECT COUNT(*) FROM registros WHERE DATE(fecha) = CURRENT_DATE"
    );

    // 4. Patologías más comunes en el periodo (Actualizado 3FN)
    const patologiasComunes = await pool.query(
      `SELECT pc.nombre as patologia, COUNT(t.id) as total
       FROM tratamientos t
       JOIN registros r ON t.registro_id = r.id
       JOIN patologias_cie10 pc ON t.patologia_id = pc.id
       ${timeFilter}
       GROUP BY pc.nombre
       ORDER BY total DESC
       LIMIT 50`,
      params
    );

    // 5. Medicamentos más usados en el periodo
    const medicamentosComunes = await pool.query(
      `SELECT m.nombre, COUNT(m.id) as total
       FROM medicamentos m
       JOIN tratamientos t ON m.tratamiento_id = t.id
       JOIN registros r ON t.registro_id = r.id
       ${timeFilter}
       GROUP BY m.nombre
       ORDER BY total DESC
       LIMIT 10`,
      params
    );

    // 6. Distribución por edades de pacientes atendidos en el periodo
    const distEdades = await pool.query(`
      SELECT
        CASE
          WHEN EXTRACT(YEAR FROM AGE(CURRENT_DATE, p.fecha_nacimiento))::INTEGER < 18 THEN 'Menor de 18'
          WHEN EXTRACT(YEAR FROM AGE(CURRENT_DATE, p.fecha_nacimiento))::INTEGER BETWEEN 18 AND 35 THEN '18-35'
          WHEN EXTRACT(YEAR FROM AGE(CURRENT_DATE, p.fecha_nacimiento))::INTEGER BETWEEN 36 AND 50 THEN '36-50'
          WHEN EXTRACT(YEAR FROM AGE(CURRENT_DATE, p.fecha_nacimiento))::INTEGER BETWEEN 51 AND 65 THEN '51-65'
          WHEN EXTRACT(YEAR FROM AGE(CURRENT_DATE, p.fecha_nacimiento))::INTEGER > 65 THEN 'Mayor de 65'
          ELSE 'Sin datos'
        END AS rango,
        COUNT(DISTINCT p.id) as total
      FROM pacientes p
      JOIN registros r ON r.paciente_id = p.id
      ${timeFilter}
      GROUP BY rango
      ORDER BY MIN(EXTRACT(YEAR FROM AGE(CURRENT_DATE, p.fecha_nacimiento))::INTEGER)
    `, params);

    // 7. Distribución por categoría en el periodo (Actualizado 3FN)
    const distCategorias = await pool.query(`
      SELECT c.nombre as categoria, COUNT(t.id) as total
      FROM tratamientos t
      JOIN registros r ON t.registro_id = r.id
      JOIN patologias_cie10 pc ON t.patologia_id = pc.id
      JOIN categorias_cie10 c ON pc.categoria_id = c.id
      ${timeFilter}
      GROUP BY c.nombre
      ORDER BY total DESC
    `, params);

    // 8. Distribución por sexo en el periodo
    const distSexo = await pool.query(`
      SELECT
        CASE WHEN p.sexo IS NULL OR p.sexo = '' THEN 'No especificado' ELSE p.sexo END AS sexo,
        COUNT(DISTINCT p.id) as total
      FROM pacientes p
      JOIN registros r ON r.paciente_id = p.id
      ${timeFilter}
      GROUP BY p.sexo
      ORDER BY total DESC
    `, params);

    // 9. Promedio de edad en el periodo
    const promedioEdad = await pool.query(`
      SELECT ROUND(AVG(EXTRACT(YEAR FROM AGE(CURRENT_DATE, p.fecha_nacimiento)))::numeric, 1) AS promedio
      FROM pacientes p
      JOIN registros r ON r.paciente_id = p.id
      ${timeFilter}
    `, params);

    // 11. Distribución por Triaje (Prioridades) en el periodo
    const distTriaje = await pool.query(`
      SELECT
        CASE
          WHEN p.requiere_vigilancia_constante = true
               OR EXTRACT(YEAR FROM AGE(CURRENT_DATE, p.fecha_nacimiento))::INTEGER >= 65 
               OR EXTRACT(YEAR FROM AGE(CURRENT_DATE, p.fecha_nacimiento))::INTEGER <= 5 THEN 'Alta'
          WHEN ${SQL_TIENE_CRONICA_EXISTS('p')} THEN 'Media'
          ELSE 'Estándar'
        END AS prioridad,
        COUNT(DISTINCT p.id) as total
      FROM pacientes p
      JOIN registros r ON r.paciente_id = p.id
      ${timeFilter} AND p.activo = true
      GROUP BY prioridad
      ORDER BY total DESC
    `, params);

    // 12. Estadísticas por Sector (Ranking y Mapas)
    const statsPorSector = await pool.query(`
      SELECT s.nombre as sector, COUNT(r.id) as total_registros, COUNT(DISTINCT p.id) as total_pacientes
      FROM pacientes p
      JOIN sectores s ON p.sector_id = s.id
      JOIN registros r ON r.paciente_id = p.id
      ${timeFilter} AND p.activo = true
      GROUP BY s.nombre
      ORDER BY total_pacientes DESC
    `, params);

    res.json({
      total_registros: parseInt(totalRegistros.rows[0].count),
      total_pacientes: parseInt(totalPacientes.rows[0].count),
      registros_hoy: parseInt(registrosHoy.rows[0].count),
      patologias_comunes: patologiasComunes.rows,
      medicamentos_comunes: medicamentosComunes.rows,
      distribucion_edades: distEdades.rows,
      distribucion_categorias: distCategorias.rows,
      distribucion_sexo: distSexo.rows,
      distribucion_triaje: distTriaje.rows,
      promedio_edad: parseFloat(promedioEdad.rows[0].promedio) || 0,
      estadisticas_por_sector: statsPorSector.rows,
      geodatos: statsPorSector.rows.map(row => {
        const coords = SECTORES_COORDS[row.sector] || { lat: 10.5076, lng: -66.9312 };
        return {
          ...row,
          latitud: coords.lat,
          longitud: coords.lng,
          intensidad: Math.min(row.total_pacientes / 20, 1)
        };
      }),
      filtros: { startDate, endDate } 
    });
  } catch (error) {
    console.error('Error obteniendo estadísticas:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

// GET /api/estadisticas/sector/:sector — Estadísticas detalladas de un sector
app.get('/api/estadisticas/sector/:sector', authenticateToken, authorizeRoles('admin', 'medico', 'vocero'), async (req, res) => {
  try {
    const { sector: sectorRaw } = req.params;
    const sector = String(sectorRaw || '').trim();

    // Validación robusta e insensible a mayúsculas
    const sectorExiste = SECTORES_VALIDOS.some(s => s.toLowerCase() === sector.toLowerCase());

    if (!sectorExiste) {
      console.warn(`[Stats] Intento de acceso a sector inválido: "${sector}"`);
      return res.status(400).json({ 
        error: 'Sector inválido', 
        mensaje: `El sector "${sector}" no está en la lista de sectores oficiales de la parroquia.`
      });
    }

    // Usar el nombre oficial de la lista para la query
    const sectorOficial = SECTORES_VALIDOS.find(s => s.toLowerCase() === sector.toLowerCase());

    // Total + desglose por sexo
    const totales = await pool.query(`
SELECT
COUNT(*) AS total_pacientes,
  COUNT(*) FILTER(WHERE p.sexo = 'Masculino') AS total_hombres,
    COUNT(*) FILTER(WHERE p.sexo = 'Femenino') AS total_mujeres,
      COUNT(*) FILTER(WHERE p.fecha_nacimiento IS NOT NULL
          AND EXTRACT(YEAR FROM AGE(CURRENT_DATE, p.fecha_nacimiento)):: INTEGER < 18) AS total_infantes,
  ROUND(AVG(
    CASE WHEN p.fecha_nacimiento IS NOT NULL
            THEN EXTRACT(YEAR FROM AGE(CURRENT_DATE, p.fecha_nacimiento)):: numeric
            ELSE NULL END
  ), 1) AS promedio_edad
      FROM pacientes p
      JOIN sectores s ON p.sector_id = s.id
      WHERE s.nombre = $1 AND p.activo = true
  `, [sectorOficial]);

    // Distribución por tramos de edad
    const distEdades = await pool.query(`
SELECT
CASE
          WHEN EXTRACT(YEAR FROM AGE(CURRENT_DATE, p.fecha_nacimiento)):: INTEGER < 18 THEN 'Menor de 18'
          WHEN EXTRACT(YEAR FROM AGE(CURRENT_DATE, p.fecha_nacimiento))::INTEGER BETWEEN 18 AND 35 THEN '18-35'
          WHEN EXTRACT(YEAR FROM AGE(CURRENT_DATE, p.fecha_nacimiento))::INTEGER BETWEEN 36 AND 50 THEN '36-50'
          WHEN EXTRACT(YEAR FROM AGE(CURRENT_DATE, p.fecha_nacimiento))::INTEGER BETWEEN 51 AND 65 THEN '51-65'
          WHEN EXTRACT(YEAR FROM AGE(CURRENT_DATE, p.fecha_nacimiento)):: INTEGER > 65 THEN 'Mayor de 65'
          ELSE 'Sin datos'
        END AS rango,
  COUNT(*) AS total
      FROM pacientes p
      JOIN sectores s ON p.sector_id = s.id
      WHERE s.nombre = $1 AND p.activo = true AND p.fecha_nacimiento IS NOT NULL
      GROUP BY rango
      ORDER BY MIN(EXTRACT(YEAR FROM AGE(CURRENT_DATE, p.fecha_nacimiento)):: INTEGER)
  `, [sectorOficial]);

    // Top 5 patologías del sector
    const patologiasComunes = await pool.query(`
      SELECT pc.nombre AS patologia, pc.id AS patologia_id, COUNT(*) AS total
      FROM tratamientos t
      JOIN patologias_cie10 pc ON t.patologia_id = pc.id
      JOIN registros r ON r.id = t.registro_id
      JOIN pacientes p ON p.id = r.paciente_id
      JOIN sectores s ON p.sector_id = s.id
      WHERE s.nombre = $1 AND p.activo = true
      GROUP BY pc.nombre, pc.id
      ORDER BY total DESC
      LIMIT 5
    `, [sectorOficial]);

    // Top 5 medicamentos del sector (Requerimientos de Suministros)
    const medicamentosComunes = await pool.query(`
      SELECT m.nombre, COUNT(*) as total
      FROM medicamentos m
      JOIN tratamientos t ON m.tratamiento_id = t.id
      JOIN registros r ON t.registro_id = r.id
      JOIN pacientes p ON r.paciente_id = p.id
      JOIN sectores s ON p.sector_id = s.id
      WHERE s.nombre = $1 AND p.activo = true
      GROUP BY m.nombre
      ORDER BY total DESC
      LIMIT 5
    `, [sectorOficial]);

    // Total registros del sector
    const totalRegistros = await pool.query(`
      SELECT COUNT(*) AS total
      FROM registros r
      JOIN pacientes p ON p.id = r.paciente_id
      JOIN sectores s ON p.sector_id = s.id
      WHERE s.nombre = $1 AND p.activo = true
  `, [sectorOficial]);

    const row = totales.rows[0];
    if (!row) {
      return res.json({
        sector: sectorOficial,
        total_pacientes: 0,
        total_hombres: 0,
        total_mujeres: 0,
        total_infantes: 0,
        promedio_edad: 0,
        total_registros: 0,
        distribucion_edades: [],
        patologias_comunes: [],
        medicamentos_comunes: [],
      });
    }

    res.json({
      sector: sectorOficial,
      total_pacientes: parseInt(row.total_pacientes) || 0,
      total_hombres: parseInt(row.total_hombres) || 0,
      total_mujeres: parseInt(row.total_mujeres) || 0,
      total_infantes: parseInt(row.total_infantes) || 0,
      promedio_edad: parseFloat(row.promedio_edad) || 0,
      total_registros: parseInt(totalRegistros.rows[0]?.total) || 0,
      distribucion_edades: distEdades.rows,
      patologias_comunes: patologiasComunes.rows,
      medicamentos_comunes: medicamentosComunes.rows,
    });
  } catch (error) {
    console.error('Error estadísticas sector:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

// Endpoint para catálogo de patologías CIE-10 (CON BÚSQUEDA DINÁMICA)
app.get('/api/catalogos/patologias', authenticateToken, async (req, res) => {
    const { busqueda, categoria } = req.query;
    try {
        let params = [];
        let whereClauses = [];
        if (busqueda && busqueda.length >= 2) {
            let searchStr = busqueda;
            let conditions = [
                `unaccent(pc.nombre) ILIKE unaccent($${params.length + 1})`,
                `pc.codigo ILIKE $${params.length + 1}`
            ];
            params.push(`%${searchStr}%`);

            // Soporte coloquial: Si busca "cancer" o "cáncer", buscar también "tumor maligno"
            if (/c[áa]ncer/i.test(busqueda)) {
                let termTumor = busqueda.replace(/c[áa]ncer/gi, 'tumor');
                let termMaligno = busqueda.replace(/c[áa]ncer/gi, 'tumor maligno');
                
                conditions.push(`unaccent(pc.nombre) ILIKE unaccent($${params.length + 1})`);
                params.push(`%${termTumor}%`);
                
                conditions.push(`unaccent(pc.nombre) ILIKE unaccent($${params.length + 1})`);
                params.push(`%${termMaligno}%`);
            }

            whereClauses.push(`(${conditions.join(' OR ')})`);
        }

        if (categoria) {
            whereClauses.push(`unaccent(c.nombre) ILIKE unaccent($${params.length + 1})`);
            params.push(categoria);
        }

        let query = `
            SELECT pc.*, c.nombre as categoria 
            FROM patologias_cie10 pc
            JOIN categorias_cie10 c ON pc.categoria_id = c.id
        `;
        
        if (whereClauses.length > 0) {
            query += ' WHERE ' + whereClauses.join(' AND ');
        }

        // Si no hay búsqueda ni categoría, devolvemos conteos por categoría (Resumen)
        if (!busqueda && !categoria) {
            const summaryQuery = `
                SELECT c.nombre as nombre, COUNT(*) as cantidad 
                FROM patologias_cie10 pc
                JOIN categorias_cie10 c ON pc.categoria_id = c.id
                GROUP BY c.nombre 
                ORDER BY cantidad DESC
            `;
            const summary = await pool.query(summaryQuery);
            return res.json({
                resumen: summary.rows,
                total: summary.rows.reduce((acc, row) => acc + parseInt(row.cantidad), 0)
            });
        }

        query += ' ORDER BY nombre ASC LIMIT 100';

        const start = Date.now();
        const result = await pool.query(query, params);
        const duration = Date.now() - start;
        
        if (duration > 500) {
            console.warn(`⚠️ Consulta lenta detectada (${duration}ms): "${busqueda}"`);
        } else {
            console.log(`🔍 Búsqueda completada en ${duration}ms para: "${busqueda}"`);
        }
        
        res.json(result.rows);
    } catch (err) {
        console.error('Error al obtener patologías:', err);
        res.status(500).json({ error: 'Error al obtener patologías' });
    }
});

// Endpoint para obtener total global de patologías (Dashboard)
app.get('/api/catalogos/stats', authenticateToken, async (req, res) => {
    try {
        const result = await pool.query('SELECT COUNT(*) as total FROM patologias_cie10');
        res.json({ total_patologias: parseInt(result.rows[0].total) });
    } catch (err) {
        console.error('Error al obtener stats:', err);
        res.status(500).json({ error: 'Error al obtener estadísticas del catálogo' });
    }
});

// Endpoint para estadísticas de brechas de medicamentos (Necesidades no cubiertas)
app.get('/api/estadisticas/brechas', authenticateToken, async (req, res) => {
    try {
        const query = `
            SELECT m.nombre, COUNT(*) as frecuencia
            FROM medicamentos m
            JOIN tratamientos t ON m.tratamiento_id = t.id
            WHERE m.es_oficial = false
            GROUP BY m.nombre
            ORDER BY frecuencia DESC
            LIMIT 10
        `;
        const result = await pool.query(query);
        res.json(result.rows);
    } catch (err) {
        console.error('Error al obtener brechas de medicamentos:', err);
        res.status(500).json({ error: 'Error al obtener brechas' });
    }
});

// Endpoint para normalizar y fusionar nombres de medicamentos (Admin)
app.post('/api/admin/medicamentos/fusionar', authenticateToken, authorizeRoles('admin'), async (req, res) => {
    const { nombre_erroneo, nombre_correcto } = req.body;
    try {
        const query = `
            UPDATE medicamentos 
            SET nombre = $2, es_oficial = true
            WHERE LOWER(TRIM(nombre)) = LOWER(TRIM($1))
        `;
        await pool.query(query, [nombre_erroneo, nombre_correcto]);
        res.json({ success: true, message: 'Medicamentos normalizados con éxito' });
    } catch (err) {
        console.error('Error al fusionar medicamentos:', err);
        res.status(500).json({ error: 'Error al fusionar' });
    }
});

// ————————————————————————————————————————————————
// POST /api/admin/medicamentos/canonizar
// Convierte una brecha manual en medicamento OFICIAL del catálogo
// Solo Admin. Actualiza todos los registros históricos que la escribieron
// a mano y la marca como es_oficial=true, sin borrar el historial.
// ————————————————————————————————————————————————
app.post('/api/admin/medicamentos/canonizar', authenticateToken, authorizeRoles('admin'), async (req, res) => {
    const { nombre } = req.body;
    if (!nombre || !String(nombre).trim()) {
        return res.status(400).json({ error: 'El nombre del medicamento es obligatorio.' });
    }
    const nombreNorm = String(nombre).trim();
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // 1. Marcar todos los registros históricos con ese nombre a mano como oficiales
        const resUpdate = await client.query(
            `UPDATE medicamentos
             SET es_oficial = true, nombre = $1
             WHERE LOWER(TRIM(nombre)) = LOWER(TRIM($1))
             RETURNING id`,
            [nombreNorm]
        );

        // 2. Si no existían registros históricos, insertamos uno como semilla del catálogo
        // (opcional, para que aparezca en los desplegables en futuros registros)
        // Esto depende de tu arquitectura de catálogo de medicamentos.
        // Si medicamentos solo existen atados a tratamientos, el step anterior es suficiente.
        const afectados = resUpdate.rowCount || 0;

        await client.query('COMMIT');
        res.json({
            success: true,
            message: `Medicamento "${nombreNorm}" añadido oficialmente al catálogo. ${afectados} receta(s) histórica(s) actualizadas.`,
            canonizado: nombreNorm,
            registros_afectados: afectados
        });
    } catch (err) {
        await client.query('ROLLBACK');
        console.error('Error al canonizar medicamento:', err);
        res.status(500).json({ error: 'Error al añadir medicamento al catálogo oficial.' });
    } finally {
        client.release();
    }
});


// (Nota: La ruta canónica POST /api/sync está definida en la sección principal)

// ============================================================
// RUTAS DE DISCAPACIDAD Y MOVILIDAD REDUCIDA (FASE 2)
// ============================================================

app.get('/api/catalogos/discapacidades', authenticateToken, async (req, res) => {
  try {
    const result = await pool.query('SELECT id, nombre, descripcion FROM cat_discapacidades ORDER BY id ASC');
    res.json(result.rows);
  } catch (error) {
    console.error('Error obteniendo catálogo de discapacidades:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

app.post('/api/pacientes/:cedula/discapacidades', authenticateToken, authorizeRoles('admin', 'medico', 'vocero'), async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const cedula = normalizarCedula(req.params.cedula);
    const { discapacidades, requiere_vigilancia } = req.body;
    
    // Obtener ID del paciente
    const pacRes = await client.query('SELECT id FROM pacientes WHERE cedula = $1', [cedula]);
    if (pacRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Paciente no encontrado' });
    }
    const paciente_id = pacRes.rows[0].id;

    // Actualizar bandera de vigilancia
    if (requiere_vigilancia !== undefined) {
      await client.query('UPDATE pacientes SET requiere_vigilancia_constante = $1 WHERE id = $2', [requiere_vigilancia, paciente_id]);
    }

    // Insertar/actualizar discapacidades (Factorizado)
    if (discapacidades) {
      await sincronizarDiscapacidades(client, paciente_id, discapacidades);
    }

    await client.query('COMMIT');
    res.json({ message: 'Perfil de discapacidad actualizado exitosamente' });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error actualizando discapacidades:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  } finally {
    client.release();
  }
});

// ============================================================
// RUTAS DE VACUNACIÓN PEDIÁTRICA (FASE 3)
// ============================================================

app.get('/api/catalogos/vacunas', authenticateToken, async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM cat_vacunas_mpps ORDER BY edad_minima_meses ASC, id ASC');
    res.json(result.rows);
  } catch (error) {
    console.error('Error obteniendo catálogo de vacunas:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

app.get('/api/pacientes/:cedula/vacunas', authenticateToken, authorizeRoles('admin', 'medico', 'vocero'), async (req, res) => {
  const { cedula: cedulaOrId } = req.params;
  const isNumericId = /^\d+$/.test(cedulaOrId) && cedulaOrId.length < 10;
  
  try {
    // Lookup de paciente idéntico al perfil principal para consistencia total
    // Soporta Cédula, ID numérico string, o marcador '-' para pacientes sin identificación
    const pRes = await pool.query(
      'SELECT id, cedula, nombre, fecha_nacimiento FROM pacientes WHERE (cedula = $1 OR id::text = $1 OR (cedula IS NULL AND $1 = \'-\')) AND activo = true LIMIT 1',
      [cedulaOrId]
    );

    if (pRes.rows.length === 0) {
        return res.status(404).json({ error: 'Paciente no encontrado' });
    }
    const paciente = pRes.rows[0];
    
    const edadMeses = paciente.fecha_nacimiento ? 
      Math.floor((new Date() - new Date(paciente.fecha_nacimiento)) / (1000 * 60 * 60 * 24 * 30.44)) : null;

    // Obtener vacunas aplicadas
    const aplicadasQuery = `
      SELECT rv.id, rv.vacuna_id, cv.nombre as vacuna_nombre, rv.numero_dosis, rv.fecha_aplicacion,
             rv.lote_vacuna as nota,
             u.nombre || ' ' || u.apellido as aplicada_por_nombre
      FROM registro_vacunacion rv
      JOIN cat_vacunas_mpps cv ON rv.vacuna_id = cv.id
      LEFT JOIN usuarios u ON rv.aplicada_por = u.id
      WHERE rv.paciente_id = $1
      ORDER BY rv.fecha_aplicacion DESC
    `;
    const aplicadasRes = await pool.query(aplicadasQuery, [paciente.id]);

    // Resumen del esquema (Enviamos dosis_totales real, alias legacy y metadatos de frasco multidosis)
    const esquemaRes = await pool.query(`
      SELECT id, nombre, edad_minima_meses, 
             COALESCE(dosis_totales, 1) as dosis_totales,
             COALESCE(dosis_totales, 1) as dosis_requeridas,
             descripcion,
             COALESCE(es_rutina_pai, true) as es_rutina_pai,
             COALESCE(dosis_por_frasco, 1) as dosis_por_frasco,
             COALESCE(es_liofilizada, false) as es_liofilizada,
             COALESCE(vida_util_abierto_horas, 0) as vida_util_abierto_horas,
             COALESCE(umbral_apertura, 1) as umbral_apertura
      FROM cat_vacunas_mpps 
      ORDER BY edad_minima_meses ASC, id ASC
    `);
    
    res.json({
      edad_meses_calculada: edadMeses,
      esquema_mpps: esquemaRes.rows,
      dosis_aplicadas: aplicadasRes.rows
    });
  } catch (error) {
    console.error('Error obteniendo historial de vacunas:', error);
    res.status(500).json({ error: 'Error obteniendo historial de vacunas: ' + error.message });
  }
});

app.post('/api/pacientes/:cedula/vacunas', authenticateToken, authorizeRoles('admin', 'medico'), async (req, res) => {
  const client = await pool.connect();
  const { cedula: cedulaOrId } = req.params;
  const isNumericId = /^\d+$/.test(cedulaOrId) && cedulaOrId.length < 10;

  try {
    await client.query('BEGIN');
    const { vacuna_id, numero_dosis, fecha_aplicacion, lote_vacuna } = req.body;
    
    const pacRes = await client.query(
      isNumericId 
        ? 'SELECT id FROM pacientes WHERE id = $1'
        : 'SELECT id FROM pacientes WHERE cedula = $1',
      [cedulaOrId]
    );
    
    if (pacRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Paciente no encontrado' });
    }
    const paciente_id = pacRes.rows[0].id;

    const existe = await client.query(
      'SELECT id FROM registro_vacunacion WHERE paciente_id = $1 AND vacuna_id = $2 AND numero_dosis = $3',
      [paciente_id, vacuna_id, numero_dosis]
    );

    if (existe.rows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Esta dosis ya se encuentra registrada para este paciente.' });
    }
    
    await client.query(
      `INSERT INTO registro_vacunacion (paciente_id, vacuna_id, numero_dosis, fecha_aplicacion, lote_vacuna, aplicada_por)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [paciente_id, vacuna_id, numero_dosis, fecha_aplicacion || new Date(), lote_vacuna || null, req.user.id]
    );

    await client.query('COMMIT');
    res.status(201).json({ message: 'Dosis de vacuna registrada exitosamente' });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    console.error('Error registrando vacuna:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  } finally {
    client.release();
  }
});

app.get('/api/reportes/vacunas', authenticateToken, authorizeRoles('admin', 'medico'), async (req, res) => {
  try {
    const query = `
      SELECT 
        v.nombre as biologico, 
        COUNT(rv.id) as total_aplicadas,
        MAX(rv.fecha_aplicacion) as ultima_aplicacion
      FROM cat_vacunas_mpps v
      LEFT JOIN registro_vacunacion rv ON v.id = rv.vacuna_id
      GROUP BY v.id, v.nombre
      ORDER BY total_aplicadas DESC
    `;
    const result = await pool.query(query);
    res.json({ analiticas: result.rows });
  } catch (error) {
    console.error('Error generando reporte de salud:', error);
    res.status(500).json({ error: 'Error generando analíticas' });
  }
});

// PUT /api/catalogos/vacunas/:id — Configurar presentación de frasco y quórum PAI
app.put('/api/catalogos/vacunas/:id', authenticateToken, authorizeRoles('admin', 'medico'), async (req, res) => {
  try {
    const vacunaId = parseInt(req.params.id, 10);
    if (!vacunaId || vacunaId <= 0) {
      return res.status(400).json({ error: 'ID de vacuna inválido' });
    }

    const { dosis_por_frasco, umbral_apertura, vida_util_abierto_horas, es_rutina_pai, es_liofilizada } = req.body;
    const doses = dosis_por_frasco !== undefined ? parseInt(dosis_por_frasco, 10) : undefined;
    const umbral = umbral_apertura !== undefined ? parseInt(umbral_apertura, 10) : undefined;
    const horas = vida_util_abierto_horas !== undefined ? parseInt(vida_util_abierto_horas, 10) : undefined;

    if (doses !== undefined && (isNaN(doses) || doses < 1 || doses > 100)) {
      return res.status(400).json({ error: 'dosis_por_frasco debe estar entre 1 y 100' });
    }
    if (umbral !== undefined && (isNaN(umbral) || umbral < 1 || umbral > 100)) {
      return res.status(400).json({ error: 'umbral_apertura debe estar entre 1 y 100' });
    }
    if (horas !== undefined && (isNaN(horas) || horas < 0 || horas > 720)) {
      return res.status(400).json({ error: 'vida_util_abierto_horas debe estar entre 0 y 720' });
    }

    const result = await pool.query(`
      UPDATE cat_vacunas_mpps
      SET dosis_por_frasco = COALESCE($1, dosis_por_frasco),
          umbral_apertura = COALESCE($2, umbral_apertura),
          vida_util_abierto_horas = COALESCE($3, vida_util_abierto_horas),
          es_rutina_pai = COALESCE($4, es_rutina_pai),
          es_liofilizada = COALESCE($5, es_liofilizada)
      WHERE id = $6
      RETURNING *
    `, [doses ?? null, umbral ?? null, horas ?? null, es_rutina_pai ?? null, es_liofilizada ?? null, vacunaId]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Vacuna no encontrada' });
    }

    res.json({ success: true, vacuna: result.rows[0] });
  } catch (error) {
    handleError(res, error, 'Error actualizando configuración de frasco PAI');
  }
});

// POST /api/device-tokens — Registrar o refrescar Expo Push Token
app.post('/api/device-tokens', authenticateToken, async (req, res) => {
  try {
    const { token, plataforma, tipo = 'expo' } = req.body;
    if (!token || !plataforma) {
      return res.status(400).json({ error: 'token y plataforma son obligatorios' });
    }

    const result = await pool.query(`
      INSERT INTO device_tokens (usuario_id, token, plataforma, tipo, activo, updated_at)
      VALUES ($1, $2, $3, $4, true, NOW())
      ON CONFLICT (usuario_id, token) DO UPDATE SET
        plataforma = EXCLUDED.plataforma,
        tipo = EXCLUDED.tipo,
        activo = true,
        updated_at = NOW()
      RETURNING id, usuario_id, plataforma, tipo, activo, updated_at
    `, [req.user.id, String(token).trim(), String(plataforma).trim(), String(tipo).trim()]);

    res.status(201).json({ success: true, device_token: result.rows[0] });
  } catch (error) {
    handleError(res, error, 'Error registrando token de dispositivo');
  }
});

// ——— HELPERS PUSH EXPO & MOTOR QUÓRUM PAI (FASE 3) ———
const enviarPushExpo = async ({ title, body, data = {}, excludeUserId = null, roles = null }) => {
  try {
    const params = [];
    let sql = `
      SELECT DISTINCT dt.token
      FROM device_tokens dt
      JOIN usuarios u ON dt.usuario_id = u.id
      LEFT JOIN roles r ON u.rol_id = r.id
      WHERE dt.activo = true
        AND u.activo = true
        AND (dt.token LIKE 'ExponentPushToken[%' OR dt.token LIKE 'ExpoPushToken[%')
    `;
    if (excludeUserId) {
      params.push(excludeUserId);
      sql += ` AND u.id <> $${params.length}`;
    }
    if (Array.isArray(roles) && roles.length > 0) {
      params.push(roles.map(r => String(r).toLowerCase()));
      sql += ` AND LOWER(r.nombre) = ANY($${params.length})`;
    }

    const resTokens = await pool.query(sql, params);
    const tokens = resTokens.rows.map(r => r.token).filter(Boolean);
    if (tokens.length === 0) return { enviados: 0 };

    const axios = require('axios');
    let enviados = 0;
    for (let i = 0; i < tokens.length; i += 100) {
      const lote = tokens.slice(i, i + 100);
      const messages = lote.map(to => ({ to, sound: 'default', title, body, data }));
      const pushRes = await axios.post('https://exp.host/--/api/v2/push/send', messages, {
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        timeout: 8000,
      });
      const tickets = pushRes.data?.data || [];
      enviados += lote.length;

      // Desactivar tokens expirados/desinstalados reportados por Expo
      for (let idx = 0; idx < tickets.length; idx++) {
        if (tickets[idx]?.details?.error === 'DeviceNotRegistered' && lote[idx]) {
          await pool.query('UPDATE device_tokens SET activo = false WHERE token = $1', [lote[idx]]).catch(() => {});
        }
      }
    }
    return { enviados };
  } catch (err) {
    console.warn('[PUSH-EXPO] Aviso no bloqueante:', err.message);
    return { enviados: 0 };
  }
};

const calcularEstadoPai = async () => {
  const vacunasRes = await pool.query('SELECT * FROM cat_vacunas_mpps ORDER BY edad_minima_meses ASC, id ASC');
  const vacunasRutina = vacunasRes.rows.filter(v => v.es_rutina_pai !== false);

  const pacientesRes = await pool.query(`
    SELECT p.id, p.cedula, p.cedula_representante, p.nombre, p.apellido,
           COALESCE(NULLIF(TRIM(p.telefono), ''), rep.telefono) AS telefono,
           TRIM(CONCAT(COALESCE(rep.nombre, ''), ' ', COALESCE(rep.apellido, ''))) AS representante_nombre,
           p.fecha_nacimiento, s.nombre AS sector,
           (EXTRACT(YEAR FROM age(CURRENT_DATE, p.fecha_nacimiento)) * 12 + 
            EXTRACT(MONTH FROM age(CURRENT_DATE, p.fecha_nacimiento)))::INTEGER AS edad_meses
    FROM pacientes p
    LEFT JOIN sectores s ON p.sector_id = s.id
    LEFT JOIN LATERAL (
      SELECT rpac.nombre, rpac.apellido, rpac.telefono
      FROM pacientes rpac
      WHERE p.cedula_representante IS NOT NULL
        AND TRIM(p.cedula_representante) <> ''
        AND rpac.activo = true
        AND regexp_replace(COALESCE(rpac.cedula, ''), '[^0-9]', '', 'g')
          = regexp_replace(p.cedula_representante, '[^0-9]', '', 'g')
      LIMIT 1
    ) rep ON true
    WHERE p.activo = true AND p.fecha_nacimiento IS NOT NULL 
      AND p.fecha_nacimiento >= (CURRENT_DATE - INTERVAL '12 years')
    ORDER BY p.fecha_nacimiento DESC
  `);

  const infantes = pacientesRes.rows;
  infantes.forEach(i => { i.edad_meses = Number(i.edad_meses) || 0; });
  const infantIds = infantes.map(p => p.id);

  let aplicaciones = [];
  if (infantIds.length > 0) {
    const appRes = await pool.query(
      'SELECT paciente_id, vacuna_id, numero_dosis FROM registro_vacunacion WHERE paciente_id = ANY($1)',
      [infantIds]
    );
    aplicaciones = appRes.rows;
  }

  const totalInfantes = infantes.length;
  let infantesProtegidos = 0;
  const mapaVacunas = {};

  vacunasRutina.forEach(v => {
    const dosisFrasco = Math.max(parseInt(v.dosis_por_frasco, 10) || 1, 1);
    const umbral = Math.max(parseInt(v.umbral_apertura, 10) || 1, 1);
    mapaVacunas[v.id] = {
      vacuna_id: v.id,
      id: v.id,
      nombre: v.nombre,
      edad_minima_meses: v.edad_minima_meses ?? 0,
      dosis_totales: v.dosis_totales || 1,
      es_liofilizada: !!v.es_liofilizada,
      dosis_por_frasco: dosisFrasco,
      vida_util_abierto_horas: parseInt(v.vida_util_abierto_horas, 10) || 0,
      umbral_apertura: umbral,
      faltantes: 0,
      ninos: []
    };
  });

  infantes.forEach(infante => {
    let esquemaCompleto = true;
    const dosisAplicadas = aplicaciones.filter(a => a.paciente_id === infante.id);

    vacunasRutina.forEach(vac => {
      if (infante.edad_meses >= (vac.edad_minima_meses ?? 0)) {
        const dosisPuestas = dosisAplicadas.filter(a => a.vacuna_id === vac.id).length;
        const requeridas = vac.dosis_totales || 1;

        if (dosisPuestas < requeridas) {
          esquemaCompleto = false;
          const entry = mapaVacunas[vac.id];
          entry.faltantes += 1;
          entry.ninos.push({
            id: infante.id,
            nombre: infante.nombre,
            apellido: infante.apellido,
            cedula: infante.cedula,
            representante_nombre: infante.representante_nombre || null,
            cedula_representante: infante.cedula_representante,
            telefono: infante.telefono,
            sector: infante.sector || 'Sin sector',
            edad_meses: infante.edad_meses,
            dosis_aplicadas: dosisPuestas,
            dosis_requeridas: requeridas
          });
        }
      }
    });

    if (esquemaCompleto) infantesProtegidos++;
  });

  const ranking = Object.values(mapaVacunas)
    .filter(v => v.faltantes > 0)
    .map(v => ({ id: v.id, nombre: v.nombre, faltantes: v.faltantes }))
    .sort((a, b) => b.faltantes - a.faltantes)
    .slice(0, 5);

  const estadoRank = { LISTO_PARA_ABRIR: 0, EN_ESPERA_QUORUM: 1, MONODOSIS: 2, SIN_PENDIENTES: 3 };

  const convocatoriasFrasco = Object.values(mapaVacunas).map(v => {
    const pendientes = v.faltantes;
    let estadoApertura = 'SIN_PENDIENTES';
    if (pendientes > 0) {
      if (v.dosis_por_frasco <= 1) estadoApertura = 'MONODOSIS';
      else if (pendientes >= v.umbral_apertura) estadoApertura = 'LISTO_PARA_ABRIR';
      else estadoApertura = 'EN_ESPERA_QUORUM';
    }

    const porcentajeUmbral = v.dosis_por_frasco <= 1
      ? (pendientes > 0 ? 100 : 0)
      : Math.min(Math.round((pendientes / v.umbral_apertura) * 100), 999);

    return {
      vacuna_id: v.vacuna_id,
      nombre: v.nombre,
      es_liofilizada: v.es_liofilizada,
      dosis_por_frasco: v.dosis_por_frasco,
      vida_util_abierto_horas: v.vida_util_abierto_horas,
      umbral_apertura: v.umbral_apertura,
      ninos_pendientes: pendientes,
      porcentaje_umbral: porcentajeUmbral,
      frascos_requeridos: pendientes > 0 ? Math.ceil(pendientes / v.dosis_por_frasco) : 0,
      estado_apertura: estadoApertura,
      ninos: v.ninos
    };
  }).sort((a, b) => {
    const diffEstado = estadoRank[a.estado_apertura] - estadoRank[b.estado_apertura];
    return diffEstado !== 0 ? diffEstado : b.porcentaje_umbral - a.porcentaje_umbral;
  });

  return {
    total_infantes: totalInfantes,
    protegidos: infantesProtegidos,
    riesgo: totalInfantes - infantesProtegidos,
    cobertura_pct: totalInfantes > 0 ? parseFloat(((infantesProtegidos / totalInfantes) * 100).toFixed(1)) : 0,
    ranking_brechas: ranking,
    convocatorias_frasco: convocatoriasFrasco,
    resumen_frascos: {
      listos_para_abrir: convocatoriasFrasco.filter(c => c.estado_apertura === 'LISTO_PARA_ABRIR').length,
      en_espera_quorum: convocatoriasFrasco.filter(c => c.estado_apertura === 'EN_ESPERA_QUORUM').length,
      monodosis_pendientes: convocatoriasFrasco.filter(c => c.estado_apertura === 'MONODOSIS').length
    }
  };
};

const notificarQuorumPaiSiCorresponde = async () => {
  try {
    const estado = await calcularEstadoPai();
    const listos = (estado.convocatorias_frasco || []).filter(c => c.estado_apertura === 'LISTO_PARA_ABRIR');
    if (listos.length === 0) return;

    const staffRes = await pool.query(`
      SELECT u.id
      FROM usuarios u
      JOIN roles r ON u.rol_id = r.id
      WHERE u.activo = true AND LOWER(r.nombre) IN ('admin', 'medico', 'vocero')
    `);
    if (staffRes.rows.length === 0) return;

    for (const conv of listos) {
      const titulo = `¡Quórum PAI listo: ${conv.nombre}!`;
      const existeReciente = await pool.query(
        `SELECT 1 FROM notificaciones_usuarios
         WHERE titulo = $1 AND created_at >= NOW() - INTERVAL '24 hours' LIMIT 1`,
        [titulo]
      );
      if (existeReciente.rows.length > 0) continue;

      const mensaje = `Ya hay ${conv.ninos_pendientes} niños pendientes (tope ${conv.umbral_apertura} para frasco de ${conv.dosis_por_frasco} dosis). Revisa el Dashboard PAI para contactar representantes y convocar jornada.`;
      for (const u of staffRes.rows) {
        await pool.query(
          `INSERT INTO notificaciones_usuarios (usuario_id, titulo, mensaje, leida)
           VALUES ($1, $2, $3, false)`,
          [u.id, titulo, mensaje]
        );
      }

      await enviarPushExpo({
        title: `💉 ${titulo}`,
        body: mensaje,
        data: { tipo: 'quorum_pai', vacuna_id: conv.vacuna_id },
        roles: ['admin', 'medico', 'vocero']
      });
    }
  } catch (err) {
    console.warn('[PAI-QUORUM-NOTIFY] Aviso no bloqueante:', err.message);
  }
};

// Endpoint Maestro Fase 19 + Quórum Frascos Multidosis: Radiografía Epidemiológica PAI
app.get('/api/reportes/vacunacion-pediatrica', authenticateToken, authorizeRoles('admin', 'medico', 'vocero'), async (req, res) => {
  try {
    const estado = await calcularEstadoPai();
    res.json(estado);
  } catch (error) {
    console.error("Error generando analíticas PAI:", error);
    res.status(500).json({ error: 'Error generando analíticas PAI' });
  }
});

// Endpoint Fase 21: Analíticas de Discapacidad y Movilidad Reducida (CONAPDIS)
app.get('/api/reportes/discapacidad', authenticateToken, authorizeRoles('admin', 'medico', 'vocero'), async (req, res) => {
  try {
    const query = `
      SELECT 
        (SELECT COUNT(*) FROM pacientes WHERE activo = true) as total_poblacion,
        COUNT(DISTINCT pd.paciente_id) as total_con_discapacidad,
        COUNT(DISTINCT p.id) FILTER (WHERE p.requiere_vigilancia_constante = true) as total_vigilancia,
        COUNT(pd.id) FILTER (WHERE pd.posee_certificado_conapdis = true) as total_certificados,
        COALESCE((
          SELECT json_agg(json_build_object('name', sub.nombre, 'population', count_row))
          FROM (
            SELECT cd.nombre, COUNT(pd2.id) as count_row
            FROM cat_discapacidades cd
            LEFT JOIN (
              SELECT pd_in.id, pd_in.discapacidad_id
              FROM paciente_discapacidades pd_in
              JOIN pacientes p2 ON pd_in.paciente_id = p2.id
              WHERE p2.activo = true
            ) pd2 ON cd.id = pd2.discapacidad_id
            GROUP BY cd.nombre
            ORDER BY count_row DESC, cd.nombre ASC
          ) sub
        ), '[]'::json) as distribucion_tipos
      FROM pacientes p
      LEFT JOIN paciente_discapacidades pd ON p.id = pd.paciente_id
      WHERE p.activo = true
    `;
    const result = await pool.query(query);
    const data = result.rows[0];

    const detalleRes = await pool.query(`
      SELECT
        p.id,
        p.cedula,
        p.nombre,
        p.apellido,
        EXTRACT(YEAR FROM AGE(CURRENT_DATE, p.fecha_nacimiento))::INTEGER AS edad,
        COALESCE(s.nombre, 'N/A') AS sector,
        p.requiere_vigilancia_constante,
        json_agg(json_build_object(
          'tipo', cd.nombre,
          'posee_certificado_conapdis', pd.posee_certificado_conapdis,
          'numero_certificado', pd.numero_certificado,
          'observaciones', pd.observaciones
        ) ORDER BY cd.id) AS discapacidades
      FROM pacientes p
      JOIN paciente_discapacidades pd ON p.id = pd.paciente_id
      JOIN cat_discapacidades cd ON pd.discapacidad_id = cd.id
      LEFT JOIN sectores s ON p.sector_id = s.id
      WHERE p.activo = true
      GROUP BY p.id, p.cedula, p.nombre, p.apellido, p.fecha_nacimiento, s.nombre, p.requiere_vigilancia_constante
      ORDER BY p.nombre ASC, p.apellido ASC
    `);

    res.json({
      total_poblacion: parseInt(data.total_poblacion || 0),
      total_con_discapacidad: parseInt(data.total_con_discapacidad || 0),
      total_vigilancia: parseInt(data.total_vigilancia || 0),
      total_certificados: parseInt(data.total_certificados || 0),
      indice_discapacidad: data.total_poblacion > 0 ? parseFloat(((data.total_con_discapacidad / data.total_poblacion) * 100).toFixed(1)) : 0,
      distribucion_tipos: data.distribucion_tipos,
      detalle_pacientes: detalleRes.rows
    });
  } catch (error) {
    console.error('Error generando analíticas de discapacidad:', error);
    res.status(500).json({ error: 'Error generando analíticas de discapacidad' });
  }
});

app.delete('/api/pacientes/:cedula/vacunas/:dosis_id', authenticateToken, authorizeRoles('admin', 'medico'), async (req, res) => {
  const client = await pool.connect();
  const { cedula: cedulaOrId, dosis_id } = req.params;
  const isNumericId = /^\d+$/.test(cedulaOrId) && cedulaOrId.length < 10;

  try {
    await client.query('BEGIN');
    const pacRes = await client.query(
      isNumericId 
        ? 'SELECT id FROM pacientes WHERE id = $1'
        : 'SELECT id FROM pacientes WHERE cedula = $1',
      [cedulaOrId]
    );

    if (pacRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Paciente no encontrado' });
    }
    const paciente_id = pacRes.rows[0].id;

    const result = await client.query(
      'DELETE FROM registro_vacunacion WHERE id = $1 AND paciente_id = $2 RETURNING id', 
      [dosis_id, paciente_id]
    );
    
    if (result.rowCount === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Dosis no encontrada para este paciente' });
    }

    await client.query('COMMIT');
    res.json({ message: 'Dosis eliminada correctamente' });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    console.error('Error eliminando dosis:', error);
    res.status(500).json({ error: 'Error interno' });
  } finally {
    client.release();
  }
});

// ============================================================
// RUTAS DE JORNADAS Y NOTIFICACIONES (FASE 4 / Refinamiento FASE 15)
// ============================================================

app.post('/api/jornadas', apiLimiter, authenticateToken, authorizeRoles('admin', 'medico'), validateBody('jornada'), async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { titulo, descripcion, fecha, lugar, sector } = req.body;
    
    // 1. Mapear fecha (Format: DD/MM/YYYY HH:MM -> ISO)
    let fechaISO = null;
    if (fecha && fecha.includes('/')) {
       const [f, h] = fecha.split(' ');
       const [d, m, a] = f.split('/');
       fechaISO = `${a}-${m}-${d}T${h}:00`;
    }

    // 2. Mapear sector (Opcional) — Solo si el usuario seleccionó un sector específico
    let sector_id = null;
    if (sector && String(sector).trim() !== '') {
      const sectorTrimmed = String(sector).trim();
      const resS = await client.query('SELECT id FROM sectores WHERE nombre ILIKE $1', [sectorTrimmed]);
      if (resS.rows.length > 0) sector_id = resS.rows[0].id;
    }

    // 3. Insertar jornada
    const jornadaRes = await client.query(
      `INSERT INTO jornadas_salud (titulo, descripcion, fecha_jornada, lugar, sector_id, creada_por)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [titulo, descripcion || '', fechaISO || new Date(), lugar, sector_id, req.user.id]
    );
    const jornada_id = jornadaRes.rows[0].id;

    // 4. Generar notificaciones para TODOS los usuarios activos
    // En la Parroquia 23 de Enero, toda la comunidad debe estar informada
    // El sector se guarda en la jornada como referencia, pero TODOS reciben la notificación
    const notifQuery = 'SELECT id FROM usuarios WHERE activo = true';
    const notifParams = [];

    const resU = await client.query(notifQuery, notifParams);
    const mensajeNotif = `${titulo} el ${fecha} en ${lugar}. ${descripcion || ''}`;

    for (const u of resU.rows) {
      await client.query(
        `INSERT INTO notificaciones_usuarios (usuario_id, jornada_id, titulo, mensaje, leida)
         VALUES ($1, $2, $3, $4, false)`,
        [u.id, jornada_id, `Nueva Jornada: ${titulo}`, mensajeNotif]
      );
    }

    await client.query('COMMIT');

    // Disparar notificaciones Push reales a la comunidad sin bloquear la respuesta
    setImmediate(() => {
      enviarPushExpo({
        title: `📢 Jornada: ${titulo}`,
        body: `${fecha} · ${lugar}`,
        data: { tipo: 'jornada', jornada_id },
        excludeUserId: req.user.id
      }).catch(() => {});
    });

    res.json({ success: true, jornada_id, notificados: resU.rowCount });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    handleError(res, error, 'Error al crear la jornada comunitaria');
  } finally {
    if (client) client.release();
  }
});

app.get('/api/jornadas', authenticateToken, async (req, res) => {
  try {
    const query = `
      SELECT js.*, s.nombre as sector_nombre, u.nombre || ' ' || u.apellido as creador 
      FROM jornadas_salud js
      LEFT JOIN sectores s ON js.sector_id = s.id
      LEFT JOIN usuarios u ON js.creada_por = u.id
      WHERE js.activa = true AND js.fecha_jornada >= CURRENT_DATE
      ORDER BY js.fecha_jornada ASC
    `;
    const result = await pool.query(query);
    res.json(result.rows);
  } catch (error) {
    console.error('Error obteniendo jornadas:', error);
    res.status(500).json({ error: 'Error al cargar jornadas' });
  }
});

app.get('/api/notificaciones', authenticateToken, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT * FROM notificaciones_usuarios 
       WHERE usuario_id = $1 
       ORDER BY created_at DESC LIMIT 50`,
      [req.user.id]
    );
    // Calcular no leídas
    const unread = result.rows.filter(r => !r.leida).length;
    res.json({ no_leidas: unread, notificaciones: result.rows });
  } catch (error) {
    console.error('Error obteniendo notificaciones:', error);
    res.status(500).json({ error: 'Error al cargar notificaciones' });
  }
});

app.put('/api/notificaciones/:id/leer', authenticateToken, async (req, res) => {
  try {
    await pool.query('UPDATE notificaciones_usuarios SET leida = true WHERE id = $1 AND usuario_id = $2', [req.params.id, req.user.id]);
    res.json({ message: 'Notificación marcada como leída' });
  } catch (error) {
    res.status(500).json({ error: 'Error al actualizar notificación' });
  }
});

// ============================================================
// MÓDULO DISCAPACIDAD (FASE 2)
// ============================================================
app.get('/api/discapacidades/catalogo', authenticateToken, async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM cat_discapacidades ORDER BY id ASC');
    res.json(result.rows);
  } catch (error) {
    console.error('Error cargando catálogo discapacidades:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

// ============================================================
// IA Y ALERTAS PREDICTIVAS (FASE 1 Y 2)
// ============================================================

app.get('/api/ia/alertas-predictivas', authenticateToken, authorizeRoles('admin', 'medico', 'vocero'), async (req, res) => {
  try {
    const alertas = [];
    
    // 1. Pacientes sin seguimiento > 30 días
    const queryPacientesSinSeguimiento = `
      SELECT p.id, p.nombre, p.apellido, MAX(r.fecha) as ultima_fecha
      FROM pacientes p
      JOIN registros r ON p.id = r.paciente_id
      WHERE p.activo = true
      GROUP BY p.id, p.nombre, p.apellido
      HAVING MAX(r.fecha) < CURRENT_DATE - INTERVAL '30 days'
      ORDER BY ultima_fecha ASC
      LIMIT 10
    `;
    const resSinSeguimiento = await pool.query(queryPacientesSinSeguimiento);
    if (resSinSeguimiento.rows.length > 0) {
      alertas.push({
        tipo: 'seguimiento',
        nivel: 'media',
        titulo: 'Pacientes sin seguimiento',
        mensaje: `Hay ${resSinSeguimiento.rows.length} pacientes que no asisten a consulta desde hace más de 30 días.`
      });
    }

    // 2. Incremento inusual de patologías en la última semana
    const queryBrotes = `
      SELECT s.nombre as sector, pc.nombre as patologia, COUNT(t.id) as casos_recientes
      FROM tratamientos t
      JOIN registros r ON t.registro_id = r.id
      JOIN pacientes p ON r.paciente_id = p.id
      JOIN sectores s ON p.sector_id = s.id
      JOIN patologias_cie10 pc ON t.patologia_id = pc.id
      WHERE r.fecha >= CURRENT_DATE - INTERVAL '7 days'
        AND p.activo = true
        AND pc.codigo NOT LIKE 'Z00%'
        AND pc.nombre NOT ILIKE '%examen médico general%'
        AND pc.nombre NOT ILIKE '%control sano%'
        AND pc.nombre NOT ILIKE '%consulta general%'
      GROUP BY s.nombre, pc.nombre
      HAVING COUNT(t.id) >= 3
      ORDER BY casos_recientes DESC
    `;
    const resBrotes = await pool.query(queryBrotes);
    if (resBrotes.rows.length > 0) {
      resBrotes.rows.forEach(brote => {
        alertas.push({
          tipo: 'brote',
          nivel: 'alta',
          titulo: 'Posible Brote Detectado',
          mensaje: `Se registraron ${brote.casos_recientes} casos recientes de ${brote.patologia} en el sector ${brote.sector}.`
        });
      });
    }

    // 3. Alertas de Quórum PAI Multidosis (cuando se alcanza el tope de niños para abrir frasco)
    const paiEstado = await calcularEstadoPai();
    const vacunasListas = (paiEstado.convocatorias_frasco || []).filter(c => c.estado_apertura === 'LISTO_PARA_ABRIR');
    vacunasListas.forEach(conv => {
      alertas.push({
        tipo: 'quorum_pai',
        nivel: 'alta',
        vacuna_id: conv.vacuna_id,
        titulo: `¡Quórum PAI listo: ${conv.nombre}!`,
        mensaje: `Ya hay ${conv.ninos_pendientes} niños pendientes (tope ${conv.umbral_apertura} para frasco de ${conv.dosis_por_frasco} dosis${conv.vida_util_abierto_horas === 6 ? ', límite 6h' : ''}). Toca para ver representantes y convocar.`
      });
    });

    res.json(alertas);
  } catch (error) {
    console.error('Error generando alertas predictivas:', error);
    res.status(500).json({ error: 'Error interno generando alertas' });
  }
});

app.post('/api/ia/sugerir-cie10', authenticateToken, authorizeRoles('admin', 'medico', 'vocero'), async (req, res) => {
  const { sintomas } = req.body;
  if (!sintomas) return res.status(400).json({ error: 'Debes proporcionar los síntomas del paciente' });

  try {
    const iaApiKey = process.env.OPENROUTER_API_KEY || process.env.GROQ_API_KEY;
    if (!iaApiKey) {
      return res.status(500).json({ error: 'API Key de IA no configurada en el servidor' });
    }

    const axios = require('axios');
    const systemPrompt = `Eres un asistente médico de apoyo para el sistema SIVICO23 en Venezuela.
Basándote en los síntomas descritos, sugiere los 3 códigos CIE-10 más probables.
Responde estrictamente en formato JSON: { "sugerencias": [ { "codigo": "J18.9", "descripcion": "Neumonía, no especificada", "justificacion": "basado en fiebre y tos", "confianza": 85 } ] }
NO diagnostiques. Solo sugiere para que el médico evalúe.`;

    // Determinar proveedor: OpenRouter (preferido) o Groq (fallback)
    const useOpenRouter = !!process.env.OPENROUTER_API_KEY;
    const apiUrl = useOpenRouter
      ? 'https://openrouter.ai/api/v1/chat/completions'
      : 'https://api.groq.com/openai/v1/chat/completions';
    const modelName = useOpenRouter
      ? 'meta-llama/llama-3.3-70b-instruct'
      : 'llama-3.3-70b-versatile';

    const headers = {
      'Authorization': `Bearer ${iaApiKey}`,
      'Content-Type': 'application/json'
    };
    if (useOpenRouter) {
      headers['HTTP-Referer'] = 'https://sivico23.ve';
      headers['X-Title'] = 'SIVICO23';
    }

    const response = await axios.post(apiUrl, {
      model: modelName,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: `Síntomas del paciente: ${sintomas}` }
      ],
      response_format: { type: "json_object" }
    }, { headers });

    const aiContent = response.data.choices[0].message.content;
    const parsed = JSON.parse(aiContent);
    res.json(parsed);
  } catch (error) {
    console.error('Error al contactar IA:', error.response?.data || error.message);
    res.status(500).json({ error: 'Error del asistente de inteligencia artificial' });
  }
});

// ============================================================
// SERVIDOR
// ============================================================

if (require.main === module) {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`
╔════════════════════════════════════════╗
║   SIVICO23 FASE 2 — Backend API       ║
║   Puerto: ${PORT}                         ║
║   PostgreSQL: Conectado                ║
║   Estado: ✅ Operativo                 ║
╚════════════════════════════════════════╝
`);
  });
}

module.exports = app;

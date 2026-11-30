/* POST /api/informes   Body: { nombre, telefono, correo, mensaje, interes, origen }

   La cápsula de "pedir informes" del sitio. Quien la llena NO está comprando:
   está levantando la mano. Por eso este endpoint no toca productos, ni cuentas,
   ni membresías. Solo captura y avisa.

   Tres destinos, en este orden y a proposito:
     1. Supabase (tabla informes). Es el unico que NO puede fallar en silencio:
        si esto truena, se responde error y la persona lo vuelve a intentar.
     2. GoHighLevel. Ahi es donde el equipo trabaja los leads. Necesita
        GHL_TOKEN y GHL_LOCATION_ID en Vercel; mientras no existan, el lead
        igual queda guardado y avisado, y GHL se prende solo cuando se pongan.
     3. Un correo de aviso. Para que alguien se entere hoy, aunque GHL no este.
   Que fallen 2 o 3 nunca pierde el lead, porque 1 ya lo guardo.

   La tabla informes trae RLS prendido y sin politicas: se escribe aqui con la
   llave de servicio, no desde el navegador. */
const L = require("./_lib");

const GHL_API = "https://services.leadconnectorhq.com";
const GHL_VER = "2021-07-28";
const TOPE_MS = 10 * 60 * 1000;   /* mismo contacto, 10 minutos */

const corta = (v, n) => { const s = v == null ? null : String(v).trim(); return s ? s.slice(0, n) : null; };

/* GHL quiere E.164. Un numero de 10 digitos aqui es de Estados Unidos. */
function telE164(v) {
  const d = String(v || "").replace(/[^\d]/g, "");
  if (!d) return null;
  if (d.length === 10) return "+1" + d;
  if (d.length === 11 && d[0] === "1") return "+" + d;
  return "+" + d;
}

function partirNombre(n) {
  const p = String(n || "").trim().split(/\s+/).filter(Boolean);
  if (!p.length) return { firstName: null, lastName: null };
  return { firstName: p[0], lastName: p.slice(1).join(" ") || null };
}

async function aGHL(d) {
  const token = process.env.GHL_TOKEN;
  const loc = process.env.GHL_LOCATION_ID;
  if (!token || !loc) return { ok: false, razon: "sin_configurar" };

  const { firstName, lastName } = partirNombre(d.nombre);
  const cuerpo = {
    locationId: loc,
    firstName, lastName,
    email: d.correo || undefined,
    phone: d.telefono ? telE164(d.telefono) : undefined,
    source: "Sitio TNP · informes",
    tags: ["informes-web", d.interes ? ("interes-" + d.interes) : null].filter(Boolean),
  };

  const r = await fetch(GHL_API + "/contacts/", {
    method: "POST",
    headers: { authorization: "Bearer " + token, version: GHL_VER, "content-type": "application/json" },
    body: JSON.stringify(cuerpo),
  });
  const b = await r.json().catch(() => null);

  /* 400 con "duplicated contact" trae el id del que ya existia: eso NO es error. */
  const id = (b && b.contact && b.contact.id) ||
             (b && b.meta && b.meta.contactId) || null;
  if (!r.ok && !id) return { ok: false, razon: (b && (b.message || b.error)) || ("ghl " + r.status) };

  /* El recado va como nota. Si la nota falla, el lead ya entro: no se reintenta. */
  if (id && d.mensaje) {
    try {
      await fetch(GHL_API + "/contacts/" + id + "/notes", {
        method: "POST",
        headers: { authorization: "Bearer " + token, version: GHL_VER, "content-type": "application/json" },
        body: JSON.stringify({ body: d.mensaje }),
      });
    } catch (e) { console.error("ghl nota", e && e.message); }
  }
  return { ok: true, id };
}

/* El aviso va sin boton: no hay a donde mandar a quien lo lee. */
function avisoHTML(d) {
  const esc = s => String(s).replace(/[<>&]/g, c => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" }[c]));
  const linea = (k, v) => v ? `<b>${k}:</b> ${esc(v)}` : null;
  const datos = [
    linea("Nombre", d.nombre), linea("Teléfono", d.telefono),
    linea("Correo", d.correo), linea("Le interesa", d.interes),
  ].filter(Boolean).join("<br>");
  return L.plantilla("Alguien pidió informes.", [
    datos,
    d.mensaje ? ("<b>Su recado:</b><br>" + esc(d.mensaje)) : "No dejó recado.",
  ], null, null);
}

module.exports = async (req, res) => {
  if (L.cors(req, res)) return;
  if (req.method !== "POST") { res.status(405).json({ error: "metodo" }); return; }

  const b = req.body || {};
  const d = {
    nombre: corta(b.nombre, 80),
    telefono: corta(b.telefono, 30),
    correo: (corta(b.correo, 120) || "").toLowerCase() || null,
    mensaje: corta(b.mensaje, 1200),
    interes: corta(b.interes, 40),
    origen: corta(b.origen, 40) || "sitio",
  };

  if (!d.nombre) { res.status(400).json({ error: "nombre", mensaje: "Escribe tu nombre." }); return; }
  if (d.correo && !L.correoValido(d.correo)) {
    res.status(400).json({ error: "correo", mensaje: "Ese correo no se ve bien." }); return;
  }
  /* Con uno de los dos basta: hay quien prefiere que le marquen y quien no. */
  if (!d.correo && !d.telefono) {
    res.status(400).json({ error: "contacto", mensaje: "Déjanos un teléfono o un correo para poder contestarte." });
    return;
  }

  /* Tope: el mismo contacto no llena la bandeja diez veces por darle al boton. */
  try {
    const q = d.correo ? "correo=eq." + encodeURIComponent(d.correo)
                       : "telefono=eq." + encodeURIComponent(d.telefono);
    const previo = L.unaFila(await L.dbSel("informes",
      "select=creado&order=creado.desc&limit=1&" + q));
    if (previo && (Date.now() - Date.parse(previo.creado)) < TOPE_MS) {
      res.status(200).json({ ok: true, repetido: true });
      return;
    }
  } catch (e) { console.error("informes leer", e && e.message); }

  /* 1. Guardar. Esto si puede fallar hacia afuera: sin esto no hay lead. */
  let fila = null;
  try {
    fila = L.unaFila(await L.dbIns("informes", [d]));
  } catch (e) {
    console.error("informes guardar", e && e.message);
    res.status(500).json({ error: "servidor",
      mensaje: "No se pudo enviar. Inténtalo otra vez o márcanos al (972) 785-7171." });
    return;
  }

  /* 2. GoHighLevel. */
  let ghl = { ok: false, razon: "sin_intentar" };
  try { ghl = await aGHL(d); } catch (e) { ghl = { ok: false, razon: e && e.message }; }
  if (!ghl.ok) console.error("informes ghl", ghl.razon);
  /* Se marca por id, no por correo: dos personas pueden compartir telefono. */
  if (fila && fila.id) {
    try {
      await L.dbUpd("informes", "id=eq." + fila.id,
        ghl.ok ? { ghl_id: ghl.id } : { ghl_error: String(ghl.razon).slice(0, 200) });
    } catch (e) { console.error("informes marcar", e && e.message); }
  }

  /* 3. El aviso por correo. */
  try {
    const para = process.env.AVISOS_PARA || "info@tunuevoplan.com";
    await L.correo(para, "Informes: " + d.nombre + (d.interes ? " · " + d.interes : ""),
      avisoHTML(d),
      ["Alguien pidió informes.", "Nombre: " + d.nombre,
       d.telefono ? "Teléfono: " + d.telefono : null,
       d.correo ? "Correo: " + d.correo : null,
       d.interes ? "Le interesa: " + d.interes : null,
       d.mensaje ? "Recado: " + d.mensaje : null].filter(Boolean).join("\n"));
  } catch (e) { console.error("informes aviso", e && e.message); }

  res.status(200).json({ ok: true });
};

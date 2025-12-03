// backend/index.js
// ===============================================
// Backend UJAT RegBot - DACyTI
// Carga PDFs de reglamentos y llama a Gemini por HTTP
// ===============================================

const path = require('path');
const fs = require('fs');
const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const { GoogleGenAI } = require('@google/genai'); // 👈 Librería oficial
const pdf = require('pdf-parse-new');

dotenv.config({
  path: path.join(__dirname, '..', 'api.env'),
});

const PORT = process.env.PORT || 3000;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

if (!GEMINI_API_KEY) {
  console.error('❌ Falta GEMINI_API_KEY en api.env (en la carpeta raíz del proyecto)');
  process.exit(1);
}

// Cliente de Gemini con la nueva librería
const ai = new GoogleGenAI({
  apiKey: GEMINI_API_KEY,
});

// Modelo que te muestra AI Studio
const GEMINI_MODEL = 'gemini-2.5-flash';

// 2. Configuración de reglamentos (PDF)
const reglamentosDir = path.join(__dirname, 'reglamentos_dacyti');

let reglamentos = []; // { nombre, ruta, texto, textoLower }
let reglamentosReady = false; // para saber si ya se cargaron

// Helper para parsear un PDF a texto usando pdf-parse-new
async function parsePdfBuffer(buffer, fileName) {
  try {
    const data = await pdf(buffer); // pdf-parse-new expone una función(pdfBuffer)
    if (!data || !data.text) {
      console.warn(`   ⚠️ No se obtuvo texto de ${fileName}`);
      return '';
    }
    return data.text;
  } catch (err) {
    console.error(`   ❌ Error interno al parsear ${fileName}:`, err.message);
    return '';
  }
}

// Cargar todos los PDFs de la carpeta reglamentos_dacyti
async function cargarReglamentos() {
  console.log('📚 Cargando reglamentos PDF de la DACyTI...');

  reglamentos = [];
  let files = [];

  try {
    files = fs
      .readdirSync(reglamentosDir)
      .filter((f) => f.toLowerCase().endsWith('.pdf'));
  } catch (err) {
    console.error('❌ No se pudo leer la carpeta de reglamentos:', err.message);
    reglamentosReady = true;
    return;
  }

  if (files.length === 0) {
    console.warn('⚠️ No se encontraron PDFs en la carpeta reglamentos_dacyti');
  }

  for (const fileName of files) {
    const filePath = path.join(reglamentosDir, fileName);

    try {
      const buffer = fs.readFileSync(filePath);
      const texto = await parsePdfBuffer(buffer, fileName);

      if (!texto) {
        console.warn(`   ⚠️ Se omitió ${fileName} porque no se extrajo texto`);
        continue;
      }

      reglamentos.push({
        nombre: fileName,
        ruta: filePath,
        texto,
        textoLower: texto.toLowerCase(),
      });

      console.log(`   ✅ Cargado: ${fileName} (${texto.length} caracteres)`);
    } catch (err) {
      console.error(`   ❌ Error al leer ${fileName}:`, err.message);
    }
  }

  console.log(`✅ Reglamentos cargados en memoria: ${reglamentos.length}`);
  reglamentosReady = true;
}

// Lanzar la carga de reglamentos (en background)
cargarReglamentos();

/**
 * 3. Búsqueda en TODOS los reglamentos
 *
 * Ahora NO filtramos por puntuación ni limitamos a 3.
 * Para cada PDF:
 *  - Buscamos la pregunta o sus palabras.
 *  - Creamos un snippet centrado en la mejor coincidencia.
 *  - Si no hay coincidencia, mandamos el inicio del doc.
 */
function buscarFragmentosEnReglamentos(pregunta) {
  if (!reglamentosReady || reglamentos.length === 0) {
    return [];
  }

  const q = (pregunta || '').toLowerCase();
  const MAX_SNIPPET_CHARS = 100000; // puedes subir/bajar si quieres

  return reglamentos.map((reg) => {
    const fullText = reg.texto;
    const lower = reg.textoLower;
    const len = fullText.length;

    // Si no hay pregunta, manda el inicio del documento
    if (!q.trim()) {
      return {
        nombre: reg.nombre,
        texto: fullText.slice(0, MAX_SNIPPET_CHARS),
      };
    }

    let bestPos = -1;

    // 1) Intentar encontrar la frase completa
    const idxFull = lower.indexOf(q);
    if (idxFull >= 0) {
      bestPos = idxFull;
    } else {
      // 2) Si no, intentar por palabras (>3 letras)
      const words = q.split(/\s+/).filter((w) => w.length > 3);
      let firstPos = -1;

      for (const w of words) {
        const pos = lower.indexOf(w);
        if (pos >= 0 && (firstPos === -1 || pos < firstPos)) {
          firstPos = pos;
        }
      }
      bestPos = firstPos;
    }

    let snippet = '';

    if (bestPos != null && bestPos >= 0) {
      // Calculamos ventana alrededor del match
      const half = Math.floor(MAX_SNIPPET_CHARS / 2);
      let start = bestPos - half;
      if (start < 0) start = 0;

      let end = start + MAX_SNIPPET_CHARS;
      if (end > len) {
        end = len;
        start = Math.max(0, end - MAX_SNIPPET_CHARS);
      }

      snippet = fullText.slice(start, end);
    } else {
      // Si no encontramos ninguna palabra, mandamos el inicio del documento
      snippet = fullText.slice(0, MAX_SNIPPET_CHARS);
    }

    return {
      nombre: reg.nombre,
      texto: snippet,
    };
  });
}

// 4. Función helper para preguntar a Gemini usando @google/genai
async function askGemini(prompt) {
  try {
    console.log('🌐 Llamando a Gemini con modelo:', GEMINI_MODEL);

    const response = await ai.models.generateContent({
      model: GEMINI_MODEL,
      contents: prompt, // puede ser string directamente
    });

    let text = '';

    if (typeof response.text === 'function') {
      text = response.text();
    } else if (typeof response.text === 'string') {
      text = response.text;
    } else if (response?.candidates?.[0]?.content?.parts) {
      text = response.candidates[0].content.parts
        .map((p) => p.text || '')
        .join('');
    }

    text = (text || '').trim();

    if (!text) {
      console.warn('⚠️ Gemini no devolvió texto legible.');
      return 'Lo siento, no pude generar una respuesta en este momento.';
    }

    return text;
  } catch (err) {
    console.error('❌ Error al llamar a Gemini:', err);
    throw new Error('Gemini API error: ' + (err.message || 'desconocido'));
  }
}

// 5. Configuración de Express
const app = express();
app.use(cors());
app.use(express.json());

// ENDPOINT de prueba rápida
app.get('/ping', (req, res) => {
  res.json({
    ok: true,
    reglamentosReady,
    reglamentosCount: reglamentos.length,
  });
});

// ENDPOINT para ver lista de archivos cargados
app.get('/reglamentos', (req, res) => {
  res.json({
    count: reglamentos.length,
    files: reglamentos.map((r) => r.nombre),
  });
});

// ENDPOINT principal de chat
app.post('/api/chat', async (req, res) => {
  console.log('📩 /api/chat recibido');
  try {
    const { message, history = [] } = req.body;

    if (!message || !message.trim()) {
      return res.status(400).json({ error: 'Mensaje vacío' });
    }

    // 1) Buscar fragmentos en TODOS los reglamentos
    const fragmentos = buscarFragmentosEnReglamentos(message);

    console.log('🔍 Buscando en reglamentos para:', message);
    if (fragmentos.length === 0) {
      console.log('   ⚠️ No hay reglamentos cargados.');
    } else {
      console.log('   📄 Reglamentos usados (se envían todos):');
      fragmentos.forEach((frag, idx) => {
        console.log(
          `   [${idx + 1}] ${frag.nombre} (len snippet=${frag.texto.length})`
        );
      });
    }

    let contextoReglamentos = '';

    if (fragmentos.length > 0) {
      contextoReglamentos =
        'A continuación tienes fragmentos de reglamentos y normas oficiales de la UJAT y de la DACyTI. ' +
        'Usa SOLO esta información para responder preguntas sobre reglas, trámites, derechos y obligaciones.\n' +
        'Cuando respondas, menciona el nombre del reglamento si es claro.\n\n';

      fragmentos.forEach((frag, idx) => {
        contextoReglamentos +=
          `--- REGLAMENTO ${idx + 1}: ${frag.nombre} ---\n` +
          `${frag.texto}\n\n`;
      });
    } else {
      contextoReglamentos =
        'No se encontraron coincidencias claras en los reglamentos cargados. ' +
        'Responde de forma general, y menciona que la respuesta puede no ser exacta al reglamento oficial de la UJAT.';
    }

    // 2) Historial plano (soporta tanto {content} como {parts}) y se limita a los ÚLTIMOS 8 mensajes
    const historySafe = Array.isArray(history) ? history : [];
    const lastHistory = historySafe.slice(-8);

    const historialPlano = lastHistory
      .map((h) => {
        const roleLabel = h.role === 'user' ? 'Estudiante' : 'Asistente';
        let text = '';
        if (typeof h.content === 'string') {
          text = h.content;
        } else if (Array.isArray(h.parts)) {
          text = h.parts.map((p) => p.text || '').join(' ');
        }
        return `${roleLabel}: ${text}`;
      })
      .join('\n');

    // 3) Prompt final
    const prompt =
      `Eres UJAT RegBot, un asistente de soporte para estudiantes y personal de la DACyTI (UJAT).\n\n` +
      `1. LEE CUIDADOSAMENTE los fragmentos de reglamentos que se te proporcionan.\n` +
      `2. Si encuentras en esos textos una regla, artículo o párrafo que responda la pregunta, RESPONDE usando ese contenido (parafraseando o citando).\n` +
      `3. Si NO hay información suficiente en los fragmentos para responder con seguridad, dilo claramente y sugiere acudir a la Coordinación de Servicios Escolares o a la DACyTI.\n` +
      `4. Siempre que puedas, menciona el NOMBRE del reglamento del que obtuviste la información, y si viene, el artículo o capítulo.\n\n` +
      `=== CONTEXTO DE REGLAMENTOS ===\n${contextoReglamentos}\n\n` +
      `=== HISTORIAL DEL CHAT ===\n${historialPlano}\n\n` +
      `=== PREGUNTA ACTUAL ===\n${message}\n\n` +
      `Da una respuesta clara, en español, citando solo lo que realmente aparezca en los fragmentos.`;

    // 4) Llamada directa a Gemini
    const replyText = await askGemini(prompt);

    res.json({ reply: replyText });
  } catch (err) {
    console.error('Error en /api/chat:', err);
    res
      .status(500)
      .json({ error: 'Error en el servidor al contactar con Gemini' });
  }
});

// 6. Arrancar servidor
app.listen(PORT, () => {
  console.log(`🚀 UJAT RegBot API escuchando en http://localhost:${PORT}`);
});
